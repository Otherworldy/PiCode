import type { PluginContribution, PluginContributionKind } from "@picode/contracts";
import type { ToolPermissionCheck } from "./permission-gate.js";

export interface NativePluginCapabilityBinding {
  pluginId: string;
  epoch: number;
  installDigest: string;
  /** 目标 Host 的授权库存；只用于宿主比对和路由撤销。 */
  storageRoot?: string;
  /** 模式绑定的只收紧策略：仅当对应模式被用户主动激活时生效，允许受信本地/官方插件启用。 */
  modeBound?: boolean;
  /** 已授予且本次装配的能力。 */
  capabilities: PluginContributionKind[];
  contributions: PluginContribution[];
}

export interface NativePluginCapabilityHostInput {
  workspacePath: string;
  bindings: readonly NativePluginCapabilityBinding[];
  verify?: (binding: NativePluginCapabilityBinding) => boolean;
  /**
   * 仅针对本会话真实注册且已授权的宿主只读交互工具（如 `kind: "ask"` 的 `ask_user_question`）。
   * 必须按完整 `toolName` 精确匹配，不按 `baseName` 放行，避免任意扩展以同名或前缀名绕过只读策略。
   */
  isReadOnlyHostTool?: (toolName: string) => boolean;
}

/** Shell 入口单独裁决：只有显式 `allowShell` 的策略才不约束它们，其余情况一律拒绝。 */
const SHELL_TOOLS = new Set(["bash", "powershell", "shell", "terminal"]);
/**
 * 无法证明约束适用的入口：策略生效期间直接拒绝。
 * `js` / `node_repl` / `picode_subagent` 均可在内部绕过路径或只读白名单，必须一并拦截。
 * Shell 工具不在此集合：它们由 `denyShell` / `allowShell` 单独裁决，
 * 否则放开终端调研必然连带放开这些隐藏入口。
 */
const NESTED_TOOL_ENTRIES = new Set([
  "agent",
  "codemode",
  "delegate",
  "js",
  "node_repl",
  "picode_subagent",
  "subagent",
  "task",
  "tool_search",
]);
/** 只读模式默认放行的宿主/Pi 内置只读工具（不含任何写文件、Shell 或子代理入口）。 */
const READ_ONLY_BUILTIN_TOOLS = new Set([
  "find",
  "get_search_content",
  "glob",
  "grep",
  "list_dir",
  "ls",
  "one_search",
  "read",
  "search_files",
  "source_check",
  "web_fetch",
]);
const PATH_ARG_KEYS = ["file_path", "filePath", "filepath", "path", "target", "target_path"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `designs/**\/*.html` 这类清单声明转成正则；相对路径按 `/` 归一。 */
export function compilePathPattern(pattern: string): RegExp {
  const normalized = pattern.replaceAll("\\", "/").replace(/^\.\//, "");
  let source = "";
  for (let index = 0; index < normalized.length; index += 1) {
    const char = normalized[index];
    if (char === "*") {
      if (normalized[index + 1] === "*") {
        source += ".*";
        index += 1;
        // `**/` 也要匹配零层目录。
        if (normalized[index + 1] === "/") index += 1;
        continue;
      }
      source += "[^/]*";
      continue;
    }
    source += char === "?" ? "[^/]" : char!.replace(/[.+^${}()|[\]]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}

/**
 * 归一成工作区相对路径：任何 `..` 都按路径语义折叠，然后必须仍落在工作区内。
 * 折叠后越界的（`designs/../..`、工作区外绝对路径）返回 undefined，调用方拒绝。
 */
function resolveWorkspaceRelative(workspacePath: string, value: string): string | undefined {
  const workspace = workspacePath.replaceAll("\\", "/").replace(/\/+$/, "");
  const input = value.replaceAll("\\", "/").trim();
  if (input.length === 0) return undefined;
  const absolute =
    input.startsWith("/") || /^[A-Za-z]:\//.test(input) ? input : `${workspace}/${input}`;
  const segments: string[] = [];
  for (const segment of absolute.split("/")) {
    if (segment.length === 0 || segment === ".") continue;
    if (segment === "..") {
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  const normalized = segments.join("/");
  const workspaceSegments = workspace.split("/").filter((segment) => segment.length > 0);
  const normalizedWorkspace = workspaceSegments.join("/");
  const comparable = normalized.toLowerCase();
  const comparableWorkspace = normalizedWorkspace.toLowerCase();
  const relative = comparable.startsWith(`${comparableWorkspace}/`)
    ? normalized.slice(normalizedWorkspace.length + 1)
    : comparable === comparableWorkspace
      ? ""
      : undefined;
  if (!relative) return undefined;
  return relative;
}

function readPathArgs(args: unknown): string[] {
  if (!isRecord(args)) return [];
  const paths: string[] = [];
  for (const key of PATH_ARG_KEYS) {
    const value = args[key];
    if (typeof value === "string" && value.trim().length > 0) paths.push(value.trim());
  }
  return paths;
}

/** 仅仲裁已授权的声明式工具策略，不连接插件进程。 */
export class NativePluginCapabilityHost {
  private disposed = false;
  private readonly revoked = new Set<string>();
  private activeMode: { pluginId: string; modeId: string } | null = null;

  constructor(private readonly input: NativePluginCapabilityHostInput) {}

  get bindings(): readonly NativePluginCapabilityBinding[] {
    return this.input.bindings;
  }

  /** 更新当前会话激活的插件模式，实时切换绑定 `whenMode` 的声明式工具策略。 */
  setActiveMode(mode: { pluginId: string; modeId: string } | null): void {
    this.activeMode = mode ? { pluginId: mode.pluginId, modeId: mode.modeId } : null;
  }

  getActiveMode(): { pluginId: string; modeId: string } | null {
    return this.activeMode ? { ...this.activeMode } : null;
  }

  /**
   * 工具门禁：只收紧。返回 deny 时由 Pi 的 `tool_call` 闸阻断，
   * 不替换工具实现，也不放宽既有授权。
   */
  async checkToolPolicy(toolName: string, args: unknown): Promise<void> {
    const policies = this.activePolicies();
    if (policies.length === 0) return;
    const isMcpTool = toolName.startsWith("mcp__");
    const baseName = toolName.includes("__") ? toolName.split("__").pop()! : toolName;
    const normalizedBase = baseName.toLowerCase();
    for (const { binding, policy } of policies) {
      // Shell 独立于 tools 名单：只有显式 `allowShell` 且未声明 `denyShell` 的策略才不约束它。
      // 省略 `allowShell` 时保持历史的最严格语义，避免策略悄悄放宽终端。
      if (SHELL_TOOLS.has(normalizedBase)) {
        if (policy.denyShell || !policy.allowShell) {
          throw Object.assign(new Error(`${binding.pluginId} denies shell tools`), {
            code: "plugin_capability_tool_policy",
          });
        }
        continue;
      }
      if (NESTED_TOOL_ENTRIES.has(normalizedBase)) {
        // 嵌套入口（codemode / node_repl / 子代理）不受工具名约束，无法证明策略适用：直接拒绝。
        throw Object.assign(
          new Error("Nested tool entries are blocked while a tool policy is active"),
          { code: "plugin_capability_tool_policy" },
        );
      }
      const matches =
        policy.tools.includes(toolName) || (!isMcpTool && policy.tools.includes(baseName));
      // 不用 MCP 工具的短名放行：同名工具可能来自另一个 server。
      if (isMcpTool && !matches) {
        throw Object.assign(
          new Error("MCP tools from other servers are blocked while a tool policy is active"),
          { code: "plugin_capability_tool_policy" },
        );
      }
      if (policy.readOnly) {
        const allowedReadOnly =
          (!isMcpTool &&
            (READ_ONLY_BUILTIN_TOOLS.has(normalizedBase) ||
              Boolean(this.input.isReadOnlyHostTool?.(toolName)))) ||
          matches;
        if (!allowedReadOnly) {
          throw Object.assign(
            new Error(`${binding.pluginId} read-only mode blocks tool ${toolName}`),
            { code: "plugin_capability_tool_policy" },
          );
        }
      }
      if (!matches) continue;
      if (policy.pathPatterns.length === 0) continue;
      const candidates = readPathArgs(args);
      if (candidates.length === 0) {
        // 这条工具按策略只允许写白名单路径；没有路径就无法证明，拒绝。
        throw Object.assign(new Error(`${binding.pluginId} requires a whitelisted path`), {
          code: "plugin_capability_tool_policy",
        });
      }
      const patterns = policy.pathPatterns.map(compilePathPattern);
      for (const candidate of candidates) {
        const relative = resolveWorkspaceRelative(this.input.workspacePath, candidate);
        if (!relative || !patterns.some((pattern) => pattern.test(relative))) {
          throw Object.assign(new Error(`${binding.pluginId} rejects path ${candidate}`), {
            code: "plugin_capability_tool_policy",
          });
        }
      }
    }
  }

  /** 包成既有 permission check：与用户授权、cowork 模式共用同一个 `tool_call` 闸。 */
  wrapPermissionCheck(base: ToolPermissionCheck | undefined): ToolPermissionCheck {
    return async (request) => {
      await this.checkToolPolicy(request.toolName, request.args);
      return base ? base(request) : "allow";
    };
  }

  private activePolicies(): Array<{
    binding: NativePluginCapabilityBinding;
    policy: Extract<PluginContribution, { kind: "toolPolicy" }>;
  }> {
    const active: Array<{
      binding: NativePluginCapabilityBinding;
      policy: Extract<PluginContribution, { kind: "toolPolicy" }>;
    }> = [];
    if (this.disposed) return active;
    for (const binding of this.bindings) {
      if (this.revoked.has(binding.pluginId) || !binding.capabilities.includes("toolPolicy"))
        continue;
      if (this.input.verify?.(binding) === false) continue;
      for (const contribution of binding.contributions) {
        if (contribution.kind !== "toolPolicy") continue;
        if (contribution.whenMode !== undefined) {
          if (
            !this.activeMode ||
            this.activeMode.pluginId !== binding.pluginId ||
            this.activeMode.modeId !== contribution.whenMode
          ) {
            continue;
          }
        }
        active.push({ binding, policy: contribution });
      }
    }
    return active;
  }

  revoke(pluginId: string): void {
    this.revoked.add(pluginId);
  }

  dispose(): void {
    this.disposed = true;
  }
}
