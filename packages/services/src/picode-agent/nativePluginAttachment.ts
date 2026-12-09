import { Emitter, type Event } from "@picode/rpc";
import {
  isRemoteWorkspaceIdentity,
  zcodeNativePluginAttachmentParamsSchema,
  zcodeNativePluginAttachmentResultSchema,
  zcodeNativePluginGuiParamsSchema,
  zcodeNativePluginGuiResultSchema,
  zcodeNativePluginGuiTargetSchema,
  zcodeProtocolMethods,
  type ZCodeNativePluginAttachmentResult,
  type ZCodeNativePluginGuiResult,
  type ZCodeNativePluginGuiTarget,
  type ZCodeNativePluginPageRead,
  type ZCodeNativePluginPageReadPreview,
  type ZCodeNativePluginPageResult,
  type ZCodeNativePluginPageSettingsParams,
  type ZCodeNativePluginPageSettingsResult,
  type ZCodeNativePluginPageSettingsTarget,
  type ZCodeNativePluginPageTarget,
  type ZCodeWorkspaceRef,
} from "@picode/shared";
import type { NativePluginGuiEventPacket } from "../native-plugin-gui.js";
import type { IZCodeAgentService } from "./picodeAgent.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";
import { createNativePluginPageOperations } from "./nativePluginAttachmentPage.js";
import {
  guiNotificationParamsSchema,
  nativePluginCatalogChangeEvents,
  subscribeNativePluginGuiRefreshSignals,
  withNativePluginAttachment,
  workspaceKeyOf,
  type NativePluginAttachmentClientKind,
  type NativePluginAttachmentOutcome,
  type NativePluginAttachmentRuntimePolicy,
  type NativePluginCatalogChangeEvent,
} from "./nativePluginAttachmentScope.js";
import {
  createNativePluginSelectionAttestation,
  type NativePluginSelectionAttestationMethods,
} from "./nativePluginSelectionAttestation.js";

export {
  nativePluginCatalogChangeEvents,
  withNativePluginAttachment,
  type NativePluginAttachmentClientKind,
  type NativePluginAttachmentOutcome,
  type NativePluginAttachmentRuntimePolicy,
  type NativePluginCatalogChangeEvent,
};

/** 由 `createZCodeAgentService` 注册：按工作区打开实际 owner CLI client。 */
export const nativePluginAttachmentClients = new WeakMap<
  IZCodeAgentService,
  ((
    workspace: ZCodeWorkspaceRef,
    runtimePolicy?: NativePluginAttachmentRuntimePolicy,
  ) => Promise<ZCodeProtocolClient>) & { hostPreferencesWrite?: true }
>();

const GUI_UNAVAILABLE = "Plugin GUI bridge is unavailable";
const NATIVE_PLUGIN_REQUEST_TIMEOUT_MS = 15_000;
export const NATIVE_PLUGIN_DIRECTORY_REQUEST_OPTIONS = {
  timeoutMs: NATIVE_PLUGIN_REQUEST_TIMEOUT_MS,
  lifecycle: "observation" as const,
};

export interface NativePluginAttachmentFacade extends NativePluginSelectionAttestationMethods {
  readonly attachmentId: string;
  readonly connectionGeneration: number;
  readonly clientKind: NativePluginAttachmentClientKind;
  attachWorkspace(workspace: ZCodeWorkspaceRef): Promise<NativePluginAttachmentOutcome>;
  requestGui(target: ZCodeNativePluginGuiTarget): Promise<ZCodeNativePluginGuiResult>;
  onGuiEvent(workspaceKey: string): Event<NativePluginGuiEventPacket>;
  requestPage(
    target: ZCodeNativePluginPageTarget,
  ): Promise<Exclude<ZCodeNativePluginPageResult, { status: "resource" | "previewGone" }>>;
  requestPageSettings(
    workspace: ZCodeNativePluginPageTarget["workspace"],
    operation:
      | ZCodeNativePluginPageSettingsTarget
      | Pick<
          Extract<ZCodeNativePluginPageSettingsParams, { action: "offer" }>,
          "action" | "instanceId" | "event"
        >,
  ): Promise<ZCodeNativePluginPageSettingsResult | undefined>;
  readPageResource(
    workspace: ZCodeNativePluginPageTarget["workspace"],
    request: ZCodeNativePluginPageRead | ZCodeNativePluginPageReadPreview,
  ): Promise<Extract<ZCodeNativePluginPageResult, { status: "resource" | "previewGone" }> | undefined>;
  dispose(): void;
}

export function createNativePluginAttachment(input: {
  base: IZCodeAgentService;
  attachmentId: string;
  clientKind: NativePluginAttachmentClientKind;
  connectionGeneration: number;
}): NativePluginAttachmentFacade {
  const open = nativePluginAttachmentClients.get(input.base);
  // 配对手机只复用桌面工作区进程，无 owner 时由 runtime available 事件触发重读。
  const interactiveRuntimePolicy = input.clientKind === "desktop" ? "start-if-needed" : "existing-only";
  const registrations = new Map<
    string,
    { client: ZCodeProtocolClient; workspace: ZCodeWorkspaceRef }
  >();
  // 按 `runtimePolicy\0workspaceKey` 隔离在途 outcome，避免被动 `existing-only` 失败污染显式 `start-if-needed`。
  const outcomes = new Map<string, Promise<NativePluginAttachmentOutcome>>();
  const closeSubscriptions = new Map<ZCodeProtocolClient, { dispose(): void }>();
  const notifSubscriptions = new Map<ZCodeProtocolClient, { dispose(): void }>();
  const guiSubscriberCounts = new Map<string, number>();
  const guiEmitter = new Emitter<NativePluginGuiEventPacket>();
  let disposed = false;

  const outcomeKeyOf = (key: string, policy: NativePluginAttachmentRuntimePolicy) =>
    `${policy}\u0000${key}`;
  const clearWorkspaceOutcomes = (key: string) => {
    outcomes.delete(outcomeKeyOf(key, "existing-only"));
    outcomes.delete(outcomeKeyOf(key, "start-if-needed"));
  };
  const disposeRefreshSignals = subscribeNativePluginGuiRefreshSignals({
    base: input.base,
    isDisposed: () => disposed,
    listTargetWorkspaceKeys: () => new Set([...guiSubscriberCounts.keys(), ...registrations.keys()]),
    hasSubscribedWorkspace: (wKey) => guiSubscriberCounts.has(wKey) || registrations.has(wKey),
    emit: (packet) => guiEmitter.fire(packet),
  });

  function clearClientRegistrations(client: ZCodeProtocolClient) {
    for (const [key, entry] of registrations) {
      if (entry.client !== client) continue;
      registrations.delete(key);
      clearWorkspaceOutcomes(key);
    }
    closeSubscriptions.get(client)?.dispose();
    closeSubscriptions.delete(client);
    notifSubscriptions.get(client)?.dispose();
    notifSubscriptions.delete(client);
  }

  async function send(
    client: ZCodeProtocolClient,
    params: unknown,
  ): Promise<ZCodeNativePluginAttachmentResult> {
    try {
      return await client.request(
        zcodeProtocolMethods.nativePluginAttachment,
        params,
        zcodeNativePluginAttachmentResultSchema,
        NATIVE_PLUGIN_DIRECTORY_REQUEST_OPTIONS,
      );
    } catch {
      return { status: "error", code: "attachment-failed" };
    }
  }

  function detachParams(workspace: ZCodeWorkspaceRef) {
    const parsed = zcodeNativePluginAttachmentParamsSchema.safeParse({
      action: "detach",
      attachmentId: input.attachmentId,
      connectionGeneration: input.connectionGeneration,
      workspace,
    });
    return parsed.success ? parsed.data : undefined;
  }

  async function attach(
    workspace: ZCodeWorkspaceRef,
    runtimePolicy: NativePluginAttachmentRuntimePolicy,
  ): Promise<NativePluginAttachmentOutcome> {
    const key = workspaceKeyOf(workspace);
    if (disposed) return { status: "error", code: "invalid-operation" };
    if (
      !open ||
      workspace.remoteSessionId ||
      isRemoteWorkspaceIdentity(workspace.workspaceIdentity ?? "")
    ) {
      return { status: "error", code: "unsupported-scope" };
    }
    const previous = registrations.get(key);
    let client: ZCodeProtocolClient;
    try {
      client = previous?.client ?? (await open(workspace, runtimePolicy));
    } catch {
      return { status: "error", code: "attachment-failed" };
    }
    if (disposed || client.isDisposed) return { status: "error", code: "invalid-operation" };
    const parsed = zcodeNativePluginAttachmentParamsSchema.safeParse({
      action: "attach",
      attachmentId: input.attachmentId,
      clientKind: input.clientKind,
      connectionGeneration: input.connectionGeneration,
      workspace,
    });
    if (!parsed.success) return { status: "error", code: "invalid-operation" };
    // 并发打开可能已登记其他代次，迟到的 owner 不能覆盖它。
    const current = registrations.get(key);
    if (current && current.client !== client) return { status: "error", code: "invalid-operation" };
    if (!closeSubscriptions.has(client)) {
      closeSubscriptions.set(client, client.onClose(() => clearClientRegistrations(client)));
    }
    if (!notifSubscriptions.has(client) && typeof client.onNotification === "function") {
      notifSubscriptions.set(
        client,
        client.onNotification(({ method, params }) => {
          if (disposed || client.isDisposed || method !== zcodeProtocolMethods.nativePluginGui) {
            return;
          }
          const ev = guiNotificationParamsSchema.safeParse(params);
          if (!ev.success) return;
          if (registrations.get(ev.data.workspaceKey)?.client !== client) return;
          guiEmitter.fire(ev.data);
        }),
      );
    }
    const owner = current ?? { client, workspace };
    registrations.set(key, owner);
    // 旧 CLI 的严格 schema 会完整拒绝新字段；仅这种明确未执行的回执可降级重试登记。
    let result=await send(client,parsed.data.action==="attach"?{...parsed.data,toolInteractionVersion:1}:parsed.data);
    if(result.status==="error"&&result.code==="invalid-operation"&&!disposed&&!client.isDisposed)result=await send(client,parsed.data);
    if (disposed || client.isDisposed || registrations.get(key) !== owner) {
      return { status: "error", code: "invalid-operation" };
    }
    if (result.status !== "ok") {
      if (!current && result.code !== "attachment-failed") registrations.delete(key);
      return result;
    }
    return result.hostId === undefined
      ? { status: "attached" }
      : { status: "attached", hostId: result.hostId };
  }

  async function withPageOwner<T>(
    workspace: ZCodeNativePluginPageTarget["workspace"],
    request: (client: ZCodeProtocolClient) => Promise<T>,
  ): Promise<T | undefined> {
    if (
      disposed ||
      workspace.remoteSessionId ||
      isRemoteWorkspaceIdentity(workspace.workspaceIdentity ?? "")
    ) {
      return undefined;
    }
    const key = workspaceKeyOf(workspace);
    const owner = registrations.get(key);
    if (!owner || owner.client.isDisposed) return undefined;
    const { client } = owner;
    const result = await request(client).catch(() => undefined);
    if (disposed || client.isDisposed || registrations.get(key) !== owner) return undefined;
    return result;
  }

  const pageTimeout = { timeoutMs: NATIVE_PLUGIN_REQUEST_TIMEOUT_MS };

  const selectionAttestation = createNativePluginSelectionAttestation({
    connection: {
      connectionAttachmentId: input.attachmentId,
      connectionGeneration: input.connectionGeneration,
      clientKind: input.clientKind,
    },
    isDisposed: () => disposed,
    readOwner: (key) => registrations.get(key),
    timeout: pageTimeout,
  });

  function attachWithPolicy(
    workspace: ZCodeWorkspaceRef,
    runtimePolicy: NativePluginAttachmentRuntimePolicy,
  ): Promise<NativePluginAttachmentOutcome> {
    if (disposed) return Promise.resolve({ status: "error", code: "invalid-operation" });
    const key = workspaceKeyOf(workspace);
    const client = registrations.get(key)?.client;
    // disposeAndWait 可能不会触发 onClose，复用缓存前同步清理登记和两种策略的结果。
    if (client?.isDisposed) clearClientRegistrations(client);
    const cacheKey = outcomeKeyOf(key, runtimePolicy);
    // 已有附着成功时优先复用另一策略的成功结论；失败的 existing-only 绝不能污染 start-if-needed。
    const shared =
      outcomes.get(cacheKey) ??
      (registrations.has(key)
        ? outcomes.get(
            outcomeKeyOf(key, runtimePolicy === "existing-only" ? "start-if-needed" : "existing-only"),
          )
        : undefined);
    if (shared) return shared;
    const outcome = attach(workspace, runtimePolicy).then((result) => {
      if (result.status === "error" && result.code !== "unsupported-scope") {
        if (outcomes.get(cacheKey) === outcome) outcomes.delete(cacheKey);
      }
      return result;
    });
    outcomes.set(cacheKey, outcome);
    return outcome;
  }

  const pageOps = createNativePluginPageOperations({
    connectionAttachmentId: input.attachmentId,
    connectionGeneration: input.connectionGeneration,
    pageTimeout,
    isDisposed: () => disposed,
    attachWorkspace: (workspace) => attachWithPolicy(workspace, interactiveRuntimePolicy),
    withPageOwner,
  });

  const facade: NativePluginAttachmentFacade = {
    attachmentId: input.attachmentId,
    clientKind: input.clientKind,
    connectionGeneration: input.connectionGeneration,
    attachWorkspace(workspace) {
      return attachWithPolicy(workspace, "existing-only");
    },
    async requestGui(rawTarget) {
      const target = zcodeNativePluginGuiTargetSchema.safeParse(rawTarget);
      if (!target.success || disposed) throw new Error(GUI_UNAVAILABLE);
      const ws = target.data.workspace;
      if (ws.remoteSessionId || isRemoteWorkspaceIdentity(ws.workspaceIdentity ?? "")) {
        throw new Error(GUI_UNAVAILABLE);
      }
      const key = workspaceKeyOf(ws);
      const workspaceRef: ZCodeWorkspaceRef = {
        workspacePath: ws.workspacePath,
        workspaceKey: key,
        ...(ws.workspaceIdentity ? { workspaceIdentity: ws.workspaceIdentity } : {}),
      };
      // 观察只能到已有附件。目录刷新或冷会话的挂载不能为了探测而拉起 CLI。
      if (target.data.kind !== "observeSessionSurface" && target.data.kind !== "authorizeContextInput" && target.data.kind!=="handoffSession" && target.data.kind!=="inspectSessionHandoffs") {
        const outcome = await attachWithPolicy(workspaceRef, interactiveRuntimePolicy);
        if (outcome.status !== "attached" || disposed) throw new Error(GUI_UNAVAILABLE);
      }
      const owner = registrations.get(key);
      if (!owner || owner.client.isDisposed) throw new Error(GUI_UNAVAILABLE);
      const frame = zcodeNativePluginGuiParamsSchema.safeParse({
        attachmentId: input.attachmentId,
        clientKind: input.clientKind,
        connectionGeneration: input.connectionGeneration,
        workspace: workspaceRef,
        operation: target.data,
      });
      if (!frame.success) throw new Error(GUI_UNAVAILABLE);
      const { client } = owner;
      const result = await client.request(
        target.data.kind === "observeSessionSurface" ? zcodeProtocolMethods.nativePluginObserveSessionSurface : target.data.kind === "authorizeContextInput" ? zcodeProtocolMethods.nativePluginAuthorizeContextInput : target.data.kind==="handoffSession"||target.data.kind==="inspectSessionHandoffs"?zcodeProtocolMethods.nativePluginSessionHandoff:zcodeProtocolMethods.nativePluginGui,
        frame.data,
        zcodeNativePluginGuiResultSchema,
        (target.data.kind === "listContributions"||target.data.kind==="listPublicContributions") ? NATIVE_PLUGIN_DIRECTORY_REQUEST_OPTIONS : pageTimeout,
      );
      if (disposed || client.isDisposed || registrations.get(key) !== owner) {
        throw new Error(GUI_UNAVAILABLE);
      }
      return result;
    },
    onGuiEvent(wKey) {
      return (listener) => {
        guiSubscriberCounts.set(wKey, (guiSubscriberCounts.get(wKey) ?? 0) + 1);
        const sub = guiEmitter.event((packet) => {
          if (packet.workspaceKey === wKey) listener(packet);
        });
        return {
          dispose() {
            sub.dispose();
            const next = (guiSubscriberCounts.get(wKey) ?? 1) - 1;
            if (next <= 0) guiSubscriberCounts.delete(wKey);
            else guiSubscriberCounts.set(wKey, next);
          },
        };
      };
    },
    requestPage(rawTarget) {
      return pageOps.requestPage(rawTarget);
    },
    requestPageSettings(workspace, operation) {
      return pageOps.requestPageSettings(workspace, operation);
    },
    readPageResource(workspace, rawRequest) {
      return pageOps.readPageResource(workspace, rawRequest);
    },
    async attestSelectionTicket(workspace, attestInput) {
      return selectionAttestation.attestSelectionTicket(workspace, attestInput);
    },
    async attestSelectionHandover(workspace, attestInput) {
      return selectionAttestation.attestSelectionHandover(workspace, attestInput);
    },
    async attestOpenWorkspaceFile(workspace, attestInput) {
      return selectionAttestation.attestOpenWorkspaceFile(workspace, attestInput);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      disposeRefreshSignals();
      guiSubscriberCounts.clear();
      outcomes.clear();
      for (const { client, workspace } of registrations.values()) {
        if (client.isDisposed) continue;
        const params = detachParams(workspace);
        if (!params) continue;
        void send(client, params);
      }
      registrations.clear();
      for (const subscription of closeSubscriptions.values()) subscription.dispose();
      closeSubscriptions.clear();
      for (const subscription of notifSubscriptions.values()) subscription.dispose();
      notifSubscriptions.clear();
      guiEmitter.dispose();
    },
  };
  return facade;
}
