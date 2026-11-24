// OpenSpec 3.3 有界历史更新通知（owner 侧）的验收场景。
//
// 用真实 `NativePluginAuthority`（可控授权库存）签发绑定，证明：
// - 通知里只有 `{ sequence, revision }`：订阅对象不暴露会话、绑定或工作区；
// - 只有活会话有序号空间：冷会话没有租约、不调用授权端口、不建立状态；
// - 每次交付前复核同一条绑定（撤权、附件换代、装配换代），失败即关闭订阅且不交付；
// - 一格在途 + 一格待发；重连只回答「要不要重新查询」，不补发错过的格；
// - 两种交付链路（桌面 continuous / 手机 replayable）终态序号一致。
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
  NativePluginHistoryDispatchError,
  type NativePluginHistoryDispatchErrorCode,
} from "./native-plugin-history-dispatch.js";
import {
  NativePluginHistoryUpdatePublisher,
  type NativePluginHistoryUpdateAuthority,
  type NativePluginHistoryUpdateDelivery,
} from "./native-plugin-history-update-publisher.js";

const WORKSPACE = "D:/work/app";
const OTHER_WORKSPACE = "D:/work/other";
const SESSION_ID = "session-1" as SessionId;
const OTHER_SESSION_ID = "session-2" as SessionId;
const PLUGIN_ID = "sample@fixture-market";
const DIGEST = "d".repeat(64);

const SESSION_READ: NativePluginGrantTarget = {
  family: "capability",
  id: "session.read",
  version: 1,
};
const SESSION_LIST: NativePluginGrantTarget = {
  family: "capability",
  id: "session.list",
  version: 1,
};

const SESSION_SCOPE: NativePluginScope = {
  kind: "session",
  sessionId: SESSION_ID,
  workspaceKey: WORKSPACE,
};
// ---- 授权库存（真实授权的可控替身） ----

interface FakeGrants {
  uiEpoch: number;
  ui: Array<{ id: string; version: number; workspaceKey: string }>;
}

function grants(patch: Partial<FakeGrants> = {}): FakeGrants {
  return {
    uiEpoch: 3,
    ui: [{ id: "session.read", version: 1, workspaceKey: WORKSPACE }],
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

/** 按 Host 已有的附件与 owner 租约签发绑定；附件种类决定交付链路。 */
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

// ---- 活会话集合与交付记录 ----

/** 可变的活会话集合：缺席即冷会话（没有 owner 租约与投影行）。 */
function activeSet(entries: Array<[string, string]> = [[SESSION_ID, WORKSPACE]]) {
  const sessions = new Map<string, { workspaceKey: string }>();
  for (const [sessionId, workspaceKey] of entries) sessions.set(sessionId, { workspaceKey });
  return {
    add(sessionId: string, workspaceKey = WORKSPACE): void {
      sessions.set(sessionId, { workspaceKey });
    },
    remove(sessionId: string): void {
      sessions.delete(sessionId);
    },
    activeSession: (sessionId: string) => sessions.get(sessionId),
  };
}

function recordingAuthority(authority: NativePluginHistoryUpdateAuthority): {
  calls: string[];
  port: NativePluginHistoryUpdateAuthority;
} {
  const calls: string[] = [];
  return {
    calls,
    port: {
      verifyBinding: (binding) => {
        calls.push("verify");
        return authority.verifyBinding(binding);
      },
    },
  };
}

function recorder() {
  const delivered: NativePluginHistoryUpdateDelivery[] = [];
  return {
    delivered,
    deliver: (delivery: NativePluginHistoryUpdateDelivery) => {
      delivered.push(delivery);
    },
  };
}

function expectCode(code: string) {
  return (error: unknown): boolean => {
    assert.equal((error as { code?: string } | undefined)?.code, code);
    return true;
  };
}

function expectDispatchError(code: NativePluginHistoryDispatchErrorCode) {
  return (error: unknown): boolean => {
    assert.ok(error instanceof NativePluginHistoryDispatchError, String(error));
    assert.equal(error.code, code);
    return true;
  };
}

function publisherFor(host: Host, active: ReturnType<typeof activeSet>) {
  return new NativePluginHistoryUpdatePublisher({
    authority: host.authority,
    activeSession: active.activeSession,
  });
}

// ---- 只有序号的交付 ----

test("an active session publishes revisions-only invalidations to its subscription", () => {
  const host = createHost();
  const publisher = publisherFor(host, activeSet());
  const sink = recorder();
  const lease = publisher.subscribe({ binding: issue(host), deliver: sink.deliver });
  assert.ok(lease);

  assert.equal(lease.revision, 0);
  assert.equal(lease.requery, false);
  assert.equal(lease.closed, false);

  assert.equal(publisher.publish(SESSION_ID), true);
  assert.deepEqual(sink.delivered, [{ sequence: 1, revision: 1 }]);
  // 交付参数只有两个数字；订阅对象不暴露会话、绑定或工作区。
  assert.deepEqual(Object.keys(sink.delivered[0] ?? {}).sort(), ["revision", "sequence"]);
  for (const field of ["sessionId", "workspaceKey", "bindingId", "pluginId", "attachmentId"]) {
    assert.equal(Object.hasOwn(lease, field), false, field);
  }

  assert.equal(lease.ack(1), true);
  assert.equal(publisher.publish(SESSION_ID), true);
  assert.deepEqual(sink.delivered, [
    { sequence: 1, revision: 1 },
    { sequence: 2, revision: 2 },
  ]);
  assert.equal(lease.revision, 2);
  lease.release();
});

test("another session's committed change is not delivered", () => {
  const host = createHost();
  const active = activeSet([
    [SESSION_ID, WORKSPACE],
    [OTHER_SESSION_ID, WORKSPACE],
  ]);
  const publisher = publisherFor(host, active);
  const sink = recorder();
  const lease = publisher.subscribe({ binding: issue(host), deliver: sink.deliver });
  assert.ok(lease);

  assert.equal(publisher.publish(OTHER_SESSION_ID), true);
  assert.deepEqual(sink.delivered, []);
  assert.equal(lease.revision, 0);
  assert.equal(publisher.revision(OTHER_SESSION_ID), 1);
  assert.equal(publisher.revision(SESSION_ID), 0);
});

// ---- 冷会话 ----

test("cold sessions get no lease and never touch the authority", () => {
  const host = createHost();
  const publisher = publisherFor(host, activeSet());
  const recorded = recordingAuthority(host.authority);
  const cold = new NativePluginHistoryUpdatePublisher({
    authority: recorded.port,
    activeSession: activeSet([]).activeSession,
  });

  assert.equal(
    cold.subscribe({ binding: issue(host), deliver: () => assert.fail("cold must not deliver") }),
    undefined,
  );
  // 冷会话连授权端口都不碰：没有租约、不读存储、不启动 Agent。
  assert.deepEqual(recorded.calls, []);
  assert.equal(cold.publish(SESSION_ID), false);
  assert.equal(cold.revision(SESSION_ID), 0);
  // 同一条订阅在活会话上仍然成立，证明冷路径没有副作用。
  const sink = recorder();
  assert.ok(publisher.subscribe({ binding: issue(host), deliver: sink.deliver }));
});

test("a session that stops being active closes its subscription on the next change", () => {
  const host = createHost();
  const active = activeSet();
  const publisher = publisherFor(host, active);
  const sink = recorder();
  const lease = publisher.subscribe({ binding: issue(host), deliver: sink.deliver });
  assert.ok(lease);

  active.remove(SESSION_ID);
  // 没有显式 close：下一次变化发现会话已冷，序号空间结束且不交付。
  assert.equal(publisher.publish(SESSION_ID), false);
  assert.equal(lease.closed, true);
  assert.deepEqual(sink.delivered, []);
  assert.equal(publisher.revision(SESSION_ID), 0);
});

// ---- 背压 ----

test("one in-flight frame plus one latest pending revision", () => {
  const host = createHost();
  const publisher = publisherFor(host, activeSet());
  const sink = recorder();
  const lease = publisher.subscribe({ binding: issue(host), deliver: sink.deliver });
  assert.ok(lease);

  assert.equal(publisher.publish(SESSION_ID), true);
  assert.equal(publisher.publish(SESSION_ID), true);
  assert.equal(publisher.publish(SESSION_ID), true);
  // 在途未 ACK：后续两格只保留最新一格（合并），不排队。
  assert.deepEqual(sink.delivered, [{ sequence: 1, revision: 1 }]);

  assert.equal(lease.ack(2), false, "an unknown sequence must not release the slot");
  assert.deepEqual(sink.delivered, [{ sequence: 1, revision: 1 }]);
  assert.equal(lease.ack(1), true);
  assert.deepEqual(sink.delivered, [
    { sequence: 1, revision: 1 },
    { sequence: 2, revision: 3 },
  ]);
  assert.equal(lease.ack(1), false, "a repeated ack must not release the slot");
  assert.equal(lease.ack(2), true);
  assert.equal(publisher.publish(SESSION_ID), true);
  assert.deepEqual(sink.delivered[sink.delivered.length - 1], { sequence: 3, revision: 4 });
});

test("a failing delivery closes only its own subscription", () => {
  const host = createHost();
  const publisher = publisherFor(host, activeSet());
  const healthy = recorder();
  const broken = publisher.subscribe({
    binding: issue(host, { attachmentId: "attachment-broken" }),
    deliver: () => {
      throw new Error("receiver is gone");
    },
  });
  const lease = publisher.subscribe({ binding: issue(host), deliver: healthy.deliver });
  assert.ok(broken);
  assert.ok(lease);

  assert.equal(publisher.publish(SESSION_ID), true);
  assert.equal(broken.closed, true);
  assert.deepEqual(healthy.delivered, [{ sequence: 1, revision: 1 }]);
});

test("a receiver that answers false closes only its own subscription", () => {
  const host = createHost();
  const publisher = publisherFor(host, activeSet());
  // 返回 `false` 与抛错等价：接收端自报不可用，只结束它自己这一份。
  const refusing = publisher.subscribe({
    binding: issue(host, { attachmentId: "attachment-refusing", kind: "mobile" }),
    deliver: () => false,
  });
  const sink = recorder();
  const lease = publisher.subscribe({ binding: issue(host), deliver: sink.deliver });
  assert.ok(refusing);
  assert.ok(lease);

  assert.equal(publisher.publish(SESSION_ID), true);
  assert.equal(refusing.closed, true);
  assert.deepEqual(sink.delivered, [{ sequence: 1, revision: 1 }]);

  // 关闭的订阅不再推进序号，ACK 也不再成立。
  const frozen = refusing.revision;
  assert.equal(publisher.publish(SESSION_ID), true);
  assert.equal(refusing.revision, frozen);
  assert.equal(refusing.ack(2), false);
  assert.equal(lease.ack(1), true);
});

// ---- 重连与断档：重新查询 ----

test("a reconnect after missed changes requires a requery instead of a replay", () => {
  const host = createHost();
  const publisher = publisherFor(host, activeSet());
  const binding = issue(host, { kind: "mobile" });
  const first = recorder();
  const lease = publisher.subscribe({ binding, deliver: first.deliver });
  assert.ok(lease);

  publisher.publish(SESSION_ID);
  assert.equal(lease.ack(1), true);
  lease.release();
  publisher.publish(SESSION_ID);
  publisher.publish(SESSION_ID);

  const reconnected = recorder();
  const resumed = publisher.subscribe({
    binding,
    deliver: reconnected.deliver,
    observedRevision: 1,
  });
  assert.ok(resumed);
  assert.equal(resumed.requery, true);
  assert.equal(resumed.revision, 3);
  // 没有重放：错过的格不补发，调用方先重新查询。
  assert.deepEqual(reconnected.delivered, []);

  assert.equal(publisher.publish(SESSION_ID), true);
  assert.deepEqual(reconnected.delivered, [{ sequence: 1, revision: 4 }]);
  assert.equal(resumed.revision, 4);
});

test("an up-to-date observed revision continues without a requery", () => {
  const host = createHost();
  const publisher = publisherFor(host, activeSet());
  const binding = issue(host, { kind: "mobile" });
  publisher.publish(SESSION_ID);
  publisher.publish(SESSION_ID);

  const sink = recorder();
  const lease = publisher.subscribe({ binding, deliver: sink.deliver, observedRevision: 2 });
  assert.ok(lease);
  assert.equal(lease.requery, false);
  assert.equal(lease.revision, 2);
  publisher.publish(SESSION_ID);
  assert.deepEqual(sink.delivered, [{ sequence: 1, revision: 3 }]);
});

test("a web reconnect on an unchanged session does not require a requery", () => {
  const host = createHost();
  const publisher = publisherFor(host, activeSet());
  const binding = issue(host, { kind: "mobile" });

  // 会话还没有任何已提交变化：回填 `0` 就是「没错过」，不因为此值而要求重新查询。
  const first = recorder();
  const initial = publisher.subscribe({
    binding,
    deliver: first.deliver,
    observedRevision: 0,
  });
  assert.ok(initial);
  assert.equal(initial.requery, false);
  assert.equal(initial.revision, 0);
  initial.release();

  const sink = recorder();
  const resumed = publisher.subscribe({ binding, deliver: sink.deliver, observedRevision: 0 });
  assert.ok(resumed);
  assert.equal(resumed.requery, false);
  assert.equal(resumed.revision, 0);
  assert.equal(publisher.publish(SESSION_ID), true);
  assert.deepEqual(sink.delivered, [{ sequence: 1, revision: 1 }]);
});

test("an untrustworthy observed revision is treated as a gap", () => {
  const host = createHost();
  const publisher = publisherFor(host, activeSet());
  const binding = issue(host, { kind: "mobile" });
  publisher.publish(SESSION_ID);
  for (const observedRevision of [-1, 1.5, 0, Number.MAX_SAFE_INTEGER, 9]) {
    const lease = publisher.subscribe({ binding, deliver: () => undefined, observedRevision });
    assert.ok(lease);
    assert.equal(lease.requery, true, String(observedRevision));
    lease.release();
  }
});

test("both delivery profiles converge on the same terminal revision", () => {
  const host = createHost();
  const publisher = publisherFor(host, activeSet());
  const desktop = issue(host, { attachmentId: "attachment-desktop", kind: "desktop" });
  const mobile = issue(host, { attachmentId: "attachment-mobile", kind: "mobile" });

  const desktopSink = recorder();
  const desktopLease = publisher.subscribe({ binding: desktop, deliver: desktopSink.deliver });
  const mobileSink = recorder();
  const mobileLease = publisher.subscribe({ binding: mobile, deliver: mobileSink.deliver });
  assert.ok(desktopLease);
  assert.ok(mobileLease);

  // 第一格两条链路都看到；手机随后断线。
  assert.equal(publisher.publish(SESSION_ID), true);
  assert.equal(desktopLease.ack(1), true);
  assert.equal(mobileLease.ack(1), true);
  const seenBeforeReconnect = mobileLease.revision;
  mobileLease.release();

  // 断开期间发生两次变化：桌面连续收到（合并成一格），手机只看得到断档。
  assert.equal(publisher.publish(SESSION_ID), true);
  assert.equal(publisher.publish(SESSION_ID), true);
  assert.equal(desktopLease.ack(2), true);
  assert.equal(desktopLease.ack(3), true);
  assert.equal(desktopLease.revision, 3);

  // 手机重连：回填序号只换到「先重新查询」，不拼接错过的格。
  mobileSink.delivered.length = 0;
  const resumed = publisher.subscribe({
    binding: mobile,
    deliver: mobileSink.deliver,
    observedRevision: seenBeforeReconnect,
  });
  assert.ok(resumed);
  assert.equal(resumed.requery, true);
  assert.deepEqual(mobileSink.delivered, []);

  // 重新查询之后两条链路停在同一个序号上，后续交付也一致。
  assert.equal(resumed.revision, desktopLease.revision);
  assert.equal(resumed.revision, publisher.revision(SESSION_ID));
  assert.equal(publisher.publish(SESSION_ID), true);
  assert.equal(desktopLease.ack(4), true);
  assert.equal(resumed.ack(1), true);
  assert.deepEqual(
    [desktopLease.revision, resumed.revision],
    [publisher.revision(SESSION_ID), publisher.revision(SESSION_ID)],
  );
});

// ---- 撤权、换代与门禁 ----

test("a revoked grant closes the subscription without delivering", () => {
  const host = createHost();
  const publisher = publisherFor(host, activeSet());
  const sink = recorder();
  const lease = publisher.subscribe({ binding: issue(host), deliver: sink.deliver });
  assert.ok(lease);

  host.state.current = grants({ ui: [], uiEpoch: 4 });
  publisher.publish(SESSION_ID);
  assert.equal(lease.closed, true);
  assert.deepEqual(sink.delivered, []);
});

test("revocation after an in-flight frame drops the pending delivery", () => {
  const host = createHost();
  const publisher = publisherFor(host, activeSet());
  const sink = recorder();
  const lease = publisher.subscribe({ binding: issue(host), deliver: sink.deliver });
  assert.ok(lease);

  assert.equal(publisher.publish(SESSION_ID), true);
  assert.equal(publisher.publish(SESSION_ID), true);
  // 第二格没有交付：它在等待第一格的 ACK。
  assert.deepEqual(sink.delivered, [{ sequence: 1, revision: 1 }]);

  // 在途帧已交付之后才撤权：ACK 带出的待发那一格先复核，复核失败即关闭且不交付。
  host.state.current = grants({ ui: [], uiEpoch: 4 });
  assert.equal(lease.ack(1), true);
  assert.equal(lease.closed, true);
  assert.deepEqual(sink.delivered, [{ sequence: 1, revision: 1 }]);
  assert.equal(lease.ack(2), false);
});

test("a revoked grant at subscribe time is refused before any lease exists", () => {
  const host = createHost();
  const publisher = publisherFor(host, activeSet());
  const binding = issue(host);
  host.state.current = grants({ ui: [], uiEpoch: 4 });

  assert.throws(
    () => publisher.subscribe({ binding, deliver: () => assert.fail("must not deliver") }),
    expectCode("plugin_authority_revoked"),
  );
});

test("an attachment generation change closes the subscription", () => {
  const host = createHost();
  const publisher = publisherFor(host, activeSet());
  const sink = recorder();
  const lease = publisher.subscribe({ binding: issue(host), deliver: sink.deliver });
  assert.ok(lease);

  // 同一连接重连换代：旧绑定的附件不再是当前代次。
  host.authority.attachClient({
    attachmentId: "attachment-1",
    kind: "desktop",
    profile: "desktop-continuous",
    workspaceKey: WORKSPACE,
  });
  publisher.publish(SESSION_ID);
  assert.equal(lease.closed, true);
  assert.deepEqual(sink.delivered, []);
});

test("desktop reconnect on a new attachment generation restarts the sequence at one", () => {
  const host = createHost();
  const publisher = publisherFor(host, activeSet());
  const stale = recorder();
  const closed = publisher.subscribe({
    binding: issue(host, { attachmentId: "attachment-desktop", kind: "desktop" }),
    deliver: stale.deliver,
  });
  assert.ok(closed);
  assert.equal(publisher.publish(SESSION_ID), true);
  assert.equal(closed.ack(1), true);
  assert.deepEqual(stale.delivered, [{ sequence: 1, revision: 1 }]);

  // 桌面连续链路：换代即旧附件失效，不续用旧订阅，也不把旧订阅的帧号带过来。
  const binding = issue(host, { attachmentId: "attachment-desktop", kind: "desktop" });
  assert.equal(publisher.publish(SESSION_ID), true);
  assert.equal(closed.closed, true);
  assert.deepEqual(stale.delivered, [{ sequence: 1, revision: 1 }]);

  // 新代次的重新订阅从当前序号续接：没有回填序号，所以不要求重新查询。
  const sink = recorder();
  const resumed = publisher.subscribe({ binding, deliver: sink.deliver });
  assert.ok(resumed);
  assert.equal(resumed.requery, false);
  assert.equal(resumed.revision, 2);
  assert.equal(publisher.publish(SESSION_ID), true);
  assert.deepEqual(sink.delivered, [{ sequence: 1, revision: 3 }]);

  // 新代次仍然一格在途 + 一格待发。
  assert.equal(publisher.publish(SESSION_ID), true);
  assert.deepEqual(sink.delivered, [{ sequence: 1, revision: 3 }]);
  assert.equal(resumed.ack(1), true);
  assert.deepEqual(sink.delivered[1], { sequence: 2, revision: 4 });
  assert.equal(resumed.revision, 4);
});

test("a binding for another capability or scope is refused", () => {
  const host = createHost();
  const publisher = publisherFor(host, activeSet());
  const binding = issue(host);

  assert.throws(
    () =>
      publisher.subscribe({
        binding: { ...binding, target: SESSION_LIST },
        deliver: () => undefined,
      }),
    expectDispatchError("history_capability_invalid"),
  );
  assert.throws(
    () =>
      publisher.subscribe({
        binding: { ...binding, scope: { kind: "workspace", workspaceKey: WORKSPACE } },
        deliver: () => undefined,
      }),
    expectDispatchError("history_scope_invalid"),
  );
  assert.throws(
    () =>
      publisher.subscribe({
        binding: { ...binding, scope: { ...SESSION_SCOPE, workspaceKey: "  " } },
        deliver: () => undefined,
      }),
    expectDispatchError("history_scope_invalid"),
  );
});

test("an active session in another workspace is refused before authorization", () => {
  const host = createHost();
  const active = activeSet([[SESSION_ID, OTHER_WORKSPACE]]);
  const recorded = recordingAuthority(host.authority);
  const publisher = new NativePluginHistoryUpdatePublisher({
    authority: recorded.port,
    activeSession: active.activeSession,
  });

  assert.throws(
    () => publisher.subscribe({ binding: issue(host), deliver: () => undefined }),
    expectDispatchError("history_workspace_mismatch"),
  );
  assert.deepEqual(recorded.calls, []);
});

// ---- 释放 ----

test("release, close and dispose are idempotent", () => {
  const host = createHost();
  const active = activeSet();
  const publisher = publisherFor(host, active);
  const sink = recorder();

  const released = publisher.subscribe({ binding: issue(host), deliver: sink.deliver });
  assert.ok(released);
  released.release();
  released.release();
  assert.equal(released.closed, true);
  publisher.publish(SESSION_ID);
  assert.deepEqual(sink.delivered, []);

  const closed = publisher.subscribe({
    binding: issue(host, { attachmentId: "attachment-2" }),
    deliver: sink.deliver,
  });
  assert.ok(closed);
  // 会话结束：序号空间与订阅一起结束；重复 close 幂等。
  active.remove(SESSION_ID);
  publisher.close(SESSION_ID);
  publisher.close(SESSION_ID);
  assert.equal(closed.closed, true);
  assert.equal(publisher.revision(SESSION_ID), 0);
  assert.equal(publisher.publish(SESSION_ID), false);

  active.add(SESSION_ID);
  const disposed = publisher.subscribe({
    binding: issue(host, { attachmentId: "attachment-3" }),
    deliver: sink.deliver,
  });
  assert.ok(disposed);
  publisher.dispose();
  assert.equal(disposed.closed, true);
  assert.equal(publisher.publish(SESSION_ID), false);
  assert.equal(
    publisher.subscribe({
      binding: issue(host, { attachmentId: "attachment-4" }),
      deliver: sink.deliver,
    }),
    undefined,
  );
});

test("closing a session drops the in-flight frame and the pending one", () => {
  const host = createHost();
  const active = activeSet();
  const publisher = publisherFor(host, active);
  const sink = recorder();
  const lease = publisher.subscribe({ binding: issue(host), deliver: sink.deliver });
  assert.ok(lease);

  assert.equal(publisher.publish(SESSION_ID), true);
  assert.equal(publisher.publish(SESSION_ID), true);
  assert.deepEqual(sink.delivered, [{ sequence: 1, revision: 1 }]);

  // 会话结束：在途与待发一起丢弃，不补发、不复活。
  active.remove(SESSION_ID);
  publisher.close(SESSION_ID);
  assert.equal(lease.closed, true);
  assert.equal(lease.ack(1), false);
  assert.deepEqual(sink.delivered, [{ sequence: 1, revision: 1 }]);
  assert.equal(publisher.revision(SESSION_ID), 0);
  assert.equal(publisher.publish(SESSION_ID), false);
});

test("a closed session's revision space restarts at zero when it becomes active again", () => {
  const host = createHost();
  const active = activeSet();
  const publisher = publisherFor(host, active);
  const binding = issue(host, { kind: "mobile" });
  const sink = recorder();
  const lease = publisher.subscribe({ binding, deliver: sink.deliver });
  assert.ok(lease);
  publisher.publish(SESSION_ID);
  publisher.publish(SESSION_ID);
  assert.equal(publisher.revision(SESSION_ID), 2);

  active.remove(SESSION_ID);
  publisher.close(SESSION_ID);
  active.add(SESSION_ID);

  // 旧序号属于上一次活会话：回填它会得到「先重新查询」。
  const rebound = publisher.subscribe({ binding, deliver: sink.deliver, observedRevision: 2 });
  assert.ok(rebound);
  assert.equal(rebound.requery, true);
  assert.equal(rebound.revision, 0);
});
