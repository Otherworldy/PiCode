import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import type { ZCodeNativePluginWorkspaceChangesResult as Result } from "@picode/shared";
import { createNativePluginWorkspaceChanges, type WorkspaceChangesRequest } from "./native-plugin-workspace-changes.js";

const workspace = { workspacePath: "/fixture", workspaceIdentity: "fixture" };
/** 4.3 的文件失效事件：旧的逐字行为仍按它验收。 */
const EVENT = "workspace.changed" as const;

function deferred<T>() {
  let resolve!: (result: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, reject, resolve };
}

async function flush(times = 2) {
  for (let index = 0; index < times; index += 1) await setImmediate();
}

function steps(frames: WorkspaceChangesRequest[]) {
  return frames.map(({ step }) => step);
}

function fixture() {
  const frames: WorkspaceChangesRequest[] = [];
  const opened = deferred<Result>();
  const reads: ReturnType<typeof deferred<Result>>[] = [];
  const changes = createNativePluginWorkspaceChanges(async (frame, signal) => {
    frames.push(frame);
    if (frame.step === "subscribe") return opened.promise;
    if (frame.step === "release") return { status: "released" };
    const read = deferred<Result>();
    reads.push(read);
    signal.addEventListener("abort", () => read.resolve({ status: "released" }), { once: true });
    return read.promise;
  });
  return { frames, opened, reads, changes };
}

/** 每个订阅各自拿到编号与排队中的 `next`，用于验证身份键与订阅的配对。 */
function multiFixture() {
  const frames: WorkspaceChangesRequest[] = [];
  const reads = new Map<string, ReturnType<typeof deferred<Result>>[]>();
  let issued = 0;
  const changes = createNativePluginWorkspaceChanges(async (frame, signal) => {
    frames.push(frame);
    if (frame.step === "subscribe") return { status: "subscribed", subscriptionId: `wc-${(issued += 1)}` };
    if (frame.step === "release") return { status: "released" };
    const read = deferred<Result>();
    const queue = reads.get(frame.subscriptionId) ?? [];
    queue.push(read);
    reads.set(frame.subscriptionId, queue);
    signal.addEventListener("abort", () => read.resolve({ status: "released" }), { once: true });
    return read.promise;
  });
  return { changes, frames, reads };
}

/** 每个事件各自一份订阅编号：用于验证事件键隔离，与同一个工作区的多个事件并发订阅。 */
function eventFixture() {
  const frames: WorkspaceChangesRequest[] = [];
  const reads = new Map<string, ReturnType<typeof deferred<Result>>[]>();
  const changes = createNativePluginWorkspaceChanges(async (frame, signal) => {
    frames.push(frame);
    if (frame.step === "subscribe") {
      return { status: "subscribed", subscriptionId: `wc-${frame.event}` };
    }
    if (frame.step === "release") return { status: "released" };
    const read = deferred<Result>();
    const queue = reads.get(frame.subscriptionId) ?? [];
    queue.push(read);
    reads.set(frame.subscriptionId, queue);
    signal.addEventListener("abort", () => read.resolve({ status: "released" }), { once: true });
    return read.promise;
  });
  return { changes, frames, reads };
}

test("fans out a single Host subscription and stops delivery to each released lease", async () => {
  const { changes, frames, opened, reads } = fixture();
  const desktop: number[] = [];
  const phone: number[] = [];
  const closeDesktop = changes.retain(workspace, EVENT, (revision) => { desktop.push(revision); });
  const closePhone = changes.retain(workspace, EVENT, (revision) => { phone.push(revision); });
  opened.resolve({ status: "subscribed", subscriptionId: "wc-1" });
  await setImmediate();
  assert.deepEqual(steps(frames), ["subscribe", "next"]);
  reads[0]!.resolve({ status: "changed", revision: 1 });
  await setImmediate();
  closeDesktop();
  reads[1]!.resolve({ status: "changed", revision: 4 });
  await setImmediate();
  assert.deepEqual(desktop, [1]);
  assert.deepEqual(phone, [1, 4]);
  closePhone();
  await changes.dispose();
  assert.deepEqual(steps(frames), ["subscribe", "next", "next", "next", "release"]);
});

test("waits for a late subscribe before releasing and opening the next lease", async () => {
  const { changes, frames, opened } = fixture();
  const closed: string[] = [];
  const close = changes.retain(workspace, EVENT, () => assert.fail("released lease received a revision"), {
    onClosed: () => { closed.push("released"); },
  });
  await setImmediate();
  close();
  const closeReplacement = changes.retain(workspace, EVENT, () => {}, {
    onClosed: () => { closed.push("replacement"); },
  });
  await setImmediate();
  assert.deepEqual(steps(frames), ["subscribe"]);
  opened.resolve({ status: "subscribed", subscriptionId: "wc-1" });
  await setImmediate();
  assert.deepEqual(steps(frames), ["subscribe", "release", "subscribe", "next"]);
  closeReplacement();
  await changes.dispose();
  // 自己释放的接收端不算「结束观察」，只有正在收尾的那一代被显式重开。
  assert.deepEqual(closed, []);
});

test("removes a subscriber that rejects delivery without interrupting its peer", async () => {
  const { changes, opened, reads } = fixture();
  let rejected = 0;
  const closed: string[] = [];
  const received: number[] = [];
  changes.retain(workspace, EVENT, () => { rejected += 1; return false; }, {
    onClosed: () => { closed.push("rejected"); },
  });
  changes.retain(workspace, EVENT, (revision) => { received.push(revision); });
  opened.resolve({ status: "subscribed", subscriptionId: "wc-1" });
  await setImmediate();
  reads[0]!.resolve({ status: "changed", revision: 2 });
  await setImmediate();
  reads[1]!.resolve({ status: "changed", revision: 5 });
  await setImmediate();
  assert.equal(rejected, 1);
  assert.deepEqual(received, [2, 5]);
  assert.deepEqual(closed, ["rejected"]);
  await changes.dispose();
});

test("closes every retained lease once when the transport fails and never reopens by itself", async () => {
  const { changes, frames, opened, reads } = fixture();
  const closed: string[] = [];
  const received: number[] = [];
  const closeDesktop = changes.retain(workspace, EVENT, (revision) => { received.push(revision); }, {
    onClosed: () => { closed.push("desktop"); },
  });
  const closePhone = changes.retain(workspace, EVENT, () => {}, {
    onClosed: () => { closed.push("phone"); },
  });
  opened.resolve({ status: "subscribed", subscriptionId: "wc-1" });
  await flush();
  reads[0]!.reject(new Error("transport down"));
  await flush();
  assert.deepEqual(closed, ["desktop", "phone"]);
  assert.deepEqual(received, []);
  assert.deepEqual(steps(frames), ["subscribe", "next", "release"]);
  // 失败后不猜下一代：旧的释放凭证是空操作，也不会补发第二次回执。
  closeDesktop();
  closePhone();
  await flush();
  assert.deepEqual(steps(frames), ["subscribe", "next", "release"]);
  assert.deepEqual(closed, ["desktop", "phone"]);
  // 只有显式重开才建立下一代订阅。
  const closeReopened = changes.retain(workspace, EVENT, () => {});
  await flush();
  assert.deepEqual(steps(frames), ["subscribe", "next", "release", "subscribe", "next"]);
  closeReopened();
  await changes.dispose();
  assert.deepEqual(closed, ["desktop", "phone"]);
});

test("tells a lease retained during the failed observation's closing window that it is closed", async () => {
  const { changes, frames, opened, reads } = fixture();
  const closed: string[] = [];
  changes.retain(workspace, EVENT, () => {}, { onClosed: () => { closed.push("first"); } });
  opened.resolve({ status: "subscribed", subscriptionId: "wc-1" });
  await flush();
  reads[0]!.reject(new Error("transport down"));
  // 失败已发生、收尾还没执行：新租约不能静默留在一份正在结束的观察上，必须拿到显式 closed。
  const late = changes.retain(workspace, EVENT, () => assert.fail("closing observation delivered a revision"), {
    onClosed: () => { closed.push("late"); },
  });
  await flush();
  late();
  assert.deepEqual(closed, ["first", "late"]);
  assert.deepEqual(steps(frames), ["subscribe", "next", "release"]);
  await changes.dispose();
  assert.deepEqual(closed, ["first", "late"]);
});

test("reports closed when the Host refuses the subscription and writes no poll", async () => {
  const frames: WorkspaceChangesRequest[] = [];
  const closed: string[] = [];
  const changes = createNativePluginWorkspaceChanges(async (frame) => {
    frames.push(frame);
    return frame.step === "subscribe" ? { status: "unavailable" } : { status: "released" };
  });
  const close = changes.retain(workspace, EVENT, () => assert.fail("refused lease received a revision"), {
    onClosed: () => { closed.push("lease"); },
  });
  await flush();
  assert.deepEqual(closed, ["lease"]);
  assert.deepEqual(steps(frames), ["subscribe"]);
  close();
  await changes.dispose();
  assert.deepEqual(steps(frames), ["subscribe"]);
  assert.deepEqual(closed, ["lease"]);
});

test("rechecks the attachment on every idle and keeps the peer polling", async () => {
  const { changes, frames, opened, reads } = fixture();
  let desktopCurrent = true;
  const closed: string[] = [];
  const desktopReceived: number[] = [];
  const phoneReceived: number[] = [];
  changes.retain(workspace, EVENT, (revision) => { desktopReceived.push(revision); }, {
    isCurrent: () => desktopCurrent,
    onClosed: () => { closed.push("desktop"); },
  });
  changes.retain(workspace, EVENT, (revision) => { phoneReceived.push(revision); }, {
    onClosed: () => { closed.push("phone"); },
  });
  opened.resolve({ status: "subscribed", subscriptionId: "wc-1" });
  await flush();
  assert.deepEqual(steps(frames), ["subscribe", "next"]);
  desktopCurrent = false;
  reads[0]!.resolve({ status: "idle" });
  await flush();
  // 失效的接收端在 idle 之后就被摘掉，观察继续服务仍然有效的接收端。
  assert.deepEqual(closed, ["desktop"]);
  assert.deepEqual(steps(frames), ["subscribe", "next", "next"]);
  reads[1]!.resolve({ status: "changed", revision: 3 });
  await flush();
  assert.deepEqual(desktopReceived, []);
  assert.deepEqual(phoneReceived, [3]);
  assert.deepEqual(closed, ["desktop"]);
  await changes.dispose();
  assert.deepEqual(closed, ["desktop", "phone"]);
});

test("ends the observation when the Host ends the subscription or the revision rewinds", async () => {
  const { changes, frames, opened, reads } = fixture();
  const closed: string[] = [];
  changes.retain(workspace, EVENT, () => {}, { onClosed: () => { closed.push("lease"); } });
  opened.resolve({ status: "subscribed", subscriptionId: "wc-1" });
  await flush();
  reads[0]!.resolve({ status: "changed", revision: 2 });
  await flush();
  reads[1]!.resolve({ status: "changed", revision: 2 });
  await flush();
  assert.deepEqual(closed, ["lease"]);
  assert.deepEqual(steps(frames), ["subscribe", "next", "next", "release"]);
  await changes.dispose();
  assert.deepEqual(closed, ["lease"]);
  assert.deepEqual(steps(frames), ["subscribe", "next", "next", "release"]);
});

test("shares the canonical identity key only and refuses path or identity drift", async () => {
  const { changes, frames, opened, reads } = fixture();
  const closed: string[] = [];
  const received: number[] = [];
  changes.retain({ workspacePath: "/fixture", workspaceIdentity: " fixture " }, EVENT, (revision) => {
    received.push(revision);
  }, { onClosed: () => { closed.push("canonical"); } });
  // 同一身份键换了路径：不接入别人的观察，也不为漂移的路径偷偷开订阅。
  const closeDrifted = changes.retain({ workspacePath: "/elsewhere", workspaceIdentity: "fixture" }, EVENT, () => {
    assert.fail("drifted workspace received a revision");
  }, { onClosed: () => { closed.push("path-drift"); } });
  closeDrifted();
  await flush();
  assert.deepEqual(closed, ["path-drift"]);
  assert.deepEqual(steps(frames), ["subscribe"]);
  opened.resolve({ status: "subscribed", subscriptionId: "wc-1" });
  await flush();
  reads[0]!.resolve({ status: "changed", revision: 1 });
  await flush();
  assert.deepEqual(received, [1]);
  assert.deepEqual(closed, ["path-drift"]);
  await changes.dispose();
  assert.deepEqual(closed, ["path-drift", "canonical"]);
});

test("opens a second subscription when the same path has another identity", async () => {
  const { changes, frames, reads } = multiFixture();
  const first: number[] = [];
  const second: number[] = [];
  changes.retain({ workspacePath: "/fixture", workspaceIdentity: "alpha" }, EVENT, (revision) => {
    first.push(revision);
  });
  changes.retain({ workspacePath: "/fixture", workspaceIdentity: "beta" }, EVENT, (revision) => {
    second.push(revision);
  });
  await flush();
  // 同一路径、不同身份是两份订阅：各有一组 subscribe/next，互不共享。
  assert.deepEqual([...steps(frames)].sort(), ["next", "next", "subscribe", "subscribe"]);
  reads.get("wc-1")![0]!.resolve({ status: "changed", revision: 1 });
  await flush();
  assert.deepEqual(first, [1]);
  assert.deepEqual(second, []);
  await changes.dispose();
});

test("keeps one poll in flight while a delivery retains another lease", async () => {
  const { changes, frames, opened, reads } = fixture();
  const received: number[] = [];
  changes.retain(workspace, EVENT, (revision) => {
    received.push(revision);
    changes.retain(workspace, EVENT, (next) => { received.push(next * 10); });
  });
  opened.resolve({ status: "subscribed", subscriptionId: "wc-1" });
  await flush();
  assert.deepEqual(steps(frames), ["subscribe", "next"]);
  reads[0]!.resolve({ status: "changed", revision: 1 });
  await flush();
  // 交付期间新增的接收端并入同一份订阅，不额外 subscribe，也不并发 next。
  assert.deepEqual(steps(frames), ["subscribe", "next", "next"]);
  reads[1]!.resolve({ status: "changed", revision: 2 });
  await flush();
  assert.deepEqual(received, [1, 2, 20]);
  await changes.dispose();
});

test("dispose closes every lease once and refuses later retains without frames", async () => {
  const { changes, frames, opened } = fixture();
  const closed: string[] = [];
  changes.retain(workspace, EVENT, () => {}, { onClosed: () => { closed.push("first"); } });
  opened.resolve({ status: "subscribed", subscriptionId: "wc-1" });
  await flush();
  const closing = changes.dispose();
  changes.retain(workspace, EVENT, () => assert.fail("retained after dispose"), {
    onClosed: () => { closed.push("late"); },
  });
  await closing;
  assert.deepEqual(closed, ["first", "late"]);
  assert.deepEqual(steps(frames), ["subscribe", "next", "release"]);
});
test("keeps one subscription per event key on the same workspace", async () => {
  const { changes, frames, reads } = eventFixture();
  const todos: number[] = [];
  const automations: number[] = [];
  const closeTodos = changes.retain(workspace, "workspace.todos.changed", (revision) => {
    todos.push(revision);
  });
  const closeAutomations = changes.retain(workspace, "workspace.automations.changed", (revision) => {
    automations.push(revision);
  });
  await flush();
  // 两个事件各一份订阅、各一个在途 next：帧里的事件与调用方保留的事件逐字相同。
  assert.deepEqual(frames.map(({ step, event }) => `${step}:${event}`), [
    "subscribe:workspace.todos.changed",
    "subscribe:workspace.automations.changed",
    "next:workspace.todos.changed",
    "next:workspace.automations.changed",
  ]);
  reads.get("wc-workspace.todos.changed")![0]!.resolve({ status: "changed", revision: 1 });
  await flush();
  // 一个事件的失效不会投递给另一个事件的接收端。
  assert.deepEqual(todos, [1]);
  assert.deepEqual(automations, []);

  // 关闭待办只释放它自己的那份订阅，自动化那份仍在停等并继续交付。
  closeTodos();
  await flush();
  assert.deepEqual(frames.filter(({ step }) => step === "release").map(({ event }) => event), [
    "workspace.todos.changed",
  ]);
  reads.get("wc-workspace.automations.changed")![0]!.resolve({ status: "changed", revision: 7 });
  await flush();
  assert.deepEqual(todos, [1]);
  assert.deepEqual(automations, [7]);

  closeAutomations();
  await changes.dispose();
  assert.deepEqual(frames.filter(({ step }) => step === "release").map(({ event }) => event), [
    "workspace.todos.changed",
    "workspace.automations.changed",
  ]);
  assert.deepEqual(frames.filter(({ step }) => step === "subscribe").map(({ event }) => event), [
    "workspace.todos.changed",
    "workspace.automations.changed",
  ]);
});

test("does not let a leaked number or an ended event touch its peer's subscription", async () => {
  const { changes, frames, reads } = eventFixture();
  const closed: string[] = [];
  const todos: number[] = [];
  changes.retain(workspace, "workspace.todos.changed", (revision) => { todos.push(revision); }, {
    onClosed: () => { closed.push("todos"); },
  });
  changes.retain(workspace, "workspace.automations.changed", () => {}, {
    onClosed: () => { closed.push("automations"); },
  });
  await flush();
  // Host 结束待办事件（released）：只有那一份接收端收到显式 closed。
  reads.get("wc-workspace.todos.changed")![0]!.resolve({ status: "released" });
  await flush();
  assert.deepEqual(closed, ["todos"]);
  assert.deepEqual(todos, []);
  assert.deepEqual(steps(frames).filter((step) => step === "release"), ["release"]);
  // 自动化那份既没有被一起结束，也没有拿到待办事件的序号。
  reads.get("wc-workspace.automations.changed")![0]!.resolve({ status: "idle" });
  await flush();
  assert.deepEqual(steps(frames), ["subscribe", "subscribe", "next", "next", "release", "next"]);
  await changes.dispose();
  assert.deepEqual(closed, ["todos", "automations"]);
});

test("never replays an event's revision into the next generation of its leases", async () => {
  const { changes, frames, reads } = eventFixture();
  const received: number[] = [];
  const closed: string[] = [];
  changes.retain(workspace, "workspace.todos.changed", (revision) => { received.push(revision); }, {
    onClosed: () => { closed.push("first"); },
  });
  await flush();
  reads.get("wc-workspace.todos.changed")![0]!.resolve({ status: "changed", revision: 4 });
  await flush();
  // Host 结束订阅：这一代显式关闭，不猜下一代。
  reads.get("wc-workspace.todos.changed")![1]!.resolve({ status: "released" });
  await flush();
  assert.deepEqual(closed, ["first"]);
  assert.deepEqual(received, [4]);

  changes.retain(workspace, "workspace.todos.changed", (revision) => { received.push(revision); });
  await flush();
  // 重开建立下一代：已交付的序号 4 不会被重放，只有新的序号到达。
  assert.deepEqual(received, [4]);
  reads.get("wc-workspace.todos.changed")![2]!.resolve({ status: "changed", revision: 5 });
  await flush();
  assert.deepEqual(received, [4, 5]);
  assert.deepEqual(frames.filter(({ step }) => step === "subscribe").map(({ event }) => event), [
    "workspace.todos.changed",
    "workspace.todos.changed",
  ]);
  await changes.dispose();
});
