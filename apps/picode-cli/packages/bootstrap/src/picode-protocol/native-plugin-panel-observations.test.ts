/**
 * 面板快照失效观察（`observe` / `await`）的 CLI 侧注册表验收。
 *
 * 这里只测注册表本身：视图复核与生命周期注册都是注入的确定性夹具，停等窗口用注入的调度器
 * 放行，因此不依赖真实时长，也不靠 sleep 推进生命周期。
 *
 * 运行（仓库根目录）：
 * `pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-panel-observations.test.ts`
 */
import assert from "node:assert/strict";
import test from "node:test";
import { zcodeNativePluginPanelWatermarkSchema, type ZCodeNativePluginPanelSlot } from "@picode/shared";
import type { NativePluginRuntimeCloseEvent } from "./native-plugin-runtime-authority.js";
import {
  NativePluginPanelObservations,
  type NativePluginPanelObservationView,
} from "./native-plugin-panel-observations.js";

const ATTACHMENT_ID = "host-port-1#/work/panel";

function view(overrides: Partial<NativePluginPanelObservationView> = {}): NativePluginPanelObservationView {
  return {
    attachmentId: ATTACHMENT_ID,
    connectionGeneration: 1,
    contributionId: "summary",
    grantEpoch: 1,
    leaseId: "lease:session:1",
    pluginId: "panel-demo@fixture-market",
    sessionId: "session-panel",
    slot: "session.panel" as ZCodeNativePluginPanelSlot,
    viewId: "view-1",
    workspaceKey: "/work/panel",
    ...overrides,
  };
}

/** 确定性停等调度：只记录窗口，不放行；由用例自己决定到期还是被事件结算。 */
function createHarness(
  input: {
    current?: (candidate: NativePluginPanelObservationView) => boolean;
    holdMs?: number;
    maxPerAttachment?: number;
    mintWatermark?: () => string;
  } = {},
) {
  const deadlines: Array<{ run: () => void; cancelled: boolean }> = [];
  const listeners: Array<(event: NativePluginRuntimeCloseEvent) => void> = [];
  const observations = new NativePluginPanelObservations({
    holdMs: input.holdMs ?? 1_000,
    maxPerAttachment: input.maxPerAttachment ?? 32,
    ...(input.mintWatermark ? { mintWatermark: input.mintWatermark } : {}),
    isCurrent: (candidate) => (input.current ? input.current(candidate) : true),
    onLifecycle: (listener) => {
      listeners.push(listener);
      return () => {
        const index = listeners.indexOf(listener);
        if (index >= 0) listeners.splice(index, 1);
      };
    },
    scheduleDeadline: (run) => {
      const deadline = { cancelled: false, run };
      deadlines.push(deadline);
      return () => {
        deadline.cancelled = true;
      };
    },
  });
  return {
    observations,
    deadlines,
    listeners,
    /** 放行最近一个仍然有效的停等窗口。 */
    expire(): void {
      const deadline = [...deadlines].reverse().find((entry) => !entry.cancelled);
      assert.ok(deadline, "expected a parked deadline");
      deadline.cancelled = true;
      deadline.run();
    },
    emit(event: NativePluginRuntimeCloseEvent): void {
      for (const listener of [...listeners]) listener(event);
    },
  };
}

test("signs one opaque watermark per view and reuses the baseline", () => {
  const harness = createHarness();
  const first = harness.observations.observe(view());
  assert.equal(first.status, "observed");
  assert.ok(first.status === "observed");
  // 不透明形状：协议层只做形状校验，内容不可解析。
  assert.equal(zcodeNativePluginPanelWatermarkSchema.safeParse(first.watermark).success, true);

  // 同一视图重复 observe 复用同一水位（不泄漏、不需要客户端额外清理）。
  assert.deepEqual(harness.observations.observe(view()), first);
  // 另一份视图是另一份观察。
  const other = harness.observations.observe(view({ contributionId: "notes" }));
  assert.ok(other.status === "observed");
  assert.notEqual(other.watermark, first.watermark);
  assert.equal(harness.listeners.length, 1);
});

test("retires the baseline when the install generation or connection changes", async () => {
  const harness = createHarness();
  const first = harness.observations.observe(view());
  assert.ok(first.status === "observed");

  const replaced = harness.observations.observe(view({ viewId: "view-2" }));
  assert.ok(replaced.status === "observed");
  assert.notEqual(replaced.watermark, first.watermark);
  // 旧水位随基线换代退休：不能拿它继续停等。
  assert.deepEqual(await harness.observations.await(first.watermark, view()), {
    status: "closed",
  });
});

test("allows exactly one parked wait per watermark", async () => {
  const harness = createHarness();
  const observed = harness.observations.observe(view());
  assert.ok(observed.status === "observed");
  const pending = harness.observations.await(observed.watermark, view());
  // 第二个并发停等不排队，交给调用方回稳定拒绝码。
  assert.deepEqual(await harness.observations.await(observed.watermark, view()), {
    status: "busy",
  });
  harness.expire();
  assert.deepEqual(await pending, { status: "idle", watermark: observed.watermark });
});

test("answers idle at the window deadline and keeps the watermark usable", async () => {
  const harness = createHarness({ holdMs: 25 });
  const observed = harness.observations.observe(view());
  assert.ok(observed.status === "observed");
  const first = harness.observations.await(observed.watermark, view());
  harness.expire();
  assert.deepEqual(await first, { status: "idle", watermark: observed.watermark });

  // `idle` 不是失效：同一水位可以继续停等。
  const second = harness.observations.await(observed.watermark, view());
  harness.expire();
  assert.deepEqual(await second, { status: "idle", watermark: observed.watermark });
});

test("settles a parked wait from lifecycle events without advancing the window", async () => {
  for (const event of [
    { kind: "attachment", attachmentId: ATTACHMENT_ID },
    { kind: "session", sessionId: "session-panel", workspaceKey: "/work/panel" },
    { kind: "grantsRevoked", pluginId: "panel-demo@fixture-market" },
    { kind: "dispose" },
  ] satisfies NativePluginRuntimeCloseEvent[]) {
    const harness = createHarness();
    const observed = harness.observations.observe(view());
    assert.ok(observed.status === "observed");
    const pending = harness.observations.await(observed.watermark, view());
    harness.emit(event);
    assert.deepEqual(await pending, { status: "invalidated" });
    // 结算过的水位退休：同一水位不得重放。
    assert.deepEqual(await harness.observations.await(observed.watermark, view()), {
      status: "closed",
    });
  }
});

test("ignores lifecycle events from other scopes", async () => {
  const harness = createHarness();
  const observed = harness.observations.observe(view());
  assert.ok(observed.status === "observed");
  const pending = harness.observations.await(observed.watermark, view());
  harness.emit({ kind: "attachment", attachmentId: "host-port-2#/work/other" });
  harness.emit({ kind: "session", sessionId: "session-other", workspaceKey: "/work/panel" });
  harness.emit({ kind: "grantsRevoked", pluginId: "other@fixture-market" });
  harness.emit({ kind: "generation", workspaceKey: "/work/panel", pluginIds: ["other"] } as never);
  harness.expire();
  assert.deepEqual(await pending, { status: "idle", watermark: observed.watermark });
});

test("rejects foreign and stale watermarks as closed", async () => {
  const harness = createHarness();
  const observed = harness.observations.observe(view());
  assert.ok(observed.status === "observed");
  // 别的附件（新物理连接）、别的视图与自造编号都拿不到别人的观察。
  for (const [watermark, candidate] of [
    [observed.watermark, view({ attachmentId: "host-port-2#/work/panel" })],
    [observed.watermark, view({ contributionId: "notes" })],
    [observed.watermark, view({ sessionId: "session-other" })],
    ["npw-forged", view()],
  ] as const) {
    assert.deepEqual(await harness.observations.await(watermark, candidate), { status: "closed" });
  }
});

test("stops signing and parking once the port is disposed", async () => {
  const harness = createHarness();
  harness.observations.dispose();
  assert.deepEqual(harness.observations.observe(view()), { status: "closed" });
  assert.deepEqual(await harness.observations.await("npw-1", view()), { status: "closed" });
});

test("rechecks the install generation at the window boundary", async () => {
  let current = true;
  const harness = createHarness({ current: () => current });
  const observed = harness.observations.observe(view());
  assert.ok(observed.status === "observed");
  const pending = harness.observations.await(observed.watermark, view());
  // 记录换代但 owner 未重新装配：窗口到期的复核把它结算为失效，而不是 idle。
  current = false;
  harness.expire();
  assert.deepEqual(await pending, { status: "invalidated" });
  assert.deepEqual(await harness.observations.await(observed.watermark, view()), {
    status: "closed",
  });
});

test("rejects a new observation when the attachment hits its cap", () => {
  const harness = createHarness({ maxPerAttachment: 2 });
  assert.equal(harness.observations.observe(view({ contributionId: "one" })).status, "observed");
  assert.equal(harness.observations.observe(view({ contributionId: "two" })).status, "observed");
  // 容量不静默淘汰别人：这一次直接拒绝。
  assert.deepEqual(harness.observations.observe(view({ contributionId: "three" })), {
    status: "busy",
  });
  // 别的附件有自己的预算。
  assert.equal(
    harness.observations.observe(
      view({ attachmentId: "host-port-2#/work/panel", contributionId: "three" }),
    ).status,
    "observed",
  );
});

test("releases the caller's own watermark and nothing else", async () => {
  const harness = createHarness({ maxPerAttachment: 1 });
  const mine = harness.observations.observe(view());
  assert.ok(mine.status === "observed");
  // 别的附件用这个水位归还：不生效，也不连带结算原观察。
  assert.equal(harness.observations.release(mine.watermark, "host-port-2#/work/panel"), false);
  const pending = harness.observations.await(mine.watermark, view());
  harness.expire();
  assert.deepEqual(await pending, { status: "idle", watermark: mine.watermark });
  // 自己的附件归还：水位退休，名额立即释放，重复归还是幂等的。
  assert.equal(harness.observations.release(mine.watermark, ATTACHMENT_ID), true);
  assert.equal(harness.observations.release(mine.watermark, ATTACHMENT_ID), false);
  assert.deepEqual(await harness.observations.await(mine.watermark, view()), { status: "closed" });
  // 静态面板反复开合不同视图不会把同一附件的上限占满。
  for (const contributionId of ["one", "two", "three"]) {
    const next = harness.observations.observe(view({ contributionId }));
    assert.ok(next.status === "observed", JSON.stringify(next));
    assert.equal(harness.observations.release(next.watermark, ATTACHMENT_ID), true);
  }
});

test("settles a parked wait as closed when the caller releases its own observation", async () => {
  const harness = createHarness();
  const observed = harness.observations.observe(view());
  assert.ok(observed.status === "observed");
  const pending = harness.observations.await(observed.watermark, view());
  assert.equal(harness.observations.release(observed.watermark, ATTACHMENT_ID), true);
  assert.deepEqual(await pending, { status: "closed" });
  // 最后一个观察被归还后不再占一份生命周期注册。
  assert.equal(harness.listeners.length, 0);
});

test("releases the lifecycle registration once the last observation is settled", async () => {
  const harness = createHarness();
  const observed = harness.observations.observe(view());
  assert.ok(observed.status === "observed");
  assert.equal(harness.listeners.length, 1);
  const pending = harness.observations.await(observed.watermark, view());
  harness.observations.dispose();
  assert.deepEqual(await pending, { status: "closed" });
  assert.equal(harness.listeners.length, 0);
  // 关闭后不再签发新水位。
  assert.deepEqual(harness.observations.observe(view()), { status: "closed" });
});

test("cancels the parked window when an event settles it first", async () => {
  const harness = createHarness();
  const observed = harness.observations.observe(view());
  assert.ok(observed.status === "observed");
  const pending = harness.observations.await(observed.watermark, view());
  harness.emit({ kind: "attachment", attachmentId: ATTACHMENT_ID });
  assert.deepEqual(await pending, { status: "invalidated" });
  assert.equal(harness.deadlines.every((deadline) => deadline.cancelled), true);
});
