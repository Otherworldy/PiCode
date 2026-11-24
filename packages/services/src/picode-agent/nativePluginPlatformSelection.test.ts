import { describe, expect, it } from "vitest";
import type { PluginFileReferenceScope } from "./nativePluginFileReferences.js";
import {
  createPluginPlatformSelectionOwner,
  type CreatePluginPlatformSelectionOwnerOptions,
  type PluginPlatformSelectionInstance,
  type PluginPlatformSelectionLimits,
} from "./nativePluginPlatformSelection.js";

const DESKTOP_SCOPE: PluginFileReferenceScope = {
  hostId: "host-a",
  attachmentId: "attachment-desktop",
  connectionGeneration: 1,
  clientKind: "desktop",
  workspaceKey: "/work/app",
};

const MOBILE_SCOPE: PluginFileReferenceScope = {
  ...DESKTOP_SCOPE,
  attachmentId: "attachment-mobile",
  clientKind: "mobile",
};

const WEB_SCOPE: PluginFileReferenceScope = { ...DESKTOP_SCOPE, clientKind: "web" };

const INSTANCE: PluginPlatformSelectionInstance = {
  pluginId: "plugin-a",
  instanceId: "instance-a",
  surface: "page",
  bindingId: "binding-a",
  bindingGeneration: 1,
};

function fixture(
  options: {
    verify?: CreatePluginPlatformSelectionOwnerOptions["verify"];
    limits?: Partial<PluginPlatformSelectionLimits>;
    ticketIds?: () => string;
  } = {},
) {
  let at = 1_000;
  let sequence = 0;
  const calls: Array<{ scope: PluginFileReferenceScope; instanceId: string; source: string }> = [];
  const owner = createPluginPlatformSelectionOwner({
    verify:
      options.verify ??
      (async (input) => {
        calls.push({
          scope: input.scope,
          instanceId: input.instance.instanceId,
          source: input.source,
        });
        return true;
      }),
    limits: options.limits,
    now: () => at,
    createTicketId: options.ticketIds ?? (() => `${String(++sequence).padStart(43, "T")}`),
  });
  return {
    owner,
    calls,
    advance: (ms: number) => {
      at += ms;
    },
  };
}

describe("签发", () => {
  it("桌面只能签工作区来源，手机只能签客户端来源", async () => {
    const { owner } = fixture();
    const desktop = await owner.issue({
      scope: DESKTOP_SCOPE,
      instance: INSTANCE,
      source: "workspace",
    });
    expect(desktop.status).toBe("issued");
    expect(
      await owner.issue({ scope: DESKTOP_SCOPE, instance: INSTANCE, source: "client-device" }),
    ).toEqual({ status: "rejected", reason: "source-mismatch" });

    const mobile = await owner.issue({
      scope: MOBILE_SCOPE,
      instance: { ...INSTANCE, surface: "panel" },
      source: "client-device",
    });
    expect(mobile.status).toBe("issued");
    expect(
      await owner.issue({ scope: MOBILE_SCOPE, instance: INSTANCE, source: "workspace" }),
    ).toEqual({ status: "rejected", reason: "source-mismatch" });
  });

  it("Web 两个来源都被拒且不建票据", async () => {
    const { owner, calls } = fixture();
    expect(
      await owner.issue({ scope: WEB_SCOPE, instance: INSTANCE, source: "workspace" }),
    ).toEqual({ status: "rejected", reason: "source-mismatch" });
    expect(
      await owner.issue({ scope: WEB_SCOPE, instance: INSTANCE, source: "client-device" }),
    ).toEqual({ status: "rejected", reason: "source-mismatch" });
    expect(owner.size()).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it("签发回执只有票据、来源与过期时间", async () => {
    const { owner } = fixture();
    const issued = await owner.issue({
      scope: DESKTOP_SCOPE,
      instance: INSTANCE,
      source: "workspace",
    });
    if (issued.status !== "issued") throw new Error("expected issued");
    expect(Object.keys(issued.ticket).sort()).toEqual(["expiresAt", "source", "ticketId"]);
    expect(issued.ticket.source).toBe("workspace");
    expect(issued.ticket.expiresAt).toBe(1_000 + 120_000);
    expect(JSON.stringify(issued.ticket)).not.toContain("/work/app");
  });

  it("scope 或实例形状不合格按 invalid-request 拒绝", async () => {
    const { owner } = fixture();
    const cases: Array<{
      scope: PluginFileReferenceScope;
      instance: PluginPlatformSelectionInstance;
    }> = [
      { scope: { ...DESKTOP_SCOPE, hostId: " " }, instance: INSTANCE },
      { scope: { ...DESKTOP_SCOPE, connectionGeneration: 0 }, instance: INSTANCE },
      { scope: { ...DESKTOP_SCOPE, workspaceKey: "" }, instance: INSTANCE },
      { scope: DESKTOP_SCOPE, instance: { ...INSTANCE, instanceId: "" } },
      { scope: DESKTOP_SCOPE, instance: { ...INSTANCE, bindingGeneration: 0 } },
      {
        scope: DESKTOP_SCOPE,
        instance: { ...INSTANCE, surface: "capsule" as PluginPlatformSelectionInstance["surface"] },
      },
    ];
    for (const input of cases) {
      expect(await owner.issue({ ...input, source: "workspace" })).toEqual({
        status: "rejected",
        reason: "invalid-request",
      });
    }
    expect(owner.size()).toBe(0);
  });

  it("verify 返回 false、抛错或缺失都不建票据", async () => {
    const rejecting = fixture({ verify: () => false });
    expect(
      await rejecting.owner.issue({
        scope: DESKTOP_SCOPE,
        instance: INSTANCE,
        source: "workspace",
      }),
    ).toEqual({ status: "rejected", reason: "not-authorized" });
    expect(rejecting.owner.size()).toBe(0);

    const throwing = fixture({
      verify: () => {
        throw new Error("authority offline");
      },
    });
    expect(
      await throwing.owner.issue({ scope: DESKTOP_SCOPE, instance: INSTANCE, source: "workspace" }),
    ).toEqual({ status: "rejected", reason: "not-authorized" });
    expect(throwing.owner.size()).toBe(0);
  });

  it("达到容量上限按 ticket-capacity 拒绝，不淘汰有效票据", async () => {
    const { owner } = fixture({ limits: { maxTickets: 2 } });
    const first = await owner.issue({
      scope: DESKTOP_SCOPE,
      instance: INSTANCE,
      source: "workspace",
    });
    const second = await owner.issue({
      scope: DESKTOP_SCOPE,
      instance: INSTANCE,
      source: "workspace",
    });
    expect(first.status).toBe("issued");
    expect(second.status).toBe("issued");
    expect(
      await owner.issue({ scope: DESKTOP_SCOPE, instance: INSTANCE, source: "workspace" }),
    ).toEqual({ status: "rejected", reason: "ticket-capacity" });
    expect(owner.size()).toBe(2);

    // 有效票据不被淘汰：两张都还能各兑换一次。
    if (first.status !== "issued" || second.status !== "issued") throw new Error("expected");
    expect(
      await owner.consume({ ticketId: first.ticket.ticketId, scope: DESKTOP_SCOPE }),
    ).toMatchObject({ status: "consumed" });
    expect(
      await owner.consume({ ticketId: second.ticket.ticketId, scope: DESKTOP_SCOPE }),
    ).toMatchObject({ status: "consumed" });
  });
});

describe("一次性消费", () => {
  async function issuedOwner() {
    const fixtureState = fixture();
    const issued = await fixtureState.owner.issue({
      scope: DESKTOP_SCOPE,
      instance: INSTANCE,
      source: "workspace",
    });
    if (issued.status !== "issued") throw new Error("expected issued");
    return { ...fixtureState, ticketId: issued.ticket.ticketId };
  }

  it("第一次消费成功并带回绑定实例，第二次按 ticket-used 拒绝", async () => {
    const { owner, ticketId } = await issuedOwner();
    const first = await owner.consume({ ticketId, scope: DESKTOP_SCOPE });
    expect(first).toMatchObject({ status: "consumed" });
    if (first.status !== "consumed") return;
    expect(first.instance).toEqual(INSTANCE);
    expect(owner.size()).toBe(0);

    expect(await owner.consume({ ticketId, scope: DESKTOP_SCOPE })).toEqual({
      status: "rejected",
      reason: "ticket-used",
    });
  });

  it("未知票据按 ticket-unknown 拒绝", async () => {
    const { owner } = await issuedOwner();
    expect(await owner.consume({ ticketId: "U".repeat(43), scope: DESKTOP_SCOPE })).toEqual({
      status: "rejected",
      reason: "ticket-unknown",
    });
  });

  it("别的附件/代次/工作区/客户端类别按 attachment-mismatch 拒绝且不烧掉票据", async () => {
    const { owner, ticketId } = await issuedOwner();
    for (const scope of [
      { ...DESKTOP_SCOPE, attachmentId: "attachment-other" },
      { ...DESKTOP_SCOPE, connectionGeneration: 2 },
      { ...DESKTOP_SCOPE, workspaceKey: "/work/other" },
      { ...DESKTOP_SCOPE, hostId: "host-b" },
      { ...DESKTOP_SCOPE, clientKind: "mobile" as const },
    ]) {
      expect(await owner.consume({ ticketId, scope })).toEqual({
        status: "rejected",
        reason: "attachment-mismatch",
      });
    }
    expect(await owner.consume({ ticketId, scope: DESKTOP_SCOPE })).toMatchObject({
      status: "consumed",
    });
  });

  it("过期按 ticket-expired 拒绝并删除票据", async () => {
    const { owner, ticketId, advance } = await issuedOwner();
    advance(120_000);
    expect(await owner.consume({ ticketId, scope: DESKTOP_SCOPE })).toEqual({
      status: "rejected",
      reason: "ticket-expired",
    });
    expect(owner.size()).toBe(0);
  });

  it("实例复核失败按 instance-not-authorized 拒绝并烧掉票据", async () => {
    let allow = true;
    const { owner } = fixture({ verify: () => allow });
    const issued = await owner.issue({
      scope: DESKTOP_SCOPE,
      instance: INSTANCE,
      source: "workspace",
    });
    if (issued.status !== "issued") throw new Error("expected issued");
    allow = false;
    expect(await owner.consume({ ticketId: issued.ticket.ticketId, scope: DESKTOP_SCOPE })).toEqual(
      {
        status: "rejected",
        reason: "instance-not-authorized",
      },
    );
    allow = true;
    expect(await owner.consume({ ticketId: issued.ticket.ticketId, scope: DESKTOP_SCOPE })).toEqual(
      {
        status: "rejected",
        reason: "ticket-used",
      },
    );
  });

  it("票据形状不合格按 invalid-request 拒绝且不消耗任何票据", async () => {
    const { owner, ticketId } = await issuedOwner();
    for (const candidate of ["", "short", `${"A".repeat(42)}/`, 42]) {
      expect(await owner.consume({ ticketId: candidate as string, scope: DESKTOP_SCOPE })).toEqual({
        status: "rejected",
        reason: "invalid-request",
      });
    }
    expect(await owner.consume({ ticketId, scope: DESKTOP_SCOPE })).toMatchObject({
      status: "consumed",
    });
  });

  it("消费时的授权复核使用签发时的 scope、实例与来源", async () => {
    const { owner, calls } = fixture();
    const issued = await owner.issue({
      scope: MOBILE_SCOPE,
      instance: { ...INSTANCE, surface: "panel" },
      source: "client-device",
    });
    if (issued.status !== "issued") throw new Error("expected issued");
    await owner.consume({ ticketId: issued.ticket.ticketId, scope: MOBILE_SCOPE });
    expect(calls).toHaveLength(2);
    expect(calls.at(-1)).toEqual({
      scope: MOBILE_SCOPE,
      instanceId: INSTANCE.instanceId,
      source: "client-device",
    });
  });
});

describe("回收与释放", () => {
  it("retireAttachment 只回收该附件且不高于给定代次", async () => {
    const { owner } = fixture();
    const generation1 = await owner.issue({
      scope: DESKTOP_SCOPE,
      instance: INSTANCE,
      source: "workspace",
    });
    const generation2 = await owner.issue({
      scope: { ...DESKTOP_SCOPE, connectionGeneration: 2 },
      instance: INSTANCE,
      source: "workspace",
    });
    const otherAttachment = await owner.issue({
      scope: MOBILE_SCOPE,
      instance: INSTANCE,
      source: "client-device",
    });
    if (
      generation1.status !== "issued" ||
      generation2.status !== "issued" ||
      otherAttachment.status !== "issued"
    ) {
      throw new Error("expected issued");
    }
    expect(
      owner.retireAttachment({ attachmentId: DESKTOP_SCOPE.attachmentId, connectionGeneration: 1 }),
    ).toBe(1);
    expect(
      await owner.consume({ ticketId: generation1.ticket.ticketId, scope: DESKTOP_SCOPE }),
    ).toEqual({ status: "rejected", reason: "ticket-unknown" });
    expect(
      await owner.consume({
        ticketId: generation2.ticket.ticketId,
        scope: { ...DESKTOP_SCOPE, connectionGeneration: 2 },
      }),
    ).toMatchObject({ status: "consumed" });
    expect(
      await owner.consume({ ticketId: otherAttachment.ticket.ticketId, scope: MOBILE_SCOPE }),
    ).toMatchObject({ status: "consumed" });
  });

  it("retireInstance 只回收该实例", async () => {
    const { owner } = fixture();
    const first = await owner.issue({
      scope: DESKTOP_SCOPE,
      instance: INSTANCE,
      source: "workspace",
    });
    const second = await owner.issue({
      scope: DESKTOP_SCOPE,
      instance: { ...INSTANCE, instanceId: "instance-b" },
      source: "workspace",
    });
    if (first.status !== "issued" || second.status !== "issued") throw new Error("expected issued");
    expect(owner.retireInstance({ instanceId: INSTANCE.instanceId })).toBe(1);
    expect(await owner.consume({ ticketId: first.ticket.ticketId, scope: DESKTOP_SCOPE })).toEqual({
      status: "rejected",
      reason: "ticket-unknown",
    });
    expect(
      await owner.consume({ ticketId: second.ticket.ticketId, scope: DESKTOP_SCOPE }),
    ).toMatchObject({ status: "consumed" });
  });

  it("sweepExpired 顺手清理过期票据", async () => {
    const { owner, advance } = fixture();
    await owner.issue({ scope: DESKTOP_SCOPE, instance: INSTANCE, source: "workspace" });
    advance(120_000);
    expect(owner.sweepExpired()).toBe(1);
    expect(owner.size()).toBe(0);
  });

  it("dispose 后不再签发且已有票据不可消费", async () => {
    const { owner } = fixture();
    const issued = await owner.issue({
      scope: DESKTOP_SCOPE,
      instance: INSTANCE,
      source: "workspace",
    });
    if (issued.status !== "issued") throw new Error("expected issued");
    owner.dispose();
    expect(
      await owner.issue({ scope: DESKTOP_SCOPE, instance: INSTANCE, source: "workspace" }),
    ).toEqual({ status: "rejected", reason: "disposed" });
    expect(await owner.consume({ ticketId: issued.ticket.ticketId, scope: DESKTOP_SCOPE })).toEqual(
      {
        status: "rejected",
        reason: "disposed",
      },
    );
    owner.dispose();
  });
});
