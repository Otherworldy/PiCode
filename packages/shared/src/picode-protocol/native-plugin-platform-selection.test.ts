import { describe, expect, it } from "vitest";
import {
  PLUGIN_PLATFORM_SELECTION_HANDOVER_METHOD,
  PLUGIN_PLATFORM_SELECTION_TICKET_METHOD,
} from "../plugin-platform-selection-handover.js";
import {
  zcodeNativePluginOpenWorkspaceFileParamsSchema,
  zcodeNativePluginOpenWorkspaceFileResultSchema,
  zcodeNativePluginSelectionHandoverParamsSchema,
  zcodeNativePluginSelectionHandoverResultSchema,
  zcodeNativePluginSelectionTicketParamsSchema,
  zcodeNativePluginSelectionTicketResultSchema,
  zcodeProtocolMethods,
} from "./index.js";

const connection = {
  connectionAttachmentId: "connection-1",
  connectionGeneration: 7,
  clientKind: "desktop" as const,
  workspace: { workspacePath: "D:/work/app" },
};

const handle = { pluginId: "plugin-a", instanceId: "page-1", surface: "page" as const };
const identity = { ...handle, bindingId: "binding-1", bindingGeneration: 4 };

const ticketParams = { hostId: "host-a", connection, instance: handle, source: "workspace" };
const handoverParams = { hostId: "host-a", connection, instance: identity, source: "workspace" };

describe("registration", () => {
  it("uses the published private method names", () => {
    expect(zcodeProtocolMethods.nativePluginSelectionTicket).toBe(
      PLUGIN_PLATFORM_SELECTION_TICKET_METHOD,
    );
    expect(zcodeProtocolMethods.nativePluginHandoverSelectedFile).toBe(
      PLUGIN_PLATFORM_SELECTION_HANDOVER_METHOD,
    );
    // 受控打开的独立授权帧与两条选择帧同级，也不是 MessagePort channel。
    expect(zcodeProtocolMethods.nativePluginOpenWorkspaceFileAuthorization).toBe(
      "nativePlugin/openWorkspaceFileAuthorization",
    );
  });
});

describe("ticket frame", () => {
  it("accepts a handle plus the Host-derived connection", () => {
    expect(zcodeNativePluginSelectionTicketParamsSchema.safeParse(ticketParams).success).toBe(true);
    expect(
      zcodeNativePluginSelectionTicketParamsSchema.safeParse({
        ...ticketParams,
        source: "client-device",
        connection: { ...connection, clientKind: "mobile" },
        instance: { ...handle, surface: "panel" },
      }).success,
    ).toBe(true);
  });

  it("rejects claimed identity, paths or sizes", () => {
    for (const extra of [
      { bindingId: "forged" },
      { bindingGeneration: 4 },
      { workspaceKey: "forged" },
      { path: "D:/work/app/a.ts" },
      { ticketId: "A".repeat(43) },
    ]) {
      expect(
        zcodeNativePluginSelectionTicketParamsSchema.safeParse({ ...ticketParams, ...extra })
          .success,
      ).toBe(false);
    }
    expect(
      zcodeNativePluginSelectionTicketParamsSchema.safeParse({
        ...ticketParams,
        connection: { ...connection, workspaceKey: "forged" },
      }).success,
    ).toBe(false);
    expect(
      zcodeNativePluginSelectionTicketParamsSchema.safeParse({
        ...ticketParams,
        connection: { ...connection, clientKind: "tablet" },
      }).success,
    ).toBe(false);
    expect(
      zcodeNativePluginSelectionTicketParamsSchema.safeParse({
        ...ticketParams,
        instance: { ...handle, surface: "settings" },
      }).success,
    ).toBe(false);
    expect(
      zcodeNativePluginSelectionTicketParamsSchema.safeParse({
        ...ticketParams,
        source: "clipboard",
      }).success,
    ).toBe(false);
  });

  it("only answers attested with a binding identity or a stable rejection", () => {
    expect(
      zcodeNativePluginSelectionTicketResultSchema.safeParse({
        status: "attested",
        instance: identity,
      }).success,
    ).toBe(true);
    expect(
      zcodeNativePluginSelectionTicketResultSchema.safeParse({
        status: "rejected",
        reason: "instance-not-attested",
      }).success,
    ).toBe(true);
    // 回执不能带路径、票据、令牌或原因细节。
    for (const extra of [
      { status: "attested", instance: identity, path: "D:/work/app/a.ts" },
      { status: "attested", instance: { ...identity, bindingId: "" } },
      { status: "rejected", reason: "revoked" },
      { status: "rejected", reason: "instance-not-attested", detail: "no binding" },
    ]) {
      expect(zcodeNativePluginSelectionTicketResultSchema.safeParse(extra).success).toBe(false);
    }
  });
});

describe("handover frame", () => {
  it("requires the identity the ticket was bound to", () => {
    expect(zcodeNativePluginSelectionHandoverParamsSchema.safeParse(handoverParams).success).toBe(
      true,
    );
    // 交接帧不接受句柄：没有绑定代次就无法证明是同一次票据的实例。
    expect(
      zcodeNativePluginSelectionHandoverParamsSchema.safeParse({
        ...handoverParams,
        instance: handle,
      }).success,
    ).toBe(false);
    for (const extra of [
      { selection: { source: "workspace", path: "D:/work/app/a.ts" } },
      { ticketId: "A".repeat(43) },
      { path: "D:/work/app/a.ts" },
    ]) {
      expect(
        zcodeNativePluginSelectionHandoverParamsSchema.safeParse({ ...handoverParams, ...extra })
          .success,
      ).toBe(false);
    }
    // Web 是合法客户端类别（由共享设备表在复核时拒绝两个来源），不是形状错误。
    expect(
      zcodeNativePluginSelectionHandoverParamsSchema.safeParse({
        ...handoverParams,
        connection: { ...connection, clientKind: "web" },
      }).success,
    ).toBe(true);
  });

  it("answers only attested or a stable rejection", () => {
    expect(
      zcodeNativePluginSelectionHandoverResultSchema.safeParse({ status: "attested" }).success,
    ).toBe(true);
    expect(
      zcodeNativePluginSelectionHandoverResultSchema.safeParse({
        status: "rejected",
        reason: "host-mismatch",
      }).success,
    ).toBe(true);
    for (const extra of [
      { status: "attested", reference: { referenceId: "ref-1" } },
      { status: "rejected", reason: "source-mismatch", path: "D:/work/app/a.ts" },
    ]) {
      expect(zcodeNativePluginSelectionHandoverResultSchema.safeParse(extra).success).toBe(false);
    }
  });
});

describe("open authorization frame", () => {
  const openParams = { connection, hostId: "host-a", instance: identity };

  it("carries only the connection and the instance the ticket was bound to", () => {
    expect(zcodeNativePluginOpenWorkspaceFileParamsSchema.safeParse(openParams).success).toBe(true);
    // 引用、路径、工作区 key、来源与客户端自报身份都不能出现在这条帧上。
    for (const extra of [
      { referenceId: "A".repeat(43) },
      { path: "D:/work/app/a.ts" },
      { workspaceKey: "D:/work/app" },
      { source: "workspace" },
      { bindingId: "forged" },
      { displayName: "a.ts" },
    ]) {
      expect(
        zcodeNativePluginOpenWorkspaceFileParamsSchema.safeParse({ ...openParams, ...extra })
          .success,
      ).toBe(false);
    }
    // 打开不消费句柄：没有绑定代次就无法证明是同一次票据的实例。
    expect(
      zcodeNativePluginOpenWorkspaceFileParamsSchema.safeParse({
        ...openParams,
        instance: handle,
      }).success,
    ).toBe(false);
    // Web 是合法客户端类别（由复核拒绝），不是形状错误。
    expect(
      zcodeNativePluginOpenWorkspaceFileParamsSchema.safeParse({
        ...openParams,
        connection: { ...connection, clientKind: "web" },
      }).success,
    ).toBe(true);
  });

  it("answers only authorized or a stable rejection", () => {
    expect(
      zcodeNativePluginOpenWorkspaceFileResultSchema.safeParse({ status: "authorized" }).success,
    ).toBe(true);
    expect(
      zcodeNativePluginOpenWorkspaceFileResultSchema.safeParse({
        status: "rejected",
        reason: "instance-not-attested",
      }).success,
    ).toBe(true);
    for (const extra of [
      { status: "authorized", path: "D:/work/app/a.ts" },
      { status: "authorized", referenceId: "A".repeat(43) },
      { status: "rejected", reason: "open-not-authorized" },
      { status: "rejected", reason: "instance-not-attested", detail: "no binding" },
    ]) {
      expect(zcodeNativePluginOpenWorkspaceFileResultSchema.safeParse(extra).success).toBe(false);
    }
  });
});
