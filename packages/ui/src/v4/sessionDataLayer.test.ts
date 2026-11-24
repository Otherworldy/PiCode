import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { conversationSnapshotSchema } from "@picode/shared/picode-protocol-v4";
import { conversationTopic, type ConversationTransport } from "@/v4/transport.js";
import { SessionDataLayer } from "@/v4/sessionDataLayer.js";

// 日志在测试里只制造噪音：这一层每个 acquire/release 都会打一条 lifecycle。
(
  globalThis as typeof globalThis & { __ZCODE_RENDERER_DISABLE_LOGGING__?: boolean }
).__ZCODE_RENDERER_DISABLE_LOGGING__ = true;

function createLayer(keepWarmMs = 60_000) {
  let onFrame: Parameters<ConversationTransport["onFrame"]>[0] = () => {};
  let onRestart: Parameters<ConversationTransport["onRuntimeRestart"]>[0] = () => {};
  const subscribe = vi.fn<ConversationTransport["subscribe"]>(() => new Promise(() => {}));
  const unsubscribe = vi.fn<ConversationTransport["unsubscribe"]>(async () => {});
  const resync = vi.fn<ConversationTransport["resync"]>();
  const transport = {
    onFrame: (listener: typeof onFrame) => {
      onFrame = listener;
      return () => {};
    },
    onAssemblyFault: () => () => {},
    onRuntimeRestart: (listener: typeof onRestart) => {
      onRestart = listener;
      return () => {};
    },
    activate: () => {},
    subscribe,
    resync,
    unsubscribe,
  } as unknown as ConversationTransport;
  const layer = new SessionDataLayer({ transport, keepWarmMs });

  async function openRunning(sessionId: string, releaseBeforeSnapshot = false) {
    const topic = conversationTopic(sessionId);
    const subscriptionId = `sub-${sessionId}`;
    subscribe.mockResolvedValueOnce({ ack: { subscriptionId, mode: "snapshot", logEpoch: "e1" } });
    const lease = layer.acquire(sessionId);
    if (releaseBeforeSnapshot) lease.release();
    await Promise.resolve();
    const snapshot = conversationSnapshotSchema.parse({
      protocolVersion: 1,
      sessionId,
      logEpoch: "e1",
      seq: 1,
      revision: 1,
      control: {
        phase: "running",
        sessionEnded: false,
        canStop: true,
        stopState: "stoppable",
        stopTargetKind: "assistant",
        activeWorks: [],
        lastError: null,
        apiRetry: null,
      },
      availability: {
        fork: { allowed: true },
        compact: { allowed: true },
        switchModelConfig: { allowed: true },
        setFollowupMode: { allowed: true },
        queueEdit: { allowed: true },
        sendQueuedNow: { allowed: true },
        pauseGoal: { allowed: true },
        resumeGoal: { allowed: true },
      },
      inputRouting: { mode: "enqueue" },
      config: { provider: "test", model: "test", thought: "off", followupMode: "queue" },
      usage: {
        contextWindow: null,
        cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      },
      queue: { items: [], autoDrain: true },
      pendingInteractions: [],
      pendingCommands: [],
      backgroundWorks: [],
      goal: null,
      plan: null,
      rows: {
        firstRowId: 1,
        totalCount: 1,
        window: [
          {
            rowId: 1,
            turnId: "t1",
            createdAt: 1,
            createdAtSeq: 1,
            kind: "assistantText",
            state: "streaming",
            text: "first",
          },
        ],
      },
    });
    const frame = { topic, subscriptionId, sentAt: 1 };
    onFrame(
      { ...frame, fromSeq: 0, toSeq: 1, payload: { kind: "snapshot", snapshot } },
      {
        deliveryKind: "initial",
      },
    );
    return { lease, snapshot, frame };
  }

  return {
    layer,
    subscribe,
    unsubscribe,
    openRunning,
    resync,
    restart: (reason: Parameters<typeof onRestart>[0]) => onRestart(reason),
    emit: (...args: Parameters<typeof onFrame>) => onFrame(...args),
  };
}

describe("SessionDataLayer 常驻投影", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("引用归零后仍复用同一份投影，切回来不重新订阅", () => {
    const { layer, subscribe } = createLayer();
    const first = layer.acquire("s1");
    const firstStore = first.store;
    first.release();

    const again = layer.acquire("s1");

    expect(again.openKind).toBe("keep_warm");
    expect(again.store).toBe(firstStore);
    expect(subscribe).toHaveBeenCalledTimes(1);
    again.release();
  });

  it("空闲上限到期才退订，重新打开回到冷订阅", async () => {
    const { layer } = createLayer(5_000);
    const lease = layer.acquire("s1");
    const closeSpy = vi.spyOn(lease.store, "close");
    lease.release();
    expect(closeSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(5_000);

    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(layer.size).toBe(0);
    expect(layer.acquire("s1").openKind).toBe("cold");
  });

  it("空闲投影超过 high water 才按最久未用收到目标容量", () => {
    const { layer } = createLayer();
    const leases = Array.from({ length: 32 }, (_, index) => layer.acquire(`s${index}`));
    for (const lease of leases) lease.release();
    // 刚刚等于 high water 时不回收，全部留着。
    expect(layer.size).toBe(32);

    const overflow = layer.acquire("s-extra");
    overflow.release();
    // 越过 high water 后一次收到目标容量，留下最近使用的那些。
    expect(layer.size).toBe(16);
    expect(layer.acquire("s0").openKind).toBe("cold");
    expect(layer.acquire("s31").openKind).toBe("keep_warm");
    expect(layer.acquire("s-extra").openKind).toBe("keep_warm");
  });

  it("重新引用的空闲投影回到队列尾部，再次溢出时不会被当成最久未用淘汰", () => {
    const { layer } = createLayer();
    const leases = Array.from({ length: 32 }, (_, index) => layer.acquire(`s${index}`));
    for (const lease of leases) lease.release();

    // s0 是最久未用的，但用户点回来了：它必须重新算「最近使用」，而不是留在队首。
    const revived = layer.acquire("s0");
    expect(revived.openKind).toBe("keep_warm");
    const revivedStore = revived.store;
    revived.release();

    // 再打开一条把空闲队列顶过 high water（32）。
    layer.acquire("s-extra-1").release();
    expect(layer.size).toBe(16);

    // 真按「最近使用」算：s0 留着，最久未用的 s1 被收掉。
    const reopened = layer.acquire("s0");
    expect(reopened.store).toBe(revivedStore);
    expect(reopened.openKind).toBe("keep_warm");
    expect(layer.acquire("s1").openKind).toBe("cold");
  });

  it("切到其他会话后继续收帧，切回不会冷订阅，后台结束后才开始空闲计时", async () => {
    const { layer, subscribe, unsubscribe, openRunning, emit } = createLayer(5_000);
    const { lease, snapshot, frame } = await openRunning("running");
    lease.release();
    layer.acquire("other");

    await vi.advanceTimersByTimeAsync(10_000);
    emit({
      ...frame,
      fromSeq: 1,
      toSeq: 2,
      payload: {
        kind: "deltas",
        deltas: [{ op: "row.delta", rowId: 1, path: "text", append: " second" }],
      },
    });
    const reopened = layer.acquire("running");
    expect(reopened.openKind).toBe("keep_warm");
    expect(reopened.store).toBe(lease.store);
    expect(reopened.store.getState().snapshot?.rows.window[0]).toMatchObject({
      text: "first second",
    });
    expect(subscribe).toHaveBeenCalledTimes(2);
    reopened.release();

    emit({
      ...frame,
      fromSeq: 2,
      toSeq: 3,
      payload: {
        kind: "deltas",
        deltas: [
          {
            op: "state.updated",
            patch: {
              control: {
                ...snapshot.control,
                phase: "completedSuccess",
                sessionEnded: true,
                canStop: false,
                stopState: "idle",
              },
            },
          },
        ],
      },
    });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(unsubscribe).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(unsubscribe).toHaveBeenCalledExactlyOnceWith(frame.subscriptionId);
    layer.dispose();
  });

  it("空闲期间收到运行快照后取消计时，并优先回收普通空闲投影", async () => {
    const { layer, unsubscribe, openRunning } = createLayer(5_000);
    const { lease } = await openRunning("running", true);
    for (let index = 0; index < 32; index++) layer.acquire(`idle-${index}`).release();

    expect(layer.size).toBe(16);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(layer.size).toBe(1);
    expect(layer.acquire("running").store).toBe(lease.store);
    expect(unsubscribe).not.toHaveBeenCalled();
    layer.dispose();
  });

  it.each(["runtimeRestart", "transportReplaced"] as const)(
    "后台运行投影保留 %s 的恢复语义，并忽略旧订阅的帧",
    async (reason) => {
      const { layer, subscribe, openRunning, restart, emit } = createLayer(5_000);
      const { lease, snapshot, frame } = await openRunning("running");
      lease.release();

      const resume = reason === "transportReplaced";
      const logEpoch = resume ? snapshot.logEpoch : "e2";
      subscribe.mockResolvedValueOnce({
        ack: { subscriptionId: "new-sub", mode: resume ? "resume" : "snapshot", logEpoch },
      });
      restart(reason);
      await Promise.resolve();
      expect(subscribe).toHaveBeenLastCalledWith({
        topic: frame.topic,
        base: resume ? { logEpoch, seq: 1 } : undefined,
      });

      const next = { ...snapshot, logEpoch, seq: 2, revision: 2 };
      emit({ ...frame, fromSeq: 0, toSeq: 2, payload: { kind: "snapshot", snapshot: next } });
      expect(lease.store.getState().snapshot?.seq).toBe(1);
      emit(
        {
          ...frame,
          subscriptionId: "new-sub",
          fromSeq: resume ? 1 : 0,
          toSeq: 2,
          payload: resume
            ? { kind: "deltas", deltas: [{ op: "state.updated", patch: { revision: 2 } }] }
            : { kind: "snapshot", snapshot: next },
        },
        { deliveryKind: "initial" },
      );
      await vi.advanceTimersByTimeAsync(5_000);
      expect(layer.acquire("running").store).toBe(lease.store);
      expect(lease.store.getState().snapshot).toMatchObject({ logEpoch, seq: 2, revision: 2 });
      layer.dispose();
    },
  );

  it("恢复 RPC 失败但原订阅仍在收帧时，运行投影不会被当作空闲回收", async () => {
    const { layer, openRunning, resync, emit } = createLayer(5_000);
    const { lease, snapshot, frame } = await openRunning("running");
    lease.release();
    resync.mockRejectedValueOnce(new Error("recovery unavailable"));
    emit({ ...frame, fromSeq: 2, toSeq: 3, payload: { kind: "deltas", deltas: [] } });
    await vi.advanceTimersByTimeAsync(0);
    expect(lease.store.getState().status).toBe("error");

    emit({
      ...frame,
      fromSeq: 0,
      toSeq: 4,
      payload: {
        kind: "snapshot",
        snapshot: { ...snapshot, seq: 4 },
      },
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(layer.acquire("running").store).toBe(lease.store);
    expect(lease.store.getState().snapshot?.seq).toBe(4);
    layer.dispose();
  });

  it("换代后的订阅失败时，旧的运行快照不能阻止回收", async () => {
    const { layer, openRunning, subscribe, restart } = createLayer(5_000);
    const { lease } = await openRunning("running");
    lease.release();
    subscribe.mockRejectedValueOnce(new Error("subscribe unavailable"));
    restart("runtimeRestart");
    await vi.advanceTimersByTimeAsync(0);
    expect(lease.store.getState()).toMatchObject({ status: "error", subscriptionId: null });

    await vi.advanceTimersByTimeAsync(5_000);
    expect(layer.size).toBe(0);
  });

  it("后台运行投影也受总容量限制，连接释放时全部清理", async () => {
    const { layer, unsubscribe, openRunning } = createLayer();
    for (let index = 0; index < 33; index++) {
      const { lease } = await openRunning(`running-${index}`);
      lease.release();
    }

    expect(layer.size).toBe(32);
    expect(unsubscribe).toHaveBeenCalledExactlyOnceWith("sub-running-0");
    layer.dispose();
    expect(layer.size).toBe(0);
    expect(unsubscribe).toHaveBeenCalledTimes(33);
  });

  it("dispose 后空闲投影清场，挂起的空闲定时器不再触发", async () => {
    const { layer } = createLayer(5_000);
    const lease = layer.acquire("s1");
    const closeSpy = vi.spyOn(lease.store, "close");
    lease.release();

    layer.dispose();
    expect(layer.size).toBe(0);
    expect(closeSpy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });
});
