import { getPluginInstallView, listInstalledPluginRecords } from "@picode/adapters/plugins";
import {
  getPluginUiCapability,
  parsePluginGitReadRequest,
  PLUGIN_UI_CONTRACT_VERSION,
  PLUGIN_UI_PROJECTS_LIST_CAPABILITY,
  PLUGIN_UI_WORKSPACE_AUTOMATIONS_READ_CAPABILITY,
  type PluginUiContribution,
} from "@picode/contracts";
import {
  NativePluginUiRunner,
  type NativePluginBinding,
  type NativePluginModelCompletionGate,
  type NativePluginScope,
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
import type { SessionStatusPort } from "./native-plugin-session-status.js";
import { guiRunnerKey } from "./native-plugin-runner-dispatch.js";
import type { NativePluginRuntimeUiRunner } from "./native-plugin-runtime-runner.js";
import { type WorkspaceChangesPort } from "./native-plugin-workspace-changes.js";
import { createSectionWorkspaceFilesReader } from "./native-plugin-workspace-files.js";

export interface NativePluginGuiWorkspaceRef {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}

export interface NativePluginGuiRunnerPorts {
  decisions?: import("@picode/contracts").PluginDecisionStorePort;
  executions?:import("./native-plugin-session-executions.js").PluginSessionExecutions;
  modelGate?: NativePluginModelCompletionGate;
  readHostPreferences?: NativePluginHostPreferencesReader;
  inspectDomainRoutes?(workspace:NativePluginGuiWorkspaceRef):Promise<{head:boolean;automation:boolean;filesChanged?:true}>;
  prefixChanges?(frame:import("@picode/shared").PrefixChangesFrame,signal:AbortSignal):Promise<import("@picode/shared").PrefixChangesReply>;
  readWorkspaceGit?(workspace: NativePluginGuiWorkspaceRef, input: unknown, signal: AbortSignal): Promise<unknown>;
  readWorkspaceFiles?(workspace: NativePluginGuiWorkspaceRef, input: unknown, signal: AbortSignal): Promise<ZCodeNativePluginWorkspaceFilesResult>;
  workspaceChanges?: WorkspaceChangesPort;
  readWorkspaceAutomations?(workspace: NativePluginGuiWorkspaceRef, input: unknown, signal: AbortSignal): Promise<unknown>;
  readProjects?(signal: AbortSignal): Promise<unknown>;
  readProjectsPage?(page: ZCodeNativePluginProjectsPageRequest, signal: AbortSignal): Promise<unknown>;
  readSessionList?(workspace: NativePluginGuiWorkspaceRef, input: unknown, signal: AbortSignal): Promise<unknown>;
  readSessionHistory?: NativePluginSessionHistoryReader;
  readSessionContent?: NativePluginSessionContentReader;
  readSessionSelection?: NativePluginSessionSelectionReader;
  historyUpdates?: NativePluginHistoryUpdatesPort;
  sessionStatus?: SessionStatusPort;
}

export interface WorkspaceRunnerHandle {
  attachmentId: string;
  attachmentGeneration: number;
  sessionId?: string;
  hasGitHead?:boolean;
  hasFileChanges?:()=>boolean;
  inspectAction?: NativePluginRuntimeUiRunner["inspectAction"];
  hasStatusSubscription?: NativePluginRuntimeUiRunner["hasStatusSubscription"];
  observeStatus?: NativePluginRuntimeUiRunner["observeStatus"];
  hasHistorySubscription?: NativePluginRuntimeUiRunner["hasHistorySubscription"];
  observeHistory?: NativePluginRuntimeUiRunner["observeHistory"];
  retireOnDetach?: () => Promise<void>;
  pluginId: string;
  contributionId: string;
  workspaceKey: string;
  viewId: string;
  runner: {
    call(input: {
      selectedSession?:()=>string|undefined;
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

export class GuiRunnerHandles extends Map<string, WorkspaceRunnerHandle> {
  readonly starting = new Map<string, Promise<WorkspaceRunnerHandle | undefined>>();
  closed = false;
}

interface GuiRunnerInput {
  runners: GuiRunnerHandles;
  runtime: NativePluginRuntimeAuthority;
  runnerPorts?: NativePluginGuiRunnerPorts;
  onWorkspaceFilesWritten?: () => void;
  attachmentId: string;
  sessionId?: string;
  workspaceKey: string;
  workspace: NativePluginGuiWorkspaceRef;
  pluginId: string;
  contribution: PluginUiContribution;
  viewId: string;
  copyId: string;
}

export async function ensureGuiWorkspaceRunner(input: GuiRunnerInput): Promise<WorkspaceRunnerHandle | undefined> {
  const {runtime,runners,workspaceKey,contribution,pluginId}=input;
  const attachment=runtime.authority.readAttachment(input.attachmentId);
  if (runners.closed || !contribution.runner || !attachment || attachment.workspaceKey!==workspaceKey) return;
  const sessionId=contribution.scope==="session" ? input.sessionId : undefined;
  const scope=sessionId ? {kind:"session" as const,workspaceKey,sessionId} : undefined;
  const lease=scope ? runtime.authority.readLease(scope) : undefined;
  const assembly=runtime.assemblyId(pluginId,workspaceKey);
  if(!assembly) return;
  const route=guiRunnerKey(input.attachmentId,workspaceKey,pluginId,contribution.id,sessionId);
  const key=JSON.stringify([route,attachment.generation,assembly,lease?.leaseId]);
  const existing=runners.starting.get(key);
  if(existing)return existing;
  const current=()=>!runners.closed && runtime.authority.readAttachment(input.attachmentId)===attachment &&
    runtime.assemblyId(pluginId,workspaceKey)===assembly && (!scope || runtime.authority.readLease(scope)===lease);
  const starting=assembleGuiRunner(input,current).finally(()=>{ if(runners.starting.get(key)===starting)runners.starting.delete(key); });
  runners.starting.set(key,starting);
  return starting;
}

async function assembleGuiRunner(input:GuiRunnerInput,current:()=>boolean):Promise<WorkspaceRunnerHandle | undefined> {
  if (!input.contribution.runner) return undefined;
  const attachment = input.runtime.authority.readAttachment(input.attachmentId);
  if (!attachment || attachment.workspaceKey !== input.workspaceKey) return undefined;
  const sessionId = input.contribution.scope === "session" ? input.sessionId : undefined;
  const origin = { attachmentId: attachment.attachmentId, attachmentGeneration: attachment.generation, sessionId };
  const rKey = guiRunnerKey(attachment.attachmentId, input.workspaceKey, input.pluginId, input.contribution.id, sessionId);
  const bindings: NativePluginBinding[] = [];
  for (const capId of input.contribution.capabilities) {
    const cap = getPluginUiCapability(capId);
    if (!cap?.supported) continue;
    // 会话权限只能绑定已打开且归属本工作区的会话；展示或工作区租约不能充当 session.read。
    const scope: NativePluginScope | undefined = cap.scope === "session"
      ? (sessionId ? { kind: "session", sessionId, workspaceKey: input.workspaceKey } : undefined)
      : cap.scope === "app" ? { kind: "app" }
      : cap.scope === "workspace" ? { kind: "workspace", workspaceKey: input.workspaceKey } : undefined;
    if (!scope || (scope.kind === "session" && !input.runtime.authority.readLease(scope))) continue;
    try {
      const b = input.runtime.issueBinding({
        attachmentId: input.attachmentId,
        contributionId: input.contribution.id,
        pluginId: input.pluginId,
        scope,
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
    existing.attachmentGeneration === attachment.generation &&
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
      capability: "projects.read" | typeof PLUGIN_UI_PROJECTS_LIST_CAPABILITY | "session.list" | typeof PLUGIN_UI_WORKSPACE_AUTOMATIONS_READ_CAPABILITY;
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
    if (ports?.readWorkspaceAutomations) {
      sectionReads.push({
        capability: PLUGIN_UI_WORKSPACE_AUTOMATIONS_READ_CAPABILITY,
        read: (raw, signal) => ports.readWorkspaceAutomations!(input.workspace, raw, signal),
      });
    }

    try {
      // 工作区作用域绑定排在前，确保混合 app.models.read 时 primary 仍是 workspace 绑定。
      bindings.sort((left, right) => {
        if (left.scope.kind === right.scope.kind) return 0;
        return left.scope.kind === "app" ? 1 : -1;
      });
      const domain=bindings.some(b=>b.target.family==="capability"&&(["workspace.git.read","workspace.automations.runNow"].includes(b.target.id)||(b.target.id==="workspace.files.read"&&input.contribution.subscriptions.includes("workspace.files.changed"))))?await ports?.inspectDomainRoutes?.(input.workspace):undefined;
      const rtRunner = await createNativePluginRuntimeUiRunner({
        bindings,
        contributionId: input.contribution.id,
        owner: input.runtime,
        ...(domain?.filesChanged&&ports?.prefixChanges?{prefixChanges:ports.prefixChanges}:{}),
        ...(ports?.decisions?{decisions:ports.decisions}:{}),
        ...(ports?.executions?{executions:ports.executions}:{}),
        ...(ports?.modelGate ? { modelGate: ports.modelGate } : {}),
        ...(ports?.readHostPreferences ? { readHostPreferences: ports.readHostPreferences } : {}),
        ...(ports?.readSessionHistory ? { readSessionHistory: ports.readSessionHistory } : {}),
        ...(ports?.readSessionContent ? { readSessionContent: ports.readSessionContent } : {}),
        ...(ports?.readSessionSelection ? { readSessionSelection: ports.readSessionSelection } : {}),
        ...(ports?.sessionStatus ? {sessionStatus:ports.sessionStatus} : {}),
        ...(ports?.historyUpdates ? { historyUpdates: ports.historyUpdates } : {}),
        ...(ports?.readWorkspaceFiles
          ? { readWorkspaceFiles: createSectionWorkspaceFilesReader((raw, sig) => ports.readWorkspaceFiles!(input.workspace, raw, sig)) }
          : {}),
        ...(ports?.readWorkspaceGit
          ? {
              readWorkspaceGit: (binding, raw, sig) => {
                const { request } = parsePluginGitReadRequest(raw);
                if (!request || (request.view==="head"&&!domain?.head) || binding.scope.workspaceKey !== input.workspaceKey) throw new Error("Git read unavailable");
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
        ...origin,
        hasFileChanges:rtRunner.hasFileChanges,hasGitHead:domain?.head??false,inspectAction: rtRunner.inspectAction,
        hasStatusSubscription:rtRunner.hasStatusSubscription, observeStatus:rtRunner.observeStatus,
        hasHistorySubscription: rtRunner.hasHistorySubscription,
        observeHistory: rtRunner.observeHistory,
        pluginId: input.pluginId,
        contributionId: input.contribution.id,
        workspaceKey: input.workspaceKey,
        viewId: input.viewId,
        runner: {
          call: (req) =>
            rtRunner.runner.invoke(req.action, req.input, {
              selectedSession:req.selectedSession,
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
      if (!current() || !bindings.every(b => {try {input.runtime.authority.verifyBinding(b);return true;}catch{return false;}})) {
        await handle.runner.dispose(); return undefined;
      }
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
  const allowedToFinish = input.contribution.scope === "workspace" && input.contribution.capabilities.length === 0;
  const activeJobs = new Set<Promise<unknown>>();
  const installedAssembly = input.runtime.assemblyId(input.pluginId, input.workspaceKey);
  const runner = new NativePluginUiRunner({
    authority: {
      verify: () => {
        const cur = input.runtime.generationSnapshot(input.pluginId, input.workspaceKey);
        // 已接纳的纯计算作业归 Job owner；断开客户端不等于取消作业。仍校验原安装、装配及 Host。
        const finishing = activeJobs.size > 0 && !input.runners.closed &&
          input.runtime.assemblyId(input.pluginId, input.workspaceKey) === installedAssembly;
        if ((!current() && !finishing) || !cur || cur.viewId !== input.viewId) throw new Error("Plugin install generation is no longer current");
      },
    },
    binding: runnerBinding,
    resources: resourcePort,
  });
  const handle: WorkspaceRunnerHandle = {
    ...origin,
    pluginId: input.pluginId,
    contributionId: input.contribution.id,
    workspaceKey: input.workspaceKey,
    viewId: input.viewId,
    ...(allowedToFinish ? { retireOnDetach: async () => { await Promise.allSettled(activeJobs); await runner.dispose(); } } : {}),
    runner: {
      call: (req) => {
        if (!current()) return Promise.reject(new Error("Plugin runner attachment is no longer current"));
        const result = runner.invoke(req.action, req.input, {
          ...(req.signal ? { signal: req.signal } : {}),
          ...(req.timeoutMs !== undefined ? { timeoutMs: req.timeoutMs } : {}),
        });
        if (!allowedToFinish || !req.signal) return result;
        activeJobs.add(result);
        return result.finally(() => activeJobs.delete(result));
      },
      dispose: () => runner.dispose(),
    },
    bindings: [],
  };
  if (!current()) { await runner.dispose(); return undefined; }
  input.runners.set(rKey, handle);
  return handle;
}
