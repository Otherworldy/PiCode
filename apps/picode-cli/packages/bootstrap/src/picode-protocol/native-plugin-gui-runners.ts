import { getPluginInstallView, listInstalledPluginRecords } from "@picode/adapters/plugins";
import {
  getPluginUiCapability,
  parsePluginGitReadRequest,
  PLUGIN_UI_CONTRACT_VERSION,
  PLUGIN_UI_PROJECTS_LIST_CAPABILITY,
  PLUGIN_UI_WORKSPACE_AUTOMATIONS_READ_CAPABILITY,
  PLUGIN_UI_WORKSPACE_TODOS_READ_CAPABILITY,
  type PluginUiContribution,
} from "@picode/contracts";
import {
  NativePluginUiRunner,
  type NativePluginBinding,
  type NativePluginModelCompletionGate,
  type NativePluginUiRunnerBinding,
  type NativePluginUiRunnerResourceLease,
  type NativePluginUiRunnerResourcePort,
} from "@picode/pi-host";
import {
  zcodeNativePluginProjectsPageRequestSchema,
  zcodeNativePluginProjectsSnapshotParamsSchema,
  type ZCodeNativePluginProjectsPageRequest,
  type ZCodeNativePluginWorkspaceFilesResult,
} from "@picode/shared";
import type { NativePluginHostPreferencesReader } from "./native-plugin-host-preferences.js";
import type { NativePluginRuntimeAuthority } from "./native-plugin-runtime-authority.js";
import {
  createNativePluginRuntimeUiRunner,
  type NativePluginHistoryUpdatesPort,
  type NativePluginSessionContentReader,
  type NativePluginSessionHistoryReader,
  type NativePluginSessionSelectionReader,
} from "./native-plugin-runtime-runner.js";
import { type WorkspaceChangesPort } from "./native-plugin-workspace-changes.js";
import { createSectionWorkspaceFilesReader } from "./native-plugin-workspace-files.js";

export interface NativePluginGuiWorkspaceRef {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}

export interface NativePluginGuiRunnerPorts {
  modelGate?: NativePluginModelCompletionGate;
  readHostPreferences?: NativePluginHostPreferencesReader;
  readWorkspaceGit?(workspace: NativePluginGuiWorkspaceRef, input: unknown, signal: AbortSignal): Promise<unknown>;
  readWorkspaceFiles?(workspace: NativePluginGuiWorkspaceRef, input: unknown, signal: AbortSignal): Promise<ZCodeNativePluginWorkspaceFilesResult>;
  workspaceChanges?: WorkspaceChangesPort;
  workspaceTaskReaders?: {
    "workspace.todos.read"?: (workspace: NativePluginGuiWorkspaceRef, input: unknown, signal: AbortSignal) => Promise<unknown>;
    "workspace.automations.read"?: (workspace: NativePluginGuiWorkspaceRef, input: unknown, signal: AbortSignal) => Promise<unknown>;
  };
  readProjects?(signal: AbortSignal): Promise<unknown>;
  readProjectsPage?(page: ZCodeNativePluginProjectsPageRequest, signal: AbortSignal): Promise<unknown>;
  readSessionList?(workspace: NativePluginGuiWorkspaceRef, input: unknown, signal: AbortSignal): Promise<unknown>;
  readSessionHistory?: NativePluginSessionHistoryReader;
  readSessionContent?: NativePluginSessionContentReader;
  readSessionSelection?: NativePluginSessionSelectionReader;
  historyUpdates?: NativePluginHistoryUpdatesPort;
}

export interface WorkspaceRunnerHandle {
  pluginId: string;
  contributionId: string;
  workspaceKey: string;
  viewId: string;
  runner: {
    call(input: {
      action: string;
      commandId: string;
      input?: unknown;
      workspaceDir?: string;
      sessionId?: string;
      signal?: AbortSignal;
      timeoutMs?: number;
    }): Promise<unknown>;
    dispose(): Promise<void>;
  };
  bindings: NativePluginBinding[];
}

export async function ensureGuiWorkspaceRunner(input: {
  runners: Map<string, WorkspaceRunnerHandle>;
  runtime: NativePluginRuntimeAuthority;
  runnerPorts?: NativePluginGuiRunnerPorts;
  onWorkspaceFilesWritten?: () => void;
  attachmentId: string;
  workspaceKey: string;
  workspace: NativePluginGuiWorkspaceRef;
  pluginId: string;
  contribution: PluginUiContribution;
  viewId: string;
  copyId: string;
}): Promise<WorkspaceRunnerHandle | undefined> {
  if (!input.contribution.runner) return undefined;
  const rKey = `${input.workspaceKey}\u0000${input.pluginId}\u0000${input.contribution.id}`;
  const bindings: NativePluginBinding[] = [];
  for (const capId of input.contribution.capabilities) {
    const cap = getPluginUiCapability(capId);
    if (!cap?.supported) continue;
    try {
      const b = input.runtime.issueBinding({
        attachmentId: input.attachmentId,
        contributionId: input.contribution.id,
        pluginId: input.pluginId,
        scope: cap.scope === "app" ? { kind: "app" } : { kind: "workspace", workspaceKey: input.workspaceKey },
        target: { family: "capability", id: capId, version: PLUGIN_UI_CONTRACT_VERSION },
      });
      input.runtime.authority.verifyBinding(b);
      bindings.push(b);
    } catch {
      // 未授予的宿主权限不进入 bindings；自通信动作不依赖宿主能力。
    }
  }

  const existing = input.runners.get(rKey);
  const sameGrantedSet =
    existing !== undefined &&
    existing.viewId === input.viewId &&
    existing.bindings.length === bindings.length &&
    existing.bindings.every((b) => {
      try {
        input.runtime.authority.verifyBinding(b);
        return bindings.some(
          (nb) =>
            nb.target.family === b.target.family &&
            (nb.target.family === "capability" && b.target.family === "capability" ? nb.target.id === b.target.id : true) &&
            nb.epoch === b.epoch,
        );
      } catch {
        return false;
      }
    });
  if (sameGrantedSet) {
    for (const b of bindings) input.runtime.authority.releaseBinding(b.bindingId);
    return existing;
  }
  if (existing) {
    input.runners.delete(rKey);
    await existing.runner.dispose();
  }

  const ports = input.runnerPorts;
  if (bindings.length > 0) {
    const sectionReads: Array<{
      capability: "projects.read" | typeof PLUGIN_UI_PROJECTS_LIST_CAPABILITY | "session.list" | typeof PLUGIN_UI_WORKSPACE_TODOS_READ_CAPABILITY | typeof PLUGIN_UI_WORKSPACE_AUTOMATIONS_READ_CAPABILITY;
      read(raw: unknown, signal: AbortSignal): Promise<unknown>;
    }> = [];
    if (ports?.readProjects) {
      sectionReads.push({
        capability: "projects.read",
        read: async (raw, signal) => {
          const parsed = zcodeNativePluginProjectsSnapshotParamsSchema.safeParse(raw ?? {});
          if (!parsed.success) throw new Error("Invalid projects.read params");
          return ports.readProjects!(signal);
        },
      });
    }
    if (ports?.readProjectsPage) {
      sectionReads.push({
        capability: PLUGIN_UI_PROJECTS_LIST_CAPABILITY,
        read: async (raw, signal) => {
          const parsed = zcodeNativePluginProjectsPageRequestSchema.safeParse(raw);
          if (!parsed.success) throw new Error("Invalid projects.list params");
          return ports.readProjectsPage!(parsed.data, signal);
        },
      });
    }
    if (ports?.readSessionList) {
      sectionReads.push({
        capability: "session.list",
        read: (raw, signal) => ports.readSessionList!(input.workspace, raw, signal),
      });
    }
    const readTodos = ports?.workspaceTaskReaders?.[PLUGIN_UI_WORKSPACE_TODOS_READ_CAPABILITY];
    if (readTodos) {
      sectionReads.push({
        capability: PLUGIN_UI_WORKSPACE_TODOS_READ_CAPABILITY,
        read: (raw, signal) => readTodos(input.workspace, raw, signal),
      });
    }
    const readAutos = ports?.workspaceTaskReaders?.[PLUGIN_UI_WORKSPACE_AUTOMATIONS_READ_CAPABILITY];
    if (readAutos) {
      sectionReads.push({
        capability: PLUGIN_UI_WORKSPACE_AUTOMATIONS_READ_CAPABILITY,
        read: (raw, signal) => readAutos(input.workspace, raw, signal),
      });
    }

    try {
      // 工作区作用域绑定排在前，确保混合 app.models.read 时 primary 仍是 workspace 绑定。
      bindings.sort((left, right) => {
        if (left.scope.kind === right.scope.kind) return 0;
        return left.scope.kind === "app" ? 1 : -1;
      });
      const rtRunner = await createNativePluginRuntimeUiRunner({
        bindings,
        contributionId: input.contribution.id,
        owner: input.runtime,
        ...(ports?.modelGate ? { modelGate: ports.modelGate } : {}),
        ...(ports?.readHostPreferences ? { readHostPreferences: ports.readHostPreferences } : {}),
        ...(ports?.readSessionHistory ? { readSessionHistory: ports.readSessionHistory } : {}),
        ...(ports?.readSessionContent ? { readSessionContent: ports.readSessionContent } : {}),
        ...(ports?.readSessionSelection ? { readSessionSelection: ports.readSessionSelection } : {}),
        ...(ports?.historyUpdates ? { historyUpdates: ports.historyUpdates } : {}),
        ...(ports?.readWorkspaceFiles
          ? { readWorkspaceFiles: createSectionWorkspaceFilesReader((raw, sig) => ports.readWorkspaceFiles!(input.workspace, raw, sig)) }
          : {}),
        ...(ports?.readWorkspaceGit
          ? {
              readWorkspaceGit: (binding, raw, sig) => {
                const { request } = parsePluginGitReadRequest(raw);
                if (!request || binding.scope.workspaceKey !== input.workspaceKey) throw new Error("Git read unavailable");
                return ports.readWorkspaceGit!(input.workspace, request, sig);
              },
            }
          : {}),
        ...(sectionReads.length > 0 ? { workspaceSectionReads: sectionReads } : {}),
        ...(input.onWorkspaceFilesWritten ? { onWorkspaceFilesWritten: input.onWorkspaceFilesWritten } : {}),
        ...(input.contribution.scope === "workspace"
          ? {
              pluginPrivateStorage: {
                workspacePath: input.workspace.workspacePath,
                ...(input.workspace.workspaceIdentity
                  ? { workspaceIdentity: input.workspace.workspaceIdentity }
                  : {}),
              },
              scopedWorkspaceTarget: {
                workspacePath: input.workspace.workspacePath,
                ...(input.workspace.workspaceIdentity
                  ? { workspaceIdentity: input.workspace.workspaceIdentity }
                  : {}),
                ...(input.workspace.remoteSessionId
                  ? { remoteSessionId: input.workspace.remoteSessionId }
                  : {}),
              },
            }
          : {}),
      });
      const settingsLease =
        input.contribution.subscriptions.includes("app.settings.changed") &&
        bindings.some((b) => b.target.family === "capability" && b.target.id === "app.settings.read")
          ? await rtRunner.runner.watchHostSettings().catch(() => undefined)
          : undefined;
      const handle: WorkspaceRunnerHandle = {
        pluginId: input.pluginId,
        contributionId: input.contribution.id,
        workspaceKey: input.workspaceKey,
        viewId: input.viewId,
        runner: {
          call: (req) =>
            rtRunner.runner.invoke(req.action, req.input, {
              ...(req.signal ? { signal: req.signal } : {}),
              ...(req.timeoutMs !== undefined ? { timeoutMs: req.timeoutMs } : {}),
            }),
          dispose: async () => {
            settingsLease?.release();
            await rtRunner.dispose();
            for (const b of bindings) input.runtime.authority.releaseBinding(b.bindingId);
          },
        },
        bindings,
      };
      input.runners.set(rKey, handle);
      return handle;
    } catch {
      for (const b of bindings) input.runtime.authority.releaseBinding(b.bindingId);
      return undefined;
    }
  }

  const record = listInstalledPluginRecords(input.runtime.storageRoot).find((item) => item.id === input.pluginId);
  if (!record) return undefined;
  const runnerBinding: NativePluginUiRunnerBinding = {
    contribution: input.contribution,
    generation: 1,
    grantedCapabilities: [],
    installViewId: input.viewId,
    pluginId: input.pluginId,
    scope: { kind: "workspace", workspaceKey: input.workspaceKey },
    scopeKey: `${input.pluginId}:workspace:${input.workspaceKey}`,
  };
  const resourcePort: NativePluginUiRunnerResourcePort = {
    async acquire(req): Promise<NativePluginUiRunnerResourceLease> {
      const view = await getPluginInstallView({ pluginId: input.pluginId, storageRoot: input.runtime.storageRoot });
      if (view.viewId !== input.viewId || view.copyId !== input.copyId) {
        void view.release();
        throw new Error("Plugin install view changed");
      }
      view.assertCurrent();
      const entryPath = await view.resolveEntry(req.entry);
      return {
        entryPath,
        installViewId: view.viewId,
        rootPath: view.rootPath,
        release: () => void view.release().catch(() => undefined),
      };
    },
  };
  const runner = new NativePluginUiRunner({
    authority: {
      verify: () => {
        const cur = input.runtime.generationSnapshot(input.pluginId, input.workspaceKey);
        if (!cur || cur.viewId !== input.viewId) throw new Error("Plugin install generation is no longer current");
      },
    },
    binding: runnerBinding,
    resources: resourcePort,
  });
  const handle: WorkspaceRunnerHandle = {
    pluginId: input.pluginId,
    contributionId: input.contribution.id,
    workspaceKey: input.workspaceKey,
    viewId: input.viewId,
    runner: {
      call: (req) =>
        runner.invoke(req.action, req.input, {
          ...(req.signal ? { signal: req.signal } : {}),
          ...(req.timeoutMs !== undefined ? { timeoutMs: req.timeoutMs } : {}),
        }),
      dispose: () => runner.dispose(),
    },
    bindings: [],
  };
  input.runners.set(rKey, handle);
  return handle;
}
