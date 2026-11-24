import { Emitter } from "@picode/rpc";
import { zcodeProtocolMethods, type ZCodeProtocolNotification } from "@picode/shared";
import { expect, it, vi } from "vitest";
import { getPiModelSelectionView, publishPiModelCatalog } from "./piModelCatalog.js";
import {
  createPiProviderAuthAttachment,
  piProviderAuthClients,
} from "./piProviderAuthAttachment.js";
import type { IZCodeAgentService } from "./picodeAgent.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";

const workspace = { workspacePath: "/fixture", workspaceKey: "/fixture" };

it("binds auth to a trusted Desktop attachment and detaches before a late start acknowledgement", async () => {
  const outgoing = new Emitter<ZCodeProtocolNotification>();
  const closed = new Emitter<void>();
  const result = Promise.withResolvers<{ status: "accepted"; operationId: string }>();
  const request = vi.fn(async (_method: string, params: { action: string }) => {
    if (params.action === "start") return await result.promise;
    return { status: "ok" };
  });
  const client = {
    request,
    onNotification: outgoing.event,
    onClose: closed.event,
  } as unknown as ZCodeProtocolClient;
  const base = { readWorkspacePresentation: vi.fn() } as unknown as IZCodeAgentService;
  piProviderAuthClients.set(base, async () => client);
  const attachment = createPiProviderAuthAttachment(base, "trusted-id", true);
  const mobile = createPiProviderAuthAttachment(base, "mobile-id", false);
  const listener = vi.fn();
  const subscription = attachment.onPiProviderAuthEvent(listener);
  const start = attachment.requestPiProviderAuth({
    action: "start",
    providerId: "fixture",
    workspace,
  });
  await Promise.resolve();
  expect(request.mock.calls[0]?.[1]).toMatchObject({
    action: "start",
    attachmentId: "trusted-id",
    workspace,
  });
  const notice = {
    kind: "notice",
    workspace,
    operationId: "op",
    event: { type: "progress", message: "fixture" },
  };
  outgoing.fire({
    method: zcodeProtocolMethods.piProviderAuthEvent,
    params: { ...notice, attachmentId: "another" },
  });
  expect(listener).not.toHaveBeenCalled();
  outgoing.fire({
    method: zcodeProtocolMethods.piProviderAuthEvent,
    params: { ...notice, attachmentId: "trusted-id" },
  });
  expect(listener).toHaveBeenCalledExactlyOnceWith(notice);
  expect(await mobile.requestPiProviderAuth({ action: "list", workspace })).toEqual({
    status: "error",
    code: "local-only",
  });
  attachment.dispose();
  expect(request.mock.calls[1]?.[1]).toEqual({ action: "detach", attachmentId: "trusted-id" });
  result.resolve({ status: "accepted", operationId: "op" });
  await start;
  expect(
    await attachment.requestPiProviderAuth({ action: "activate", operationId: "op", workspace }),
  ).toEqual({ status: "error", code: "local-only" });
  subscription.dispose();
  mobile.dispose();
});

it("refreshes the chat model selector when OAuth logout leaves the catalog empty", async () => {
  const outgoing = new Emitter<ZCodeProtocolNotification>();
  const closed = new Emitter<void>();
  const model = { providerId: "fixture", modelId: "oauth-model" };
  let models: (typeof model)[] = [model];
  const client = {
    async request() {
      models = [];
      return { status: "ok" };
    },
    onNotification: outgoing.event,
    onClose: closed.event,
  } as unknown as ZCodeProtocolClient;
  const readWorkspacePresentation = vi.fn(async () => {
    publishPiModelCatalog({ models });
  });
  const base = { readWorkspacePresentation } as unknown as IZCodeAgentService;
  piProviderAuthClients.set(base, async () => client);
  const attachment = createPiProviderAuthAttachment(base, "trusted-id", true);
  try {
    publishPiModelCatalog({ models });
    expect(getPiModelSelectionView()?.providers).toHaveLength(1);
    expect(
      await attachment.requestPiProviderAuth({
        action: "logout",
        providerId: "fixture",
        workspace,
      }),
    ).toEqual({ status: "ok" });
    expect(readWorkspacePresentation).toHaveBeenCalledExactlyOnceWith(workspace);
    expect(getPiModelSelectionView()?.providers).toEqual([]);
    expect(getPiModelSelectionView()?.preferredSelection).toBeUndefined();
  } finally {
    attachment.dispose();
  }
});
