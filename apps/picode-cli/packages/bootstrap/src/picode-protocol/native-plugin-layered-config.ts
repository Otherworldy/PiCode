import { homedir } from "node:os";
import { join } from "node:path";
import {
  createFilePluginSettingsPersistence,
  createPluginMetadataSettingsSchemaSource,
  createPluginSettingsOwner,
  type PluginSettingsOwner,
  type PluginSettingsOwnerPort,
  type PluginSettingsScope,
  type PluginSettingsTarget,
  type PluginSettingsValueMap,
  type PluginUserConfigDeclarations,
} from "@picode/adapters/plugins";
import type {
  PluginConfigSource,
  PluginGuiConfigSnapshot,
  PluginOptionValues,
} from "@picode/contracts";
import { ensureAppDataDir } from "@picode/shared/node";
import {
  pluginRunnerError,
  workspaceKey,
  type NativePluginAuthority,
  type NativePluginBinding,
  type NativePluginUiRunnerBinding,
} from "@picode/pi-host";

export interface NativePluginLayeredConfigWorkspace {
  workspacePath: string;
  workspaceIdentity?: string;
}

const readOnlyExtensionOwnerPort: PluginSettingsOwnerPort<void> = {
  authorize: () => undefined,
  deliver: (_binding, input) => input.produce(),
  commit: () => {
    throw new Error("Extension config handle is read-only");
  },
};

function parseLayeredConfigReadInput(raw: unknown): boolean {
  if (raw === undefined) return true;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false;
  return Object.keys(raw).length === 0;
}

function parseLayeredConfigWriteInput(
  raw: unknown,
): { clear: readonly string[]; set: PluginSettingsValueMap } | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const input = raw as Record<string, unknown>;
  if (Object.keys(input).some((key) => key !== "set" && key !== "clear")) return undefined;
  const set = input.set ?? {};
  if (typeof set !== "object" || set === null || Array.isArray(set)) return undefined;
  const clear = input.clear ?? [];
  if (!Array.isArray(clear) || clear.some((key) => typeof key !== "string" || key.length === 0)) {
    return undefined;
  }
  if (Object.keys(set).length === 0 && clear.length === 0) return undefined;
  return { clear: clear as readonly string[], set: set as PluginSettingsValueMap };
}

function resolveUserConfigPath(env?: NodeJS.ProcessEnv): string {
  const home =
    (process.platform === "win32" ? env?.USERPROFILE ?? env?.HOME : env?.HOME) ?? homedir();
  return join(home, ".PiCode", "cli", "config.json");
}

function createWorkspaceConfigOwner<Binding>(input: {
  env?: NodeJS.ProcessEnv;
  owner: PluginSettingsOwnerPort<Binding>;
  pluginId: string;
  storageRoot: string;
  userConfig?: PluginUserConfigDeclarations;
  workspacePath: string;
}): PluginSettingsOwner<Binding> {
  const workspaceConfigPath = join(ensureAppDataDir(input.workspacePath), "config.json");
  const userConfigPath = resolveUserConfigPath(input.env);
  return createPluginSettingsOwner<Binding>({
    owner: input.owner,
    persistence: createFilePluginSettingsPersistence({
      ...(input.env ? { env: input.env } : {}),
      projectConfigPath: workspaceConfigPath,
      userConfigPath,
      workingDirectory: input.workspacePath,
      workspaceConfigPath,
    }),
    schema: createPluginMetadataSettingsSchemaSource([
      { id: input.pluginId, ...(input.userConfig ? { userConfig: input.userConfig } : {}) },
    ]),
    storageRoot: input.storageRoot,
  });
}

function projectNonSensitiveConfig(
  view: Awaited<ReturnType<PluginSettingsOwner<unknown>["read"]>>,
): PluginGuiConfigSnapshot {
  if (view.status !== "ok") {
    throw new Error(view.diagnostics[0]?.message ?? "Plugin configuration unavailable");
  }
  const values: PluginOptionValues = {};
  const sources: Record<string, PluginConfigSource> = {};
  for (const field of view.fields) {
    if (field.sensitive) continue;
    if (field.value !== undefined) {
      Object.defineProperty(values, field.key, {
        configurable: true,
        enumerable: true,
        value: field.value,
        writable: true,
      });
    }
    if (field.source) {
      Object.defineProperty(sources, field.key, {
        configurable: true,
        enumerable: true,
        value: field.source as PluginConfigSource,
        writable: true,
      });
    }
  }
  return { values, sources };
}

/**
 * 会话内 `pi.gui.readConfig()` 与 runner `plugin.config.read` 共用同一合并投影口径：
 * 合并 User 全局默认与 Workspace 覆盖层，始终剔除 `sensitive: true` 字段，不碰凭据存储。
 */
export async function readLayeredPluginConfigSnapshot(input: {
  env?: NodeJS.ProcessEnv;
  pluginId: string;
  scope?: PluginSettingsScope;
  storageRoot: string;
  userConfig?: PluginUserConfigDeclarations;
  workspace: NativePluginLayeredConfigWorkspace;
}): Promise<PluginGuiConfigSnapshot> {
  const owner = createWorkspaceConfigOwner<void>({
    ...(input.env ? { env: input.env } : {}),
    owner: readOnlyExtensionOwnerPort,
    pluginId: input.pluginId,
    storageRoot: input.storageRoot,
    ...(input.userConfig ? { userConfig: input.userConfig } : {}),
    workspacePath: input.workspace.workspacePath,
  });
  const target: PluginSettingsTarget = {
    pluginId: input.pluginId,
    workspacePath: input.workspace.workspacePath,
    ...(input.workspace.workspaceIdentity
      ? { workspaceIdentity: input.workspace.workspaceIdentity }
      : {}),
  };
  const view = await owner.read(undefined, {
    scope: input.scope ?? "workspace",
    target,
  });
  return projectNonSensitiveConfig(view);
}

export interface NativePluginLayeredConfigPorts {
  read?(input: unknown, signal: AbortSignal): Promise<unknown>;
  write?(input: unknown, signal: AbortSignal): Promise<unknown>;
}

/**
 * runner 侧的分层 `userConfig` 读写端口（与 `plugin.settings.*` 私有存储严格分离）：
 * - `plugin.config.read`：返回合并后的非敏感值与来源（`default` / `user` / `workspace`），绝不返回凭据；
 * - `plugin.config.write`：仅写当前工作区覆盖层，拒绝未声明键、错误类型与敏感字段。
 */
export function createNativePluginLayeredConfig(input: {
  authority: Pick<NativePluginAuthority, "authorize" | "commit" | "deliver" | "verifyBinding">;
  env?: NodeJS.ProcessEnv;
  readBinding?: NativePluginBinding;
  scope: NativePluginUiRunnerBinding["scope"];
  storageRoot: string;
  userConfig?: PluginUserConfigDeclarations;
  workspace?: NativePluginLayeredConfigWorkspace;
  writeBinding?: NativePluginBinding;
}): NativePluginLayeredConfigPorts | undefined {
  const { readBinding, workspace, writeBinding } = input;
  if (!workspace || (!readBinding && !writeBinding)) return undefined;
  if (input.scope.kind !== "workspace") return undefined;

  const assembledWorkspaceKey = workspaceKey(
    workspace.workspaceIdentity,
    workspace.workspacePath,
  );
  if (assembledWorkspaceKey !== input.scope.workspaceKey) {
    throw pluginRunnerError(
      "plugin_runner_authority_rejected",
      "Layered config workspace is not the binding workspace",
    );
  }
  const pluginId = (readBinding ?? writeBinding)?.pluginId;
  if (!pluginId || (readBinding && readBinding.pluginId !== pluginId)) {
    throw pluginRunnerError(
      "plugin_runner_authority_rejected",
      "Layered config binding targets another plugin",
    );
  }

  const target: PluginSettingsTarget = {
    pluginId,
    workspacePath: workspace.workspacePath,
    ...(workspace.workspaceIdentity ? { workspaceIdentity: workspace.workspaceIdentity } : {}),
  };
  const owner = createWorkspaceConfigOwner<NativePluginBinding>({
    ...(input.env ? { env: input.env } : {}),
    owner: input.authority,
    pluginId,
    storageRoot: input.storageRoot,
    ...(input.userConfig ? { userConfig: input.userConfig } : {}),
    workspacePath: workspace.workspacePath,
  });

  return {
    ...(readBinding
      ? {
          read: async (raw: unknown) => {
            if (!parseLayeredConfigReadInput(raw)) {
              throw new Error("Plugin layered config read takes no input");
            }
            const view = await owner.read(readBinding, { scope: "workspace", target });
            return projectNonSensitiveConfig(view);
          },
        }
      : {}),
    ...(writeBinding
      ? {
          write: async (raw: unknown) => {
            const parsed = parseLayeredConfigWriteInput(raw);
            if (!parsed) throw new Error("Plugin layered config write input is invalid");
            const receipt = await owner.writeBatch(writeBinding, {
              clearKeys: parsed.clear,
              clearSensitiveKeys: [],
              scope: "workspace",
              sensitive: {},
              target,
              values: parsed.set,
            });
            return { appliedKeys: receipt.appliedKeys, status: receipt.status };
          },
        }
      : {}),
  };
}
