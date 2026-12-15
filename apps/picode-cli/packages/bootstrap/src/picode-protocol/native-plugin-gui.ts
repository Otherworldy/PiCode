import {
  getPluginUiSlot,
  isPluginModeContribution,
  isPluginUiContribution,
  PLUGIN_TOOL_INTERACTION_RESPOND,
  PLUGIN_UI_KIND_VERSION,
  resolvePluginUiContribution,
  type PluginGuiFrozenContext,
  type PluginUiContribution,
  type PluginUiScalar,
} from "@picode/contracts";
import { PluginGuiHub, workspaceKey } from "@picode/pi-host";
import {
  zcodeNativePluginGuiParamsSchema,
  type ZCodeNativePluginGuiContributionDescriptor,
  type ZCodeNativePluginGuiEvent,
  type ZCodeNativePluginGuiJobSnapshot,
  type ZCodeNativePluginGuiParams,
  type ZCodeNativePluginGuiResult,
  type ZCodeNativePluginModeDescriptor,
} from "@picode/shared";
import { attachmentIdFor, isUnsupportedNativePluginScope } from "./native-plugin-attachment.js";
import {
  ensureGuiWorkspaceRunner,
  type NativePluginGuiRunnerPorts,
  GuiRunnerHandles,
} from "./native-plugin-gui-runners.js";
import { guiRunnerKey, type PageRunnerInspector } from "./native-plugin-runner-dispatch.js";
import { NativePluginJobRegistry } from "./native-plugin-jobs.js";
import {HandoffOffers} from "./native-plugin-handoff-offers.js";
import {sessionMenuHandoff} from "./native-plugin-gui-handoff.js";
import { PluginContextReceipts } from "./native-plugin-context-receipts.js";
import { queryContextReference } from "./native-plugin-context-references.js";
import { NativePluginGuiObservations } from "./native-plugin-gui-observations.js";
import type { NativePluginRuntimeAuthority } from "./native-plugin-runtime-authority.js";

const MAX_COMMAND_CACHE = 256;
const MAX_WAITERS = 64;

export interface NativePluginGuiProtocolOptions {
  getRuntime: () => NativePluginRuntimeAuthority | undefined;
  getHub: () => PluginGuiHub | undefined;
  runnerPorts?: NativePluginGuiRunnerPorts;
  jobRegistry?: NativePluginJobRegistry;
}

/**
 * CLI 侧统一原生插件 GUI Bridge 协议入口（`nativePlugin/gui`）。
 */
export function createProtocolNativePluginGui(options: NativePluginGuiProtocolOptions) {
  const commandCache = new Map<string, Extract<ZCodeNativePluginGuiResult, { status: "called" }>>();
  const runners = new GuiRunnerHandles();
  const observations = new NativePluginGuiObservations();
  const previews=new PluginContextReceipts();
  const offers=new HandoffOffers();
  const retiring = new Set<Promise<void>>();
  const jobs = options.jobRegistry ?? new NativePluginJobRegistry();
  const waiters = new Set<() => void>();
  let disposed = false;

  let unsubscribeHub: (() => void) | undefined;
  let unsubscribeRuntime: (() => void) | undefined;

  function ensureHubSubscribed() {
    if (disposed || unsubscribeHub) return;
    const hub = options.getHub();
    if (hub) unsubscribeHub = hub.onEvent(() => wakeWaiters());
  }

  function ensureRuntimeCloseSubscribed(runtime: NativePluginRuntimeAuthority) {
    if (disposed || unsubscribeRuntime) return;
    unsubscribeRuntime = runtime.onClose(async (event) => {
      observations.invalidate(event);
      if (event.kind === "dispose") {
        runners.closed = true;
        jobs.cancelAll();
        const closing = [...retiring, ...[...runners.values()].map((h) => h.runner.dispose())];
        runners.clear();
        await Promise.allSettled(closing);
        return;
      }
      if (event.kind === "attachment" || event.kind === "session") {
        const closing: Promise<void>[] = [];
        for (const [key, handle] of runners) {
          if (event.kind === "attachment" ? handle.attachmentId !== event.attachmentId :
              handle.workspaceKey !== event.workspaceKey || handle.sessionId !== event.sessionId) continue;
          runners.delete(key);
          const release = event.kind === "attachment" && handle.retireOnDetach ? handle.retireOnDetach() : handle.runner.dispose();
          retiring.add(release);
          closing.push(release.finally(() => retiring.delete(release)));
        }
        await Promise.allSettled(closing);
      }
      if (event.kind === "grantsRevoked" || event.kind === "pluginDisabled") {
        const targetWorkspace = event.kind === "pluginDisabled" ? event.workspaceKey : undefined;
        jobs.cancelPlugin(event.pluginId, targetWorkspace);
        const closing: Array<Promise<void>> = [];
        for (const [k, handle] of [...runners.entries()]) {
          if (handle.pluginId !== event.pluginId) continue;
          if (targetWorkspace !== undefined && handle.workspaceKey !== targetWorkspace) continue;
          runners.delete(k);
          closing.push(handle.runner.dispose());
        }
        await Promise.allSettled(closing);
      }
    });
  }

  function wakeWaiters() {
    for (const wake of waiters) wake();
  }

  function verifyAttachment(params: ZCodeNativePluginGuiParams) {
    const runtime = options.getRuntime();
    if (disposed || !runtime) return { ok: false as const, code: "plugin_gui_unavailable" };
    if (isUnsupportedNativePluginScope(params.workspace)) {
      return { ok: false as const, code: "plugin_gui_unsupported" };
    }
    const key = workspaceKey(params.workspace.workspaceIdentity, params.workspace.workspacePath);
    const attId = attachmentIdFor(params.attachmentId, params.workspace);
    if (runtime.clientAttachments.readConnectionGeneration(attId) !== params.connectionGeneration) {
      return { ok: false as const, code: "plugin_gui_detached" };
    }
    const attachment = runtime.authority.readAttachment(attId);
    if (!attachment || attachment.hostId !== runtime.hostId || attachment.workspaceKey !== key) {
      return { ok: false as const, code: "plugin_gui_detached" };
    }
    ensureRuntimeCloseSubscribed(runtime);
    return { ok: true as const, runtime, workspaceKey: key, attachmentId: attId };
  }

  async function waitForChange(holdMs: number, predicate: () => boolean): Promise<void> {
    if (holdMs <= 0 || predicate() || waiters.size >= MAX_WAITERS) return;
    ensureHubSubscribed();
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        waiters.delete(onWake);
        resolve();
      };
      const onWake = () => {
        if (disposed || predicate()) finish();
      };
      const timer = setTimeout(finish, holdMs);
      timer.unref();
      waiters.add(onWake);
    });
  }

  const inspectRunnerAction: PageRunnerInspector = (page, id, kind,version) => {
    const { binding, contributionId, session } = page;
    const { attachment, pluginId } = binding;
    const hub = options.getHub();
    if (disposed || !hub) return "unsupported_route";
    const h = runners.get(guiRunnerKey(attachment.attachmentId, attachment.workspaceKey, pluginId, contributionId, session?.id));
    if (!h?.inspectAction || h.viewId !== binding.viewId || h.attachmentGeneration !== attachment.generation ||
        !h.bindings.every(b => b.assemblyId === binding.assemblyId && b.installIdentity === binding.installIdentity)) return "unsupported_route";
    if(id==="workspace.git.read"&&version===2&&!h.hasGitHead)return "unsupported_route";
    if (kind === "event") return ((id==="workspace.files.changed"&&h.hasFileChanges?.())||(id === "session.history.changed" && h.hasHistorySubscription?.()) ||
      (id === "session.status.changed" && h.hasStatusSubscription?.())) ? "available" : "unsupported_route";
    // 普通调用优先派给 Extension，作业则直接走 runner；同名自通信回调不证明宿主能力可用。
    return h.inspectAction(id, action => action.execution === "job" ||
      !hub.hasCallHandler(pluginId, action.id, attachment.workspaceKey, page.dispatchSessionId));
  };

  return {
    inspectRunnerAction,
    resolveContextReceipts: previews.resolve.bind(previews),
    async request(raw: unknown, channel?: "observation" | "contextInput" | "gui" | "sessionHandoff"): Promise<
      | { status: "ok"; result: ZCodeNativePluginGuiResult }
      | { status: "error"; code: string; message: string }
    > {
      const parsed = zcodeNativePluginGuiParamsSchema.safeParse(raw);
      if(parsed.success && (parsed.data.operation.kind==="handoffSession"||parsed.data.operation.kind==="inspectSessionHandoffs") && channel!=="sessionHandoff")return {status:"error",code:"plugin_gui_invalid",message:"Authenticated handoff required"};
      if (!parsed.success || (channel && channel !== (parsed.data.operation.kind === "observeSessionSurface" ? "observation" : parsed.data.operation.kind === "authorizeContextInput" ? "contextInput" : parsed.data.operation.kind==="handoffSession"||parsed.data.operation.kind==="inspectSessionHandoffs"?"sessionHandoff":"gui"))) {
        return { status: "error", code: "plugin_gui_invalid", message: "Invalid nativePlugin/gui request" };
      }
      const params = parsed.data;
      const auth = verifyAttachment(params);
      if (!auth.ok) {
        return { status: "error", code: auth.code, message: "Native plugin GUI attachment is unavailable" };
      }
      const hub = options.getHub();
      if (!hub) {
        return { status: "error", code: "plugin_gui_unavailable", message: "Plugin GUI hub unavailable" };
      }
      const { runtime, workspaceKey: wKey, attachmentId } = auth;
      const op = params.operation;

      switch (op.kind) {
        case "inspectSessionHandoffs":
        case "handoffSession": {
          const result=await sessionMenuHandoff(op,{offers,runtime,runners,runnerPorts:options.runnerPorts,hub,attachmentId,workspaceKey:wKey,current:()=>verifyAttachment(params).ok});
          return {status:"ok",result};
        }
        case "observeSessionSurface": {
          const active = await observations.request(runtime, runners, options.runnerPorts, attachmentId, wKey, op,
            () => hub.invalidateWorkspace({pluginId:op.pluginId,workspaceKey:wKey}));
          return {status:"ok",result:{status:"sessionObservation",active}};
        }
        case "authorizeContextInput":
          return {status:"ok",result:{status:"contextInputAuthorized",authorized:previews.authorize(op.receipts,{...op,workspaceKey:wKey},{attachmentId,generation:params.connectionGeneration})}};
        case "queryContextReference": {
          const attachment=runtime.authority.readAttachment(attachmentId);
          const current=()=>!disposed && runtime.authority.readAttachment(attachmentId)===attachment && verifyAttachment(params).ok;
          const route={runtime,runners,runnerPorts:options.runnerPorts,workspaceKey:wKey,attachmentId,current};
          let proof:(()=>boolean)|undefined;
          const response=await queryContextReference(op,{...route,onPreview:check=>{proof=check;}});
          if(response.kind==="preview" && proof?.()){
            const {id,version}=response.reference.preview;
            previews.remember(response,op.sessionId,{attachmentId,generation:params.connectionGeneration},proof,()=>queryContextReference({...op,input:{step:"preview",id,version}},route));
          }
          return {status:"ok",result:{status:"contextReference",response}};
        }
        case "listContextProviders":
        case "listPublicContributions":
        case "listContributions": {
          const preparation = await runtime.prepare({
            workspaceKey: wKey,
            workspacePath: op.workspace.workspacePath,
          });
          // 装配期间连接可能已断开或换代，迟到的目录不能越过附件鉴权。
          const current = verifyAttachment(params);
          if (!current.ok) {
            return { status: "error", code: current.code, message: "Native plugin GUI attachment is unavailable" };
          }
          if (preparation === "unavailable") {
            return {
              status: "error",
              code: "plugin_gui_directory_unavailable",
              message: "Native plugin directory is unavailable",
            };
          }
          const assembled = runtime.listAssembledContributions(wKey);
          const descriptors: ZCodeNativePluginGuiContributionDescriptor[] = [];
          const modes: ZCodeNativePluginModeDescriptor[] = [];
          const toolLabels: NonNullable<
            Extract<ZCodeNativePluginGuiResult, { status: "contributions" }>["toolLabels"]
          > = {};
          for (const gen of assembled) {
            if (op.kind!=="listContextProviders" && gen.toolLabels) {
              for (const [toolName, labelEntry] of Object.entries(gen.toolLabels)) {
                if (!Object.hasOwn(toolLabels, toolName)) {
                  toolLabels[toolName] = labelEntry;
                }
              }
            }
            for (const entry of gen.contributions) {
              if (op.kind==="listContextProviders" && (!isPluginUiContribution(entry)||entry.contextReferenceVersion!==1 || (entry.scope==="session" && (!op.sessionId||!runtime.authority.readLease({kind:"session",workspaceKey:wKey,sessionId:op.sessionId}))))) continue;
              if (isPluginModeContribution(entry)) {
                modes.push({
                  pluginId: gen.pluginId,
                  contributionId: entry.id,
                  modeId: entry.modeId,
                  title: entry.title,
                  ...(entry.titleI18n ? { titleI18n: entry.titleI18n } : {}),
                  ...(entry.description ? { description: entry.description } : {}),
                  ...(entry.descriptionI18n ? { descriptionI18n: entry.descriptionI18n } : {}),
                  ...(entry.icon ? { icon: entry.icon } : {}),
                  exclusive: entry.exclusive,
                  ...(entry.exclusiveGroup ? { exclusiveGroup: entry.exclusiveGroup } : {}),
                  ...(entry.slashCommand ? { slashCommand: entry.slashCommand } : {}),
                });
                continue;
              }
              if (!isPluginUiContribution(entry) || entry.capabilities.includes(PLUGIN_TOOL_INTERACTION_RESPOND)) continue;
              if (op.kind!=="listContextProviders" && (entry.contextReferenceVersion || (op.slot && entry.slot !== op.slot) || (entry.slot==="session.composer.contextProvider" && entry.scope==="session" && !op.sessionId))) continue;
              // 旧客户端严格校验槽位枚举，返回未协商的槽位会导致整份目录被丢弃。
              if (entry.slot === "session.composer.modelPopup" && (op.kind === "listContextProviders" ||
                (!op.includeModelPopup && op.slot !== entry.slot))) continue;
              const slotDesc = getPluginUiSlot(entry.slot);
              if (!slotDesc) continue;
              const resolution = resolvePluginUiContribution({
                contribution: entry,
                host: { kindVersion: PLUGIN_UI_KIND_VERSION, renderers: slotDesc.renderers },
              });
              if (resolution.status === "unsupported") continue;
              const hasSessionBackend = Boolean(
                op.sessionId && hub.hasSessionBackend(gen.pluginId, wKey, op.sessionId),
              );
              descriptors.push({
                pluginId: gen.pluginId,
                contributionId: entry.id,
                surfaceId: entry.surfaceId ?? entry.id,
                slot: entry.slot as ZCodeNativePluginGuiContributionDescriptor["slot"],
                container: slotDesc.container,
                scope: entry.scope,
                renderer: resolution.declaration.renderer,
                title: entry.title ?? entry.id,
                ...(entry.titleI18n ? { titleI18n: entry.titleI18n } : {}),
                ...(entry.icon ? { icon: entry.icon } : {}),
                ...(entry.badge !== undefined ? { badge: entry.badge } : {}),
                ...(op.kind==="listPublicContributions"&&entry.commandId&&gen.contributions.filter(c=>isPluginUiContribution(c)&&c.commandId===entry.commandId).length===1?{shortcutCommandId:"plugin:"+gen.commandNamespace+":"+entry.commandId}:{}),
                ...(entry.shortcut ? { shortcut: entry.shortcut } : {}),
                ...(entry.targetSurfaceId ? { targetSurfaceId: entry.targetSurfaceId } : {}),
                ...(resolution.declaration.renderer === "native" && entry.initialStateActionId
                  ? { initialStateActionId: entry.initialStateActionId }
                  : {}),
                ...(entry.confirmActionId && entry.configuredModel
                  ? { confirmActionId: entry.confirmActionId, configuredModel: entry.configuredModel }
                  : {}),
                ...(entry.toolNames ? { toolNames: entry.toolNames } : {}),
                ...(resolution.declaration.renderer === "native"
                  ? { view: resolution.declaration.view as never }
                  : { pageEntry: resolution.declaration.page.entry }),
                actionIds: entry.actions.map((a) => a.id),
                ...(op.kind==="listPublicContributions"&&entry.scope==="workspace" && resolution.declaration.renderer==="page" && entry.runner && options.runnerPorts?.decisions && ["plugin.decisions.read","plugin.decisions.write"].every(id=>entry.capabilities.includes(id))?{decisionReview:true as const}:{}),
                ...(entry.contextReferenceVersion ? {contextReferenceVersion:entry.contextReferenceVersion} : {}),
                hasBackend:
                  hasSessionBackend || entry.runner !== undefined || gen.piExtensions.length > 0,
                viewId: gen.viewId,
              });
            }
          }
          return {
            status: "ok",
            result: {
              status: "contributions",
              contributions: descriptors,
              ...(preparation === "partial" ? { partial: true } : {}),
              ...(Object.keys(toolLabels).length > 0 ? { toolLabels } : {}),
              ...(modes.length > 0 ? { modes } : {}),
            },
          };
        }

        case "subscribeSurface": {
          await runtime.waitForAssembly();
          const snapRead = () =>
            hub.readSurfaceSnapshot({
              pluginId: op.pluginId,
              surfaceId: op.surfaceId,
              workspaceKey: wKey,
              sessionId: op.sessionId,
              sinceStreamWatermark: op.sinceStreamWatermark,
            });
          let snap = snapRead();
          if (
            op.holdMs &&
            op.sinceStateRevision !== undefined &&
            snap.stateRevision === op.sinceStateRevision &&
            snap.streams.every((s) => !s.reset && s.text.length === 0)
          ) {
            await waitForChange(op.holdMs, () => {
              const cur = snapRead();
              return (
                cur.stateRevision !== op.sinceStateRevision ||
                cur.streams.some((s) => s.reset || s.text.length > 0)
              );
            });
            snap = snapRead();
          }
          return {
            status: "ok",
            result: {
              status: "surfaceState",
              pluginId: op.pluginId,
              surfaceId: op.surfaceId,
              ...(op.sessionId ? { sessionId: op.sessionId } : {}),
              stateRevision: snap.stateRevision,
              state: snap.state as never,
              streams: snap.streams,
              pendingInteractions: snap.pendingInteractions,
            },
          };
        }

        case "unsubscribeSurface":
          return { status: "ok", result: { status: "unsubscribed" } };

        case "call": {
          const cacheKey = `${attachmentId}\u0000${op.commandId}`;
          const cached = commandCache.get(cacheKey);
          if (cached) return { status: "ok", result: cached };

          await runtime.waitForAssembly();
          const assembled = runtime.listAssembledContributions(wKey).find((g) => g.pluginId === op.pluginId);
          if (!assembled || (op.expectedViewId && op.expectedViewId!==assembled.viewId)) {
            return {
              status: "ok",
              result: {
                status: "called",
                commandId: op.commandId,
                outcome: "rejected",
                code: "plugin_unavailable",
                message: "Plugin is not active in this workspace",
              },
            };
          }
          const frozen: PluginGuiFrozenContext = {
            workspacePath: op.workspace.workspacePath,
            ...(op.workspace.workspaceIdentity ? { workspaceIdentity: op.workspace.workspaceIdentity } : {}),
            ...(op.sessionId ? { sessionId: op.sessionId } : {}),
            ...op.frozenContext,
          };

          const hubResult = await hub.dispatchCall({
            pluginId: op.pluginId,
            method: op.method,
            workspaceKey: wKey,
            sessionId: op.sessionId,
            params: op.params,
            frozenContext: frozen,
          });
          if (hubResult) {
            const reply: Extract<ZCodeNativePluginGuiResult, { status: "called" }> = {
              status: "called",
              commandId: op.commandId,
              outcome: hubResult.outcome,
              ...(hubResult.outcome === "ok" && hubResult.data !== undefined ? { data: hubResult.data as never } : {}),
              ...(hubResult.outcome !== "ok" ? { code: hubResult.code, message: hubResult.message } : {}),
            };
            rememberCommand(commandCache, cacheKey, reply);
            return { status: "ok", result: reply };
          }

          const targetContrib = findRunnerContribution(assembled.contributions, op.method, op.frozenContext?.surfaceId);
          const snapGen = runtime.generationSnapshot(op.pluginId, wKey);
          if (!targetContrib || !snapGen) {
            return {
              status: "ok",
              result: {
                status: "called",
                commandId: op.commandId,
                outcome: "rejected",
                code: "method_not_found",
                message: `No handler registered for method "${op.method}"`,
              },
            };
          }
          const runnerHandle = await ensureGuiWorkspaceRunner({
            runners,
            runtime,
            runnerPorts: options.runnerPorts,
            onWorkspaceFilesWritten: () => {
              hub.invalidateWorkspace({ pluginId: op.pluginId, workspaceKey: wKey });
            },
            attachmentId,
            sessionId: op.sessionId,
            workspaceKey: wKey,
            workspace: op.workspace,
            pluginId: op.pluginId,
            contribution: targetContrib,
            viewId: snapGen.viewId,
            copyId: snapGen.copyId,
          });
          if (!runnerHandle) {
            return {
              status: "ok",
              result: {
                status: "called",
                commandId: op.commandId,
                outcome: "error",
                code: "runner_unavailable",
                message: "Plugin runner unavailable",
              },
            };
          }
          const actionDecl = targetContrib.actions.find((a) => a.id === op.method);
          if (actionDecl && actionDecl.requires.length > 0) {
            const missingOrStale = actionDecl.requires.some((capId) => {
              const b = runnerHandle.bindings.find(
                (item) => item.target.family === "capability" && item.target.id === capId,
              );
              if (!b) return true;
              try {
                runtime.authority.verifyBinding(b);
                return false;
              } catch {
                return true;
              }
            });
            if (missingOrStale) {
              return {
                status: "ok",
                result: {
                  status: "called",
                  commandId: op.commandId,
                  outcome: "rejected",
                  code: "capability_not_granted",
                  message: "Required host capability is not granted",
                },
              };
            }
          }
          try {
            const output = await runnerHandle.runner.call({
              action: op.method,
              commandId: op.commandId,
              input: { params: op.params ?? {}, frozenContext: frozen },
              sessionId: op.sessionId,
            });
            const reply: Extract<ZCodeNativePluginGuiResult, { status: "called" }> = {
              status: "called",
              commandId: op.commandId,
              outcome: "ok",
              ...(output !== undefined ? { data: output as never } : {}),
            };
            rememberCommand(commandCache, cacheKey, reply);
            return { status: "ok", result: reply };
          } catch (error) {
            return {
              status: "ok",
              result: {
                status: "called",
                commandId: op.commandId,
                outcome: "error",
                code: "runner_call_failed",
                message: (error instanceof Error ? error.message : String(error)).slice(0, 500),
              },
            };
          }
        }

        case "startJob": {
          await runtime.waitForAssembly();
          const assembled = runtime.listAssembledContributions(wKey).find((g) => g.pluginId === op.pluginId);
          if (!assembled) {
            return { status: "error", code: "plugin_unavailable", message: "Plugin is not active in this workspace" };
          }
          const targetContrib = findRunnerContribution(assembled.contributions, op.method, op.frozenContext?.surfaceId);
          const actionDecl = targetContrib?.actions.find((a) => a.id === op.method);
          const snapGen = runtime.generationSnapshot(op.pluginId, wKey);
          if (!targetContrib || !actionDecl || actionDecl.execution !== "job" || !snapGen) {
            return {
              status: "error",
              code: "job_action_not_found",
              message: `No job action registered for method "${op.method}"`,
            };
          }
          const runnerHandle = await ensureGuiWorkspaceRunner({
            runners,
            runtime,
            runnerPorts: options.runnerPorts,
            onWorkspaceFilesWritten: () => {
              hub.invalidateWorkspace({ pluginId: op.pluginId, workspaceKey: wKey });
            },
            attachmentId,
            sessionId: op.sessionId,
            workspaceKey: wKey,
            workspace: op.workspace,
            pluginId: op.pluginId,
            contribution: targetContrib,
            viewId: snapGen.viewId,
            copyId: snapGen.copyId,
          });
          if (!runnerHandle) {
            return { status: "error", code: "runner_unavailable", message: "Plugin runner unavailable" };
          }
          if (actionDecl.requires.length > 0) {
            const missingOrStale = actionDecl.requires.some((capId) => {
              const b = runnerHandle.bindings.find(
                (item) => item.target.family === "capability" && item.target.id === capId,
              );
              if (!b) return true;
              try {
                runtime.authority.verifyBinding(b);
                return false;
              } catch {
                return true;
              }
            });
            if (missingOrStale) {
              return { status: "error", code: "capability_not_granted", message: "Required host capability is not granted" };
            }
          }
          const frozen: PluginGuiFrozenContext = {
            workspacePath: op.workspace.workspacePath,
            ...(op.workspace.workspaceIdentity ? { workspaceIdentity: op.workspace.workspaceIdentity } : {}),
            ...(op.sessionId ? { sessionId: op.sessionId } : {}),
            ...op.frozenContext,
          };
          const emitJob = (job: ZCodeNativePluginGuiJobSnapshot) => {
            hub.emit(wKey, {
              type: "jobUpdated",
              pluginId: op.pluginId,
              workspaceKey: wKey,
              ...(op.sessionId ? { sessionId: op.sessionId } : {}),
              job,
            });
          };
          const job = jobs.start({
            commandKey: `${attachmentId}\u0000${op.commandId}`,
            method: op.method,
            onUpdate: emitJob,
            pluginId: op.pluginId,
            run: (signal) =>
              runnerHandle.runner.call({
                action: op.method,
                commandId: op.commandId,
                input: { params: op.params ?? {}, frozenContext: frozen },
                sessionId: op.sessionId,
                signal,
                timeoutMs: jobs.defaultTimeoutMs,
              }),
            workspaceKey: wKey,
          });
          return { status: "ok", result: { status: "jobState", job } };
        }

        case "getJob": {
          const job = jobs.get({ jobId: op.jobId, pluginId: op.pluginId, workspaceKey: wKey });
          if (!job) {
            return { status: "error", code: "plugin_gui_unknown_job", message: "Plugin job not found" };
          }
          return { status: "ok", result: { status: "jobState", job } };
        }

        case "cancelJob": {
          const job = jobs.cancel({
            jobId: op.jobId,
            onUpdate: (updated) => {
              hub.emit(wKey, {
                type: "jobUpdated",
                pluginId: op.pluginId,
                workspaceKey: wKey,
                job: updated,
              });
            },
            pluginId: op.pluginId,
            workspaceKey: wKey,
          });
          if (!job) {
            return { status: "error", code: "plugin_gui_unknown_job", message: "Plugin job not found" };
          }
          return { status: "ok", result: { status: "jobState", job } };
        }

        case "openSurface": {
          await runtime.waitForAssembly();
          const assembled = runtime.listAssembledContributions(wKey).find((g) => g.pluginId === op.pluginId);
          const exists = assembled?.contributions.some(
            (entry) => isPluginUiContribution(entry) && !entry.capabilities.includes(PLUGIN_TOOL_INTERACTION_RESPOND) &&
              (entry.id === op.surfaceId || entry.surfaceId === op.surfaceId),
          );
          if (!exists) {
            return { status: "error", code: "plugin_gui_unknown_surface", message: "Unknown plugin surface" };
          }
          return {
            status: "ok",
            result: {
              status: "surfaceOpened",
              pluginId: op.pluginId,
              surfaceId: op.surfaceId,
              ...(op.params ? { params: op.params as never } : {}),
            },
          };
        }

        case "resolveInteraction": {
          const settled = hub.resolveInteraction({
            pluginId: op.pluginId,
            sessionId: op.sessionId,
            interactionId: op.interactionId,
            outcome: op.outcome,
            values: op.values as Record<string, PluginUiScalar> | undefined,
          });
          if (!settled) {
            return { status: "error", code: "plugin_gui_unknown_interaction", message: "Interaction is no longer pending" };
          }
          return { status: "ok", result: { status: "interactionResolved", interactionId: op.interactionId } };
        }

        case "pollEvents": {
          let batch = hub.readEventsSince({
            workspaceKey: wKey,
            sessionId: op.sessionId,
            sinceSequence: op.sinceSequence,
          });
          if (op.holdMs && batch.events.length === 0 && !batch.reset) {
            await waitForChange(op.holdMs, () => {
              const cur = hub.readEventsSince({
                workspaceKey: wKey,
                sessionId: op.sessionId,
                sinceSequence: op.sinceSequence,
              });
              return cur.events.length > 0 || cur.reset;
            });
            batch = hub.readEventsSince({
              workspaceKey: wKey,
              sessionId: op.sessionId,
              sinceSequence: op.sinceSequence,
            });
          }
          return {
            status: "ok",
            result: {
              status: "events",
              sequence: batch.sequence,
              ...(batch.reset ? { reset: true } : {}),
              events: batch.events as ZCodeNativePluginGuiEvent[],
            },
          };
        }
      }
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      runners.closed = true;
      offers.clear();observations.invalidate({kind:"dispose"});
      previews.clear();
      jobs.cancelAll();
      unsubscribeHub?.();
      unsubscribeRuntime?.();
      wakeWaiters();
      for (const handle of runners.values()) {
        void handle.runner.dispose();
      }
      runners.clear();
    },
  };
}

function findRunnerContribution(entries: readonly import("@picode/contracts").PluginContribution[], method: string, surfaceId?: string) {
  const candidates = entries.filter((entry): entry is PluginUiContribution => isPluginUiContribution(entry) && Boolean(entry.runner));
  const bound = surfaceId && candidates.find(entry => entry.id === surfaceId);
  // 已定位到挂载贡献时，不能把相同名字的动作派给另一个面板的 runner。
  if (bound) return bound.actions.some(action => action.id === method) ? bound : undefined;
  return candidates.find(entry => (!surfaceId || (entry.surfaceId ?? entry.id) === surfaceId) && entry.actions.some(action => action.id === method));
}

function rememberCommand(
  cache: Map<string, Extract<ZCodeNativePluginGuiResult, { status: "called" }>>,
  key: string,
  reply: Extract<ZCodeNativePluginGuiResult, { status: "called" }>,
): void {
  cache.set(key, reply);
  if (cache.size > MAX_COMMAND_CACHE) {
    const first = cache.keys().next().value;
    if (first) cache.delete(first);
  }
}
