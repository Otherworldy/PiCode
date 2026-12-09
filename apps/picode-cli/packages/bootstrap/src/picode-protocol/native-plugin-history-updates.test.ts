// OpenSpec 3.3 有界历史更新通知的生产接线验收。
//
// 用真实 `NativePluginAuthority` 签发绑定、用可控的 runner 租约接收交付，证明：
// - 交付链路两端都只有数字：`{ sequence, revision }` 从 owner 到 runner 租约，回执原路返回；
// - 桌面 continuous 与手机 replayable 的差别只在 `observedRevision`：相等不要求重新查询，
//   不等就要求，且 owner 不补发错过的格；
// - 冷会话、未宣告可用的事件、撤权与释放都不会建立或维持订阅。
import assert from "node:assert/strict";
import test from "node:test";
import type { SessionId } from "@picode/contracts";
import {
  NativePluginAuthority,
  type NativePluginAuthoritySource,
  type NativePluginBinding,
  type NativePluginClientKind,
  type NativePluginGrantTarget,
  type NativePluginScope,
} from "@picode/pi-host";
import {
  createNativePluginHistoryUpdates,
  type NativePluginHistoryUpdateLease,
  type NativePluginHistoryUpdateRunnerLease,
} from "./native-plugin-history-updates.js";
import { NativePluginHistoryDispatchError } from "../picode-protocol-v4/native-plugin-history-dispatch.js";

const WORKSPACE = "D:/work/app";
const OTHER_WORKSPACE = "D:/work/other";
const SESSION_ID = "session-1" as SessionId;
const PLUGIN_ID = "sample@fixture-market";
const DIGEST = "d".repeat(64);
const HISTORY_EVENT = "session.history.changed";

const SESSION_READ: NativePluginGrantTarget = {
  family: "capability",
  id: "session.read",
  version: 1,
};
const SESSION_SCOPE: NativePluginScope = {
  kind: "session",
  sessionId: SESSION_ID,
  workspaceKey: WORKSPACE,
};

interface FakeGrants {
  uiEpoch: number;
  ui: Array<{ id: string; version: number; workspaceKey: string }>;
}

function grants(patch: Partial<FakeGrants> = {}): FakeGrants {
  return {
    ui: [{ id: "session.read", version: 1, workspaceKey: WORKSPACE }],
    uiEpoch: 3,
    ...patch,
  };
}

function createHost() {
  const state: { current?: FakeGrants } = { current: grants() };
  const source: NativePluginAuthoritySource = {
    hostId: "host-a",
    read(query) {
      const current = state.current;
      if (!current) return undefined;
      const base = {
        installDigest: DIGEST,
        installIdentity: "identity-1",
        pluginId: query.pluginId,
        viewId: `identity-1:${DIGEST}`,
      };
      if (query.target.family !== "capability") {
        return { ...base, epoch: current.uiEpoch, granted: false };
      }
      const target = query.target;
      return {
        ...base,
        epoch: current.uiEpoch,
        granted: current.ui.some(
          (item) =>
            item.id === target.id &&
            item.version === target.version &&
            item.workspaceKey === query.workspaceKey,
        ),
      };
    },
  };
  return { authority: new NativePluginAuthority(source), state };
}

type Host = ReturnType<typeof createHost>;

function issue(
  host: Host,
  input: {
    attachmentId?: string;
    kind?: NativePluginClientKind;
    scope?: NativePluginScope;
    target?: NativePluginGrantTarget;
  } = {},
): NativePluginBinding {
  const scope = input.scope ?? SESSION_SCOPE;
  const kind = input.kind ?? "desktop";
  const attachment = host.authority.attachClient({
    attachmentId: input.attachmentId ?? "attachment-1",
    kind,
    profile: kind === "desktop" ? "desktop-continuous" : "web-remote-replayable",
    workspaceKey: scope.workspaceKey ?? WORKSPACE,
  });
  if (!host.authority.readLease(scope)) {
    host.authority.acquireLease({ ownerId: "session-host", scope });
  }
  return host.authority.issueBinding({
    attachmentId: attachment.attachmentId,
    pluginId: PLUGIN_ID,
    scope,
    target: input.target ?? SESSION_READ,
  });
}

function activeSet(entries: Array<[string, string]> = [[SESSION_ID, WORKSPACE]]) {
  const sessions = new Map<string, { workspaceKey: string }>();
  for (const [sessionId, workspaceKey] of entries) sessions.set(sessionId, { workspaceKey });
  return {
    remove(sessionId: string): void {
      sessions.delete(sessionId);
    },
    activeSession: (sessionId: string) => sessions.get(sessionId),
  };
}

/** 可控的 runner 租约：记录每一格，并在调用方要求时回报 ACK。 */
function fakeRunner() {
  const delivered: Array<{ sequence: number; revision: number }> = [];
  const released: number[] = [];
  let onAck: ((sequence: number) => void) | undefined;
  let onClose: (() => void) | undefined;
  let closed = false;
  let opens = 0;
  return {
    delivered,
    get opens() {
      return opens;
    },
    get released() {
      return released.length;
    },
    ack: (sequence: number) => onAck?.(sequence),
    close() {
      closed = true;
      onClose?.();
    },
    runner: {
      async watchHostSessionHistory(options: { onAck?(sequence: number): void; onClose?(): void } = {}) {
        opens += 1;
        onAck = options.onAck;
        onClose = options.onClose;
        const lease: NativePluginHistoryUpdateRunnerLease = {
          get closed() {
            return closed;
          },
          offer: (delivery) => {
            delivered.push(delivery);
            return true;
          },
          release: () => {
            closed = true;
            released.push(1);
            onClose?.();
          },
        };
        return lease;
      },
    },
  };
}

function owner(host: Host, active: ReturnType<typeof activeSet>, supported = true) {
  return createNativePluginHistoryUpdates({
    activeSession: active.activeSession,
    authority: host.authority,
    eventSupported: (eventId) => supported && eventId === HISTORY_EVENT,
  });
}

// ---- 桌面连续链路 ----

test("a live session delivers revisions only, one frame per acknowledgment", async () => {
  const host = createHost();
  const runner = fakeRunner();
  const updates = owner(host, activeSet());
  const lease = await updates.retain({ binding: issue(host), runner: runner.runner });
  assert.ok(lease);
  assert.equal(lease.requery, false);

  assert.equal(updates.publish(SESSION_ID), true);
  // 在途未 ACK：下一格只保留最新一份，不排队。
  assert.equal(updates.publish(SESSION_ID), true);
  assert.deepEqual(runner.delivered, [{ revision: 1, sequence: 1 }]);

  runner.ack(1);
  assert.deepEqual(runner.delivered, [
    { revision: 1, sequence: 1 },
    { revision: 2, sequence: 2 },
  ]);
  // 序号单调前进：跳号只表示中间那些失效已被合并。
  runner.ack(2);
  assert.equal(lease.revision, 2);
  assert.deepEqual(Object.keys(runner.delivered[0]!).sort(), ["revision", "sequence"]);
  lease.release();
});

test("another session's commit neither delivers nor advances this subscription", async () => {
  const host = createHost();
  const runner = fakeRunner();
  const updates = owner(host, activeSet([[SESSION_ID, WORKSPACE]]));
  const lease = await updates.retain({ binding: issue(host), runner: runner.runner });
  assert.ok(lease);

  assert.equal(updates.publish("session-2"), false);
  assert.deepEqual(runner.delivered, []);
  assert.equal(updates.publish(SESSION_ID), true);
  assert.deepEqual(runner.delivered, [{ revision: 1, sequence: 1 }]);
  lease.release();
});

// ---- 手机 replayable：显式回填序号 ----

test("a web reconnect backfills its sequence: equal continues, stale asks for a requery", async () => {
  const host = createHost();
  const active = activeSet([[SESSION_ID, WORKSPACE]]);
  const updates = owner(host, active);
  const binding = issue(host, { kind: "mobile" });
  const first = fakeRunner();
  const initial = await updates.retain({ binding, runner: first.runner });
  assert.ok(initial);
  assert.equal(updates.publish(SESSION_ID), true);
  first.ack(1);
  assert.equal(initial.revision, 1);
  initial.release();

  // 断线期间又变了两次：回填上一次看到的序号即断档，只能重新查询，不补发错过的格。
  assert.equal(updates.publish(SESSION_ID), true);
  assert.equal(updates.publish(SESSION_ID), true);
  const missed = fakeRunner();
  const gapped = await updates.retain({
    binding,
    observedRevision: 1,
    runner: missed.runner,
  });
  assert.ok(gapped);
  assert.equal(gapped.requery, true);
  assert.deepEqual(missed.delivered, []);
  gapped.release();

  // 回填当前序号就是「没错过」：继续接下一格。
  const resumed = fakeRunner();
  const same = await updates.retain({
    binding,
    observedRevision: 3,
    runner: resumed.runner,
  });
  assert.ok(same);
  assert.equal(same.requery, false);
  assert.equal(updates.publish(SESSION_ID), true);
  assert.deepEqual(resumed.delivered, [{ revision: 4, sequence: 1 }]);
  same.release();
});

test("a session without committed changes backfills zero without a requery", async () => {
  const host = createHost();
  const resumed = fakeRunner();
  const updates = owner(host, activeSet());
  const lease = await updates.retain({
    binding: issue(host, { kind: "mobile" }),
    observedRevision: 0,
    runner: resumed.runner,
  });
  assert.ok(lease);
  assert.equal(lease.requery, false);
  assert.equal(lease.revision, 0);
  lease.release();
});

test("an untrustworthy observed revision asks for a requery instead of guessing", async () => {
  const host = createHost();
  const updates = owner(host, activeSet());
  updates.publish(SESSION_ID);
  for (const observedRevision of [-1, 1.5, Number.MAX_SAFE_INTEGER + 2]) {
    const runner = fakeRunner();
    const lease = await updates.retain({ binding: issue(host), observedRevision, runner: runner.runner });
    assert.ok(lease);
    assert.equal(lease.requery, true);
    lease.release();
  }
});

// ---- 冷会话与未宣告的事件 ----

test("a cold session opens no lease and publishes nothing", async () => {
  const host = createHost();
  const runner = fakeRunner();
  const active = activeSet([]);
  const updates = owner(host, active);
  assert.equal(await updates.retain({ binding: issue(host), runner: runner.runner }), undefined);
  // 冷会话不接手任何 runner 租约，也不建立状态。
  assert.equal(runner.opens, 0);
  assert.equal(updates.publish(SESSION_ID), false);
  assert.deepEqual(runner.delivered, []);
});

test("an unadvertised event never opens the channel", async () => {
  const host = createHost();
  const runner = fakeRunner();
  const updates = owner(host, activeSet(), false);
  assert.equal(await updates.retain({ binding: issue(host), runner: runner.runner }), undefined);
  assert.equal(runner.opens, 0);
  assert.equal(updates.publish(SESSION_ID), true);
  assert.deepEqual(runner.delivered, []);
});

test("a session that stops being active closes its subscription on the next commit", async () => {
  const host = createHost();
  const runner = fakeRunner();
  const active = activeSet();
  const updates = owner(host, active);
  const lease = await updates.retain({ binding: issue(host), runner: runner.runner });
  assert.ok(lease);
  active.remove(SESSION_ID);
  assert.equal(updates.publish(SESSION_ID), false);
  assert.deepEqual(runner.delivered, []);
  assert.equal(updates.publish(SESSION_ID), false);
  assert.deepEqual(runner.delivered, []);
  assert.equal(runner.released, 1);
  lease.release();
  assert.equal(runner.released, 1);
});

// ---- 授权与释放 ----

test("revocation closes the subscription without delivering the pending frame", async () => {
  const host = createHost();
  const runner = fakeRunner();
  const updates = owner(host, activeSet());
  const lease = await updates.retain({ binding: issue(host), runner: runner.runner });
  assert.ok(lease);
  assert.equal(updates.publish(SESSION_ID), true);
  assert.equal(updates.publish(SESSION_ID), true);

  // 在途帧之后才撤权：ACK 带出的待发那一格先复核，复核失败即关闭且不交付。
  host.state.current = grants({ ui: [], uiEpoch: 4 });
  runner.ack(1);
  assert.deepEqual(runner.delivered, [{ revision: 1, sequence: 1 }]);
  assert.equal(runner.released, 1);
});

test("runner-initiated close removes the publisher subscription before another commit", async () => {
  const host = createHost();
  const runner = fakeRunner();
  const updates = owner(host, activeSet());
  const lease = await updates.retain({ binding: issue(host), runner: runner.runner });
  assert.ok(lease);
  updates.publish(SESSION_ID);
  updates.publish(SESSION_ID);
  runner.close();
  runner.ack(1);
  updates.publish(SESSION_ID);
  lease.release();
  updates.dispose();
  assert.deepEqual(runner.delivered, [{ revision: 1, sequence: 1 }]);
  assert.equal(runner.released, 0);
});

test("release is idempotent and ends delivery for that subscription", async () => {
  const host = createHost();
  const runner = fakeRunner();
  const updates = owner(host, activeSet());
  const lease = await updates.retain({ binding: issue(host), runner: runner.runner });
  assert.ok(lease);
  lease.release();
  lease.release();
  assert.equal(runner.released, 1);
  assert.equal(updates.publish(SESSION_ID), true);
  assert.deepEqual(runner.delivered, []);
});

test("a binding for another capability or workspace is refused with the read adapter's codes", async () => {
  const host = createHost();
  const updates = owner(host, activeSet([[SESSION_ID, OTHER_WORKSPACE]]));
  await assert.rejects(
    async () => updates.retain({ binding: issue(host), runner: fakeRunner().runner }),
    (error: unknown) => {
      assert.ok(error instanceof NativePluginHistoryDispatchError, String(error));
      assert.equal(error.code, "history_workspace_mismatch");
      return true;
    },
  );
  // 非 `session.read` 的目标不会走到 runner：门禁在 owner 侧结束。
  host.state.current = grants({
    ui: [
      { id: "session.read", version: 1, workspaceKey: WORKSPACE },
      { id: "session.selection.read", version: 1, workspaceKey: WORKSPACE },
    ],
  });
  const otherRunner = fakeRunner();
  await assert.rejects(
    async () =>
      updates.retain({
        binding: host.authority.issueBinding({
          attachmentId: "attachment-1",
          pluginId: PLUGIN_ID,
          scope: SESSION_SCOPE,
          target: { family: "capability", id: "session.selection.read", version: 1 },
        }),
        runner: otherRunner.runner,
      }),
    (error: unknown) => {
      assert.ok(error instanceof NativePluginHistoryDispatchError, String(error));
      assert.equal(error.code, "history_capability_invalid");
      return true;
    },
  );
  assert.equal(otherRunner.opens, 0);
});

test("dispose closes every subscription and refuses further leases", async () => {
  const host = createHost();
  const runner = fakeRunner();
  const updates = owner(host, activeSet());
  const lease: NativePluginHistoryUpdateLease | undefined = await updates.retain({
    binding: issue(host),
    runner: runner.runner,
  });
  assert.ok(lease);
  updates.dispose();
  updates.dispose();
  lease.release();
  assert.equal(runner.released, 1);
  assert.equal(updates.publish(SESSION_ID), false);
  assert.deepEqual(runner.delivered, []);
  assert.equal(await updates.retain({ binding: issue(host), runner: fakeRunner().runner }), undefined);
});

test("drops the held delivery when the session closes during runner startup", async () => {
  const host = createHost();
  const runner = fakeRunner();
  const updates = owner(host, activeSet());
  const retained = updates.retain({ binding: issue(host), runner: runner.runner });
  updates.publish(SESSION_ID);
  updates.close(SESSION_ID);
  assert.equal(await retained, undefined);
  assert.deepEqual(runner.delivered, []);
  assert.equal(runner.released, 1);
});

test("unmount during an in-flight handshake drops the buffered commit and returns the late runner lease", async () => {
  const host = createHost();
  const runner = fakeRunner();
  const updates = owner(host, activeSet());
  let mounted = true;
  const retained = updates.retain({ binding: issue(host), runner: runner.runner, isCurrent: () => mounted });
  updates.publish(SESSION_ID);
  mounted = false;
  assert.equal(await retained, undefined);
  assert.deepEqual(runner.delivered, []);
  assert.equal(runner.released, 1);
  updates.publish(SESSION_ID);
  assert.deepEqual(runner.delivered, []);
  updates.dispose();
});

test("releases both ends when the runner refuses the held delivery", async () => {
  const host = createHost();
  const updates = owner(host, activeSet());
  let releases = 0;
  const retained = updates.retain({ binding: issue(host), runner: {
    async watchHostSessionHistory() {
      return { closed: false, offer: () => false, release: () => { releases++; } };
    },
  } });
  updates.publish(SESSION_ID);
  assert.equal(await retained, undefined);
  assert.equal(releases, 1);
});
