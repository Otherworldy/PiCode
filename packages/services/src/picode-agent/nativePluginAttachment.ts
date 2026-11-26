import { Emitter, type Event } from "@picode/rpc";
import {
  isRemoteWorkspaceIdentity,
  ZCODE_NATIVE_PLUGIN_PAGE_CONTROL_STATUS,
  zcodeNativePluginAttachmentParamsSchema,
  zcodeNativePluginAttachmentResultSchema,
  zcodeNativePluginGuiEventSchema,
  zcodeNativePluginGuiParamsSchema,
  zcodeNativePluginGuiResultSchema,
  zcodeNativePluginGuiTargetSchema,
  zcodeNativePluginPageParamsSchema,
  zcodeNativePluginPageReadSchema,
  zcodeNativePluginPageResultSchema,
  zcodeNativePluginPageSettingsParamsSchema,
  zcodeNativePluginPageSettingsResultSchema,
  zcodeNativePluginPageTargetSchema,
  zcodeProtocolMethods,
  type ZCodeNativePluginAttachmentResult,
  type ZCodeNativePluginGuiResult,
  type ZCodeNativePluginGuiTarget,
  type ZCodeNativePluginPageRead,
  type ZCodeNativePluginPageResult,
  type ZCodeNativePluginPageSettingsParams,
  type ZCodeNativePluginPageSettingsResult,
  type ZCodeNativePluginPageSettingsTarget,
  type ZCodeNativePluginPageTarget,
  type ZCodeWorkspaceRef,
} from "@picode/shared";
import { z } from "zod";
import type { NativePluginGuiEventPacket } from "../native-plugin-gui.js";
import type { IZCodeAgentService } from "./picodeAgent.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";
import { readWorkspaceRef, workspaceKeyOf } from "./nativePluginAttachmentScope.js";
import {
  createNativePluginSelectionAttestation,
  type NativePluginSelectionAttestationMethods,
} from "./nativePluginSelectionAttestation.js";

/** 由 `createZCodeAgentService` 注册：按工作区打开实际 owner CLI client。 */
export const nativePluginAttachmentClients = new WeakMap<
  IZCodeAgentService,
  ((workspace: ZCodeWorkspaceRef) => Promise<ZCodeProtocolClient>) & { hostPreferencesWrite?: true }
>();

export type NativePluginAttachmentClientKind = "desktop" | "mobile" | "web";

type NativePluginAttachmentErrorCode = Extract<
  ZCodeNativePluginAttachmentResult,
  { status: "error" }
>["code"];

export type NativePluginAttachmentOutcome =
  | { status: "attached"; hostId?: string }
  | { status: "error"; code: NativePluginAttachmentErrorCode };

type PageControlResult = Exclude<ZCodeNativePluginPageResult, { status: "resource" }>;
const PAGE_UNAVAILABLE = "Plugin page is not available";
const GUI_UNAVAILABLE = "Plugin GUI bridge is unavailable";
const NATIVE_PLUGIN_REQUEST_TIMEOUT_MS = 15_000;

const guiNotificationParamsSchema = z.strictObject({
  sequence: z.number().int().nonnegative(),
  workspaceKey: z.string().min(1).max(4096),
  event: zcodeNativePluginGuiEventSchema,
});

export interface NativePluginAttachmentFacade extends NativePluginSelectionAttestationMethods {
  readonly attachmentId: string;
  readonly connectionGeneration: number;
  readonly clientKind: NativePluginAttachmentClientKind;
  attachWorkspace(workspace: ZCodeWorkspaceRef): Promise<NativePluginAttachmentOutcome>;
  requestGui(target: ZCodeNativePluginGuiTarget): Promise<ZCodeNativePluginGuiResult>;
  onGuiEvent(workspaceKey: string): Event<NativePluginGuiEventPacket>;
  requestPage(target: ZCodeNativePluginPageTarget): Promise<PageControlResult>;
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
    request: ZCodeNativePluginPageRead,
  ): Promise<Extract<ZCodeNativePluginPageResult, { status: "resource" }> | undefined>;
  dispose(): void;
}

export function withNativePluginAttachment<T extends object>(
  service: T,
  facade: Pick<NativePluginAttachmentFacade, "attachWorkspace">,
  onOutcome?: (workspace: ZCodeWorkspaceRef, outcome: NativePluginAttachmentOutcome) => void,
): T {
  return new Proxy(service, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver) as unknown;
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        const shouldAttach =
          property === "listPlugins" ||
          property === "getPluginsOverview" ||
          property === "getPluginCapabilities";
        const workspace = shouldAttach ? readWorkspaceRef(args[0]) : undefined;
        if (workspace) {
          void facade
            .attachWorkspace(workspace)
            .then((outcome) => onOutcome?.(workspace, outcome))
            .catch(() => undefined);
        }
        return (value as (...callArgs: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}

export function createNativePluginAttachment(input: {
  base: IZCodeAgentService;
  attachmentId: string;
  clientKind: NativePluginAttachmentClientKind;
  connectionGeneration: number;
}): NativePluginAttachmentFacade {
  const open = nativePluginAttachmentClients.get(input.base);
  const registrations = new Map<
    string,
    { client: ZCodeProtocolClient; workspace: ZCodeWorkspaceRef }
  >();
  const outcomes = new Map<string, Promise<NativePluginAttachmentOutcome>>();
  const closeSubscriptions = new Map<ZCodeProtocolClient, { dispose(): void }>();
  const notifSubscriptions = new Map<ZCodeProtocolClient, { dispose(): void }>();
  const guiEmitter = new Emitter<NativePluginGuiEventPacket>();
  let disposed = false;

  async function send(
    client: ZCodeProtocolClient,
    params: unknown,
  ): Promise<ZCodeNativePluginAttachmentResult> {
    try {
      return await client.request(
        zcodeProtocolMethods.nativePluginAttachment,
        params,
        zcodeNativePluginAttachmentResultSchema,
        { timeoutMs: NATIVE_PLUGIN_REQUEST_TIMEOUT_MS },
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

  async function attach(workspace: ZCodeWorkspaceRef): Promise<NativePluginAttachmentOutcome> {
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
      client = previous?.client ?? (await open(workspace));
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
    if (!closeSubscriptions.has(client)) {
      closeSubscriptions.set(
        client,
        client.onClose(() => {
          closeSubscriptions.get(client)?.dispose();
          closeSubscriptions.delete(client);
          notifSubscriptions.get(client)?.dispose();
          notifSubscriptions.delete(client);
          for (const [trackedKey, entry] of registrations) {
            if (entry.client === client) {
              registrations.delete(trackedKey);
              outcomes.delete(trackedKey);
            }
          }
        }),
      );
    }
    if (!notifSubscriptions.has(client) && typeof client.onNotification === "function") {
      notifSubscriptions.set(
        client,
        client.onNotification(({ method, params }) => {
          if (disposed || method !== zcodeProtocolMethods.nativePluginGui) return;
          const ev = guiNotificationParamsSchema.safeParse(params);
          if (!ev.success) return;
          if (registrations.get(ev.data.workspaceKey)?.client !== client) return;
          guiEmitter.fire(ev.data);
        }),
      );
    }
    registrations.set(key, { client, workspace });
    const result = await send(client, parsed.data);
    if (disposed || client.isDisposed) return { status: "error", code: "invalid-operation" };
    if (result.status !== "ok") {
      if (!previous && result.code !== "attachment-failed") registrations.delete(key);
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

  const facade: NativePluginAttachmentFacade = {
    attachmentId: input.attachmentId,
    clientKind: input.clientKind,
    connectionGeneration: input.connectionGeneration,
    attachWorkspace(workspace) {
      if (disposed) return Promise.resolve({ status: "error", code: "invalid-operation" });
      const key = workspaceKeyOf(workspace);
      const existing = outcomes.get(key);
      if (existing) return existing;
      const outcome = attach(workspace).then((result) => {
        if (result.status === "error" && result.code !== "unsupported-scope") {
          if (outcomes.get(key) === outcome) outcomes.delete(key);
        }
        return result;
      });
      outcomes.set(key, outcome);
      return outcome;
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
      const outcome = await facade.attachWorkspace(workspaceRef);
      if (outcome.status !== "attached" || disposed) throw new Error(GUI_UNAVAILABLE);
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
        zcodeProtocolMethods.nativePluginGui,
        frame.data,
        zcodeNativePluginGuiResultSchema,
        pageTimeout,
      );
      if (disposed || client.isDisposed || registrations.get(key)?.client !== client) {
        throw new Error(GUI_UNAVAILABLE);
      }
      return result;
    },
    onGuiEvent(wKey) {
      return (listener) =>
        guiEmitter.event((packet) => {
          if (packet.workspaceKey === wKey) listener(packet);
        });
    },
    async requestPage(rawTarget) {
      const target = zcodeNativePluginPageTargetSchema.safeParse(rawTarget);
      if (!target.success || disposed) throw new Error(PAGE_UNAVAILABLE);
      const { workspace, kind } = target.data;
      const frame = zcodeNativePluginPageParamsSchema.safeParse({
        ...target.data,
        connectionAttachmentId: input.attachmentId,
        connectionGeneration: input.connectionGeneration,
      });
      if (!frame.success) throw new Error(PAGE_UNAVAILABLE);
      if (kind !== "close" && kind !== "recheckCopyText" && kind !== "configureSettingsPage") {
        const outcome = await facade.attachWorkspace({
          ...workspace,
          workspaceKey: workspaceKeyOf(workspace),
        });
        if (outcome.status !== "attached") throw new Error(PAGE_UNAVAILABLE);
      }
      const result = await withPageOwner(workspace, (client) =>
        client.request(
          zcodeProtocolMethods.nativePluginPage,
          frame.data,
          zcodeNativePluginPageResultSchema,
          pageTimeout,
        ),
      );
      if (
        result &&
        result.status !== "resource" &&
        result.status === ZCODE_NATIVE_PLUGIN_PAGE_CONTROL_STATUS[kind]
      ) {
        return result;
      }
      throw new Error(PAGE_UNAVAILABLE);
    },
    async requestPageSettings(workspace, operation) {
      const frame = zcodeNativePluginPageSettingsParamsSchema.safeParse({
        ...operation,
        workspace,
        connectionAttachmentId: input.attachmentId,
        connectionGeneration: input.connectionGeneration,
      });
      if (!frame.success) return undefined;
      return withPageOwner(workspace, (client) =>
        client.request(
          zcodeProtocolMethods.nativePluginPageSettings,
          frame.data,
          zcodeNativePluginPageSettingsResultSchema,
          pageTimeout,
        ),
      );
    },
    async readPageResource(workspace, rawRequest) {
      const request = zcodeNativePluginPageReadSchema.safeParse(rawRequest);
      if (!request.success) return undefined;
      const result = await withPageOwner(workspace, (client) =>
        client.request(
          zcodeProtocolMethods.nativePluginPage,
          request.data,
          zcodeNativePluginPageResultSchema,
          pageTimeout,
        ),
      );
      return result?.status === "resource" ? result : undefined;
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
      outcomes.clear();
      for (const { client, workspace } of registrations.values()) {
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
