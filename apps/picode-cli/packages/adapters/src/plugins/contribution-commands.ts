import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  CustomCommandRoot,
  HookPluginContext,
  PluginCapabilityGrantRecord,
  PluginCapabilityGrantsFile,
  PluginCommandContribution,
  PluginContribution,
  PluginDiagnostic,
} from "@picode/contracts";
import { readPluginCapabilityGrants } from "./capability-grants.js";
import { computePluginInstallDigest } from "./install-digest.js";
import type { LoadedPlugin } from "./types.js";

/**
 * 声明式 `kind: "command"` 贡献的物化（见 docs/specs/picode-native-plugin-command-contribution.md）。
 *
 * 这里只做一件事：把已授权的条目写成既有命令适配器认识的 markdown，交给既有
 * commandRoots。命令目录的扫描、优先级、同名裁决与展开仍由既有的唯一命令所有者决定，
 * 本模块不新增注册表、不解析命令、不执行插件代码。
 */

/**
 * 生成目录与顶层 `manifest.commands` 的 `generated-commands` 平级，不嵌套：
 * 命令扫描是递归的，嵌套会让「没有授权时仍留在盘上的旧文件」被父根重新扫到。
 */
const CONTRIBUTION_COMMAND_DIR = "generated-contribution-commands";

const COMMAND_NAME_PATTERN = /^[a-z0-9][a-z0-9_:-]{0,63}$/u;

function isCommandContribution(
  contribution: PluginContribution,
): contribution is PluginCommandContribution {
  return contribution.kind === "command";
}

/**
 * 授权库存读取器：一次插件发现内只读一次授权文件，没有插件声明 command 时根本不读盘。
 * 每次发现都新建一个读取器，因此撤销、卸载与内容变化不需要重启或重载会话就生效。
 */
export function createContributionCommandGrantReader(
  storageRoot: string,
): (pluginId: string) => PluginCapabilityGrantRecord | undefined {
  let grants: PluginCapabilityGrantsFile | undefined;
  return (pluginId) => {
    grants ??= readPluginCapabilityGrants(storageRoot);
    return grants.plugins[pluginId];
  };
}

/**
 * 授权是否覆盖本插件当前的 command 贡献：kind 级授予集合含 `command`，
 * 且记录的安装树摘要仍等于当前安装树摘要。链接、越界与读取失败一律按未授权处理。
 */
function isCommandGrantCurrent(
  grant: PluginCapabilityGrantRecord | undefined,
  rootPath: string,
): boolean {
  if (!grant?.capabilities.includes("command")) return false;
  try {
    return computePluginInstallDigest(rootPath) === grant.installDigest;
  } catch {
    return false;
  }
}

/**
 * 已启用、已授权、摘要一致的插件才生成命令文件并返回命令根；否则返回 null，
 * 既不写文件也不登记根（之前生成的文件保持惰性，不会被扫描）。
 */
export function materializeContributionCommandRoot(input: {
  contributions: readonly PluginContribution[];
  dataPath: string;
  diagnostics: PluginDiagnostic[];
  grant: PluginCapabilityGrantRecord | undefined;
  loaded: LoadedPlugin;
  priority: number;
}): CustomCommandRoot | null {
  const commands = input.contributions.filter(isCommandContribution);
  if (commands.length === 0) return null;
  if (!isCommandGrantCurrent(input.grant, input.loaded.rootPath)) return null;

  const generatedRoot = join(input.dataPath, CONTRIBUTION_COMMAND_DIR);
  const claimedNames = new Map<string, string>();
  let directoryReady = false;
  let wroteCommand = false;

  for (const command of commands) {
    const name = normalizeGeneratedCommandName(command.id);
    if (!name) {
      input.diagnostics.push({
        code: "plugin_contribution_invalid",
        message: `Plugin commands: "${command.id}" is not a usable slash command name`,
        path: input.loaded.manifestPath,
        pluginId: input.loaded.id,
        severity: "error",
      });
      continue;
    }
    const claimedBy = claimedNames.get(name);
    if (claimedBy) {
      input.diagnostics.push({
        code: "plugin_contribution_duplicate_id",
        message: `Plugin commands: "${command.id}" duplicates the command name of "${claimedBy}"`,
        path: input.loaded.manifestPath,
        pluginId: input.loaded.id,
        severity: "error",
      });
      continue;
    }
    claimedNames.set(name, command.id);
    // 只有确实要写文件时才建目录：全部条目被拒时不留下空生成目录。
    if (!directoryReady) {
      mkdirSync(generatedRoot, { recursive: true });
      directoryReady = true;
    }
    writeFileSync(
      join(generatedRoot, `${name}.md`),
      applyCommandMetadataFrontmatter(command.prompt, {
        description: command.description ?? command.title,
      }),
      "utf8",
    );
    wroteCommand = true;
  }

  return wroteCommand
    ? {
        path: generatedRoot,
        declarativeNames: [...claimedNames.keys()],
        plugin: createHookPluginContext(input.loaded, input.dataPath),
        priority: input.priority,
        scope: input.loaded.source === "official" ? "system" : "user",
        source: "plugin",
      }
    : null;
}

/** 插件根内的 hook/命令上下文：命令展开时用它定位插件归属。 */
function createHookPluginContext(loaded: LoadedPlugin, dataPath: string): HookPluginContext {
  return {
    dataPath,
    id: loaded.id,
    name: loaded.manifest.name,
    rootPath: loaded.rootPath,
  };
}

/** 命令名规范化与既有命令名规则一致：去前导 `/`、转小写，其余不合法字符直接拒绝。 */
export function normalizeGeneratedCommandName(name: string): string | null {
  const normalized = name.trim().replace(/^\/+/, "").toLowerCase();
  if (!COMMAND_NAME_PATTERN.test(normalized)) return null;
  return normalized;
}

/** 生成 markdown 的前置元数据只写既有命令适配器认识的键。 */
export function applyCommandMetadataFrontmatter(
  markdown: string,
  metadata: Record<string, unknown>,
): string {
  const frontmatter = new Map<string, string>();
  if (typeof metadata.description === "string" && metadata.description.trim()) {
    frontmatter.set("description", metadata.description.trim());
  }
  if (typeof metadata.argumentHint === "string" && metadata.argumentHint.trim()) {
    frontmatter.set("argument-hint", metadata.argumentHint.trim());
  }
  if (typeof metadata.model === "string" && metadata.model.trim()) {
    frontmatter.set("model", metadata.model.trim());
  }
  if (Array.isArray(metadata.allowedTools)) {
    const allowedTools = metadata.allowedTools
      .filter((tool): tool is string => typeof tool === "string" && tool.trim().length > 0)
      .map((tool) => tool.trim());
    if (allowedTools.length > 0) frontmatter.set("allowed-tools", allowedTools.join(", "));
  }
  if (frontmatter.size === 0) return markdown;
  const body = stripMarkdownFrontmatter(markdown).trimStart();
  return `---\n${Array.from(frontmatter, ([key, value]) => `${key}: ${value}`).join("\n")}\n---\n\n${body}`;
}

function stripMarkdownFrontmatter(markdown: string): string {
  const normalized = markdown.replace(/^\uFEFF/, "");
  if (!normalized.startsWith("---")) return markdown;
  const lines = normalized.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return markdown;
  const endIndex = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  return endIndex > 0 ? lines.slice(endIndex + 1).join("\n") : markdown;
}
