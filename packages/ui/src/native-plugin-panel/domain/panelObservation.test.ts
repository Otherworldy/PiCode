import type {
  ZCodeNativePluginPanelOperation,
  ZCodeNativePluginPanelResult,
  ZCodeNativePluginPanelTarget,
} from "@picode/shared";
import { describe, expect, it } from "vitest";
import {
  startNativePluginPanelSnapshotLoop,
  type NativePluginPanelSnapshotPort,
} from "./panelObservation.js";

/**
 * 面板失效观察的客户端消费（见 docs/specs/picode-native-plugin-host-api.md
 * 「面板快照失效观察」）：先 `observe` 后 `open`、循环 `await`、失效后先独立关闭旧句柄
 * 再重新授权读取、卸载只归还自己那次观察，以及旧 Host 不支持观察时的单次读取回退。
 *
 * 端口是注入的确定性夹具：每个操作按脚本回答，断言只看操作真正发出的顺序，不依赖时长。
 */

type PanelOperationKind = ZCodeNativePluginPanelOperation["kind"];

const selection = { contributionId: "summary", pluginId: "sample@fixture" };

interface PendingOperation {
  kind: PanelOperationKind;
  reply: PromiseWithResolvers<ZCodeNativePluginPanelResult>;
}

function createHarness(
  selectionOverride?: Parameters<typeof startNativePluginPanelSnapshotLoop>[0]["selection"],
) {
  const operations: PanelOperationKind[] = [];
  /** 每次请求的操作原文：用来断言选择器（含消息身份）只出现在该出现的操作上。 */
  const requested: ZCodeNativePluginPanelOperation[] = [];
  const pending: PendingOperation[] = [];
  const waiting: Array<{ kind: PanelOperationKind; resolve(): void }> = [];
  const events = {
    invalidated: 0,
    loading: 0,
    snapshots: [] as ZCodeNativePluginPanelResult[],
    unavailable: 0,
  };
  const port: NativePluginPanelSnapshotPort = {
    zcodeAgentService: {
      requestNativePluginSessionPanel: (target: ZCodeNativePluginPanelTarget) => {
        const kind = target.operation.kind;
        operations.push(kind);
        requested.push(target.operation);
        const reply = Promise.withResolvers<ZCodeNativePluginPanelResult>();
        pending.push({ kind, reply });
        for (const entry of [...waiting]) {
          if (entry.kind !== kind) continue;
          waiting.splice(waiting.indexOf(entry), 1);
          entry.resolve();
        }
        return reply.promise;
      },
    },
  };

  function take(kind: PanelOperationKind): PendingOperation {
    const index = pending.findIndex((entry) => entry.kind === kind);
    const entry = index < 0 ? undefined : pending[index];
    if (!entry) throw new Error(`no pending ${kind} operation`);
    pending.splice(index, 1);
    return entry;
  }

  const loop = startNativePluginPanelSnapshotLoop({
    buildTarget: (operation) => ({
      sessionId: "session-1",
      operation,
      workspacePath: "/work/panel",
    }),
    isActive: () => true,
    onInvalidated: () => {
      events.invalidated += 1;
    },
    onLoading: () => {
      events.loading += 1;
    },
    onSnapshot: (result) => {
      events.snapshots.push(result);
    },
    onUnavailable: () => {
      events.unavailable += 1;
    },
    port,
    selection: selectionOverride ?? selection,
  });

  return {
    answer(kind: PanelOperationKind, result: ZCodeNativePluginPanelResult): void {
      take(kind).reply.resolve(result);
    },
    reject(kind: PanelOperationKind, error: unknown): void {
      take(kind).reply.reject(error);
    },
    dispose: () => loop.dispose(),
    events,
    operations,
    requested,
    waitForOperation: (kind: PanelOperationKind) =>
      new Promise<void>((resolve) => {
        if (pending.some((entry) => entry.kind === kind)) {
          resolve();
          return;
        }
        waiting.push({ kind, resolve });
      }),
  };
}

const opened: ZCodeNativePluginPanelResult = {
  panel: {
    actionIds: [],
    contributionId: "summary",
    pluginId: "sample@fixture",
    title: "Summary",
    viewJson: JSON.stringify({ text: "ready", type: "text" }),
  },
  status: "opened",
};

/** 让已排队的微任务跑完，避免断言在循环推进之前运行。 */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

/** 走到「已持有基线 + 已打开快照 + 已挂起一次停等」的稳定态。 */
async function park(harness: ReturnType<typeof createHarness>, watermark = "npw-1"): Promise<void> {
  await harness.waitForOperation("observe");
  harness.answer("observe", { status: "observed", watermark });
  await harness.waitForOperation("open");
  harness.answer("open", opened);
  await harness.waitForOperation("await");
}

describe("原生插件面板快照的失效观察循环", () => {
  it("establishes the baseline before reading the snapshot", async () => {
    const harness = createHarness();
    await harness.waitForOperation("observe");
    // 观察还没回执时不能先读快照：否则两次调用之间的变化会缺一格。
    expect(harness.operations).toEqual(["observe"]);
    harness.answer("observe", { status: "observed", watermark: "npw-1" });
    await harness.waitForOperation("open");
    expect(harness.operations).toEqual(["observe", "open"]);
    harness.answer("open", opened);
    await flush();
    expect(harness.events.snapshots).toEqual([opened]);
    harness.dispose();
  });

  it("keeps waiting on the same watermark after an idle window", async () => {
    const harness = createHarness();
    await park(harness);
    // `idle` 不是失效：同一水位继续停等，不重新开面板。
    harness.answer("await", { status: "idle", watermark: "npw-1" });
    await harness.waitForOperation("await");
    expect(harness.operations).toEqual(["observe", "open", "await", "await"]);
    expect(harness.events.loading).toBe(1);
    expect(harness.events.invalidated).toBe(0);
    harness.dispose();
  });

  it.each(["invalidated", "closed"] as const)(
    "re-reads a fresh authorized snapshot after %s and never reuses the watermark",
    async (status) => {
      const harness = createHarness();
      await park(harness);
      harness.answer(
        "await",
        status === "closed" ? { status: "closed" } : { status: "invalidated" },
      );
      // 先通知调用方独立关闭旧句柄，再重新建立基线：不重放旧水位、不复用旧视图。
      await harness.waitForOperation("observe");
      expect(harness.events.invalidated).toBe(1);
      expect(harness.operations).toEqual(["observe", "open", "await", "observe"]);
      harness.answer("observe", { status: "observed", watermark: "npw-2" });
      await harness.waitForOperation("open");
      harness.answer("open", opened);
      await harness.waitForOperation("await");
      expect(harness.events.snapshots).toHaveLength(2);
      expect(harness.operations).toEqual(["observe", "open", "await", "observe", "open", "await"]);
      harness.dispose();
    },
  );

  it("stops at unavailable when the baseline cannot be re-established", async () => {
    const harness = createHarness();
    await park(harness);
    harness.answer("await", { status: "invalidated" });
    await harness.waitForOperation("observe");
    // 撤权后不再签发水位：停在不可用，不循环重试。
    harness.answer("observe", { status: "closed" });
    await flush();
    expect(harness.events.unavailable).toBe(1);
    expect(harness.operations).toEqual(["observe", "open", "await", "observe"]);
    harness.dispose();
  });

  it("releases only its own watermark on unmount, even when the baseline is still in flight", async () => {
    const harness = createHarness();
    await harness.waitForOperation("observe");
    harness.dispose();
    expect(harness.operations).toEqual(["observe"]);
    // 卸载后迟到的基线属于旧生命周期：立即归还，且不写进当前视图。
    harness.answer("observe", { status: "observed", watermark: "npw-stale" });
    await flush();
    expect(harness.operations).toEqual(["observe", "release"]);
    expect(harness.events.snapshots).toEqual([]);
  });

  it("releases the current watermark on dispose and ignores the late await outcome", async () => {
    const harness = createHarness();
    await park(harness);
    harness.dispose();
    await flush();
    expect(harness.operations).toEqual(["observe", "open", "await", "release"]);
    // 停等迟到结算不改变已卸载视图。
    expect(harness.events.invalidated).toBe(0);
    expect(harness.events.snapshots).toHaveLength(1);
  });

  it("closes a runner handle that arrives after dispose instead of leaking the instance", async () => {
    const harness = createHarness();
    await harness.waitForOperation("observe");
    harness.answer("observe", { status: "observed", watermark: "npw-1" });
    await harness.waitForOperation("open");
    // 卸载／收起发生在打开回执之前：先归还自己的水位，再等回执收口。
    harness.dispose();
    expect(harness.operations).toEqual(["observe", "open", "release"]);
    harness.answer("open", {
      panel: {
        ...opened.panel,
        runner: { enabledActionIds: ["reset"], instanceId: "instance-late" },
      },
      status: "opened",
    });
    await flush();
    // 迟到的句柄属于已经结束的生命周期：立即关闭，不写进视图，也不留下无人引用的实例。
    expect(harness.events.snapshots).toEqual([]);
    expect(harness.operations).toEqual(["observe", "open", "release", "close"]);
    expect(harness.requested.at(-1)).toMatchObject({ instanceId: "instance-late", kind: "close" });
  });

  it("sends no close for a late static snapshot that has no runner handle", async () => {
    const harness = createHarness();
    await harness.waitForOperation("observe");
    harness.answer("observe", { status: "observed", watermark: "npw-1" });
    await harness.waitForOperation("open");
    harness.dispose();
    harness.answer("open", opened);
    await flush();
    // 静态快照没有句柄：只归还水位，不额外发一帧关闭。
    expect(harness.operations).toEqual(["observe", "open", "release"]);
    expect(harness.events.snapshots).toEqual([]);
  });

  it("falls back to a single snapshot read when the host does not support observation", async () => {
    const harness = createHarness();
    await harness.waitForOperation("observe");
    // 旧 CLI 把 `observe` 当无效帧拒绝（或回答与观察无关的终态）：面板照旧按一次 `open` 读取。
    harness.reject("observe", new Error("plugin panel request is invalid"));
    await harness.waitForOperation("open");
    harness.answer("open", opened);
    await flush();
    expect(harness.operations).toEqual(["observe", "open"]);
    expect(harness.events.snapshots).toEqual([opened]);
    expect(harness.events.unavailable).toBe(0);
    harness.dispose();
    await flush();
    // 没有基线就没有可归还的水位。
    expect(harness.operations).toEqual(["observe", "open"]);
  });

  it("retires the snapshot when a previously established wait cannot continue", async () => {
    const harness = createHarness();
    await park(harness);
    harness.reject("await", new Error("plugin panel is unavailable for this attachment"));
    await flush();
    expect(harness.events.invalidated).toBe(1);
    expect(harness.events.unavailable).toBe(1);
    expect(harness.events.snapshots).toHaveLength(1);
    expect(harness.operations).toEqual(["observe", "open", "await", "release"]);
    harness.dispose();
  });

  it("carries the frozen message id on observe and open only", async () => {
    const harness = createHarness({ ...selection, messageId: "entry-frozen" });
    await park(harness);
    // 消息身份是选择器的一部分：观察与打开都带同一份值，Host 才能真正证明目标。
    const [observeOperation, openOperation, awaitOperation] = harness.requested;
    expect(observeOperation).toMatchObject({ kind: "observe", messageId: "entry-frozen" });
    expect(openOperation).toMatchObject({ kind: "open", messageId: "entry-frozen" });
    // 水位已经绑定到那次选择器：停等与归还都不重新发消息身份。
    expect(awaitOperation?.kind).toBe("await");
    expect(awaitOperation && "messageId" in awaitOperation).toBe(false);
    harness.dispose();
    await flush();
    const released = harness.requested.at(-1);
    expect(released?.kind).toBe("release");
    expect(released && "messageId" in released).toBe(false);
  });

  it("carries the frozen tool call id with the message id on observe and open only", async () => {
    const harness = createHarness({
      ...selection,
      messageId: "entry-frozen",
      toolCallId: "tool-frozen",
    });
    await park(harness);
    const [observeOperation, openOperation, awaitOperation] = harness.requested;
    expect(observeOperation).toMatchObject({
      kind: "observe",
      messageId: "entry-frozen",
      toolCallId: "tool-frozen",
    });
    expect(openOperation).toMatchObject({
      kind: "open",
      messageId: "entry-frozen",
      toolCallId: "tool-frozen",
    });
    // 水位已经绑定到那次选择器：停等与归还都不重新发工具调用身份。
    expect(awaitOperation?.kind).toBe("await");
    expect(awaitOperation && "toolCallId" in awaitOperation).toBe(false);
    harness.dispose();
    await flush();
    const released = harness.requested.at(-1);
    expect(released?.kind).toBe("release");
    expect(released && "toolCallId" in released).toBe(false);
  });

  it("reports unavailable when the snapshot read itself fails and does not retry", async () => {
    const harness = createHarness();
    await harness.waitForOperation("observe");
    harness.answer("observe", { status: "observed", watermark: "npw-1" });
    await harness.waitForOperation("open");
    harness.reject("open", new Error("plugin panel is unavailable for this attachment"));
    await flush();
    expect(harness.events.unavailable).toBe(1);
    expect(harness.events.snapshots).toEqual([]);
    // 读取失败不重试，也不继续停等。
    expect(harness.operations).toEqual(["observe", "open"]);
    harness.dispose();
    await flush();
    expect(harness.operations).toEqual(["observe", "open", "release"]);
  });
});
