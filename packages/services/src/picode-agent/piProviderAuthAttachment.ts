import { Emitter, Event } from "@picode/rpc";
import {
  isRemoteWorkspaceIdentity,
  zcodePiProviderAuthEventSchema,
  zcodePiProviderAuthListResultSchema,
  zcodePiProviderAuthParamsSchema,
  zcodePiProviderAuthResultSchema,
  zcodeProtocolMethods,
  type ZCodePiProviderAuthInput,
  type ZCodePiProviderAuthViewEvent,
  type ZCodeWorkspaceRef,
} from "@picode/shared";
import type { IZCodeAgentService } from "./picodeAgent.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";

export const piProviderAuthClients = new WeakMap<
  IZCodeAgentService,
  (workspace: ZCodeWorkspaceRef) => Promise<ZCodeProtocolClient>
>();

export function createPiProviderAuthAttachment(
  base: IZCodeAgentService,
  attachmentId: string,
  allow: boolean,
) {
  const open = allow ? piProviderAuthClients.get(base) : undefined;
  const events = new Emitter<ZCodePiProviderAuthViewEvent>();
  let disposed = false;
  const clients = new Map<string, ZCodeProtocolClient>();
  const subscriptions = new Map<ZCodeProtocolClient, () => void>();
  const unavailable = { status: "error", code: "local-only" } as const;
  const invalid = { status: "error", code: "invalid-operation" } as const;

  function wire(client: ZCodeProtocolClient) {
    if (subscriptions.has(client)) return;
    const notification = client.onNotification(({ method, params }) => {
      if (disposed || method !== zcodeProtocolMethods.piProviderAuthEvent) return;
      const parsed = zcodePiProviderAuthEventSchema.safeParse(params);
      if (!parsed.success || parsed.data.attachmentId !== attachmentId) return;
      const { attachmentId: _attachmentId, ...event } = parsed.data;
      events.fire(event);
      if (event.kind === "outcome" && event.result.status === "ok") {
        void base.readWorkspacePresentation(event.workspace).catch(() => undefined);
      }
    });
    const close = client.onClose(() => {
      for (const [key, connected] of clients) {
        if (connected === client) clients.delete(key);
      }
      subscriptions.get(client)?.();
      subscriptions.delete(client);
    });
    subscriptions.set(client, () => {
      notification.dispose();
      close.dispose();
    });
  }

  return {
    onPiProviderAuthEvent: open ? events.event : Event.None,
    async requestPiProviderAuth(input: ZCodePiProviderAuthInput) {
      if (!open || disposed) return unavailable;
      try {
        const parsed = zcodePiProviderAuthParamsSchema.safeParse({ ...input, attachmentId });
        if (!parsed.success || parsed.data.action === "detach") return invalid;
        const { workspace, action } = parsed.data;
        if (
          workspace.remoteSessionId ||
          isRemoteWorkspaceIdentity(workspace.workspaceIdentity ?? "")
        )
          return unavailable;
        const workspaceKey = workspace.workspaceIdentity?.trim() || workspace.workspacePath;
        const params = { ...parsed.data, workspace: { ...workspace, workspaceKey } };
        const canOpen = action === "list" || action === "start" || action === "logout";
        const client = canOpen ? await open(workspace) : clients.get(workspaceKey);
        if (disposed || !client) return invalid;
        wire(client);
        clients.set(workspaceKey, client);
        if (action === "list") {
          return await client.request(
            zcodeProtocolMethods.piProviderAuth,
            params,
            zcodePiProviderAuthListResultSchema,
          );
        }
        const result = await client.request(
          zcodeProtocolMethods.piProviderAuth,
          params,
          zcodePiProviderAuthResultSchema,
        );
        if (action === "logout" && result.status === "ok") {
          void base.readWorkspacePresentation(params.workspace).catch(() => undefined);
        }
        return result;
      } catch {
        return { status: "error" as const, code: "status-failed" as const };
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      events.dispose();
      for (const [client, dispose] of subscriptions) {
        dispose();
        void client
          .request(
            zcodeProtocolMethods.piProviderAuth,
            { action: "detach", attachmentId },
            zcodePiProviderAuthResultSchema,
          )
          .catch(() => undefined);
      }
      subscriptions.clear();
      clients.clear();
    },
  };
}
