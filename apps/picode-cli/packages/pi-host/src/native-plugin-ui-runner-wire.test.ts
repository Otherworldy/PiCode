import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
  parsePluginUiRunnerChildFrame,
  parsePluginUiRunnerHostFrame,
  parsePluginUiRunnerHostSettingsEventAckFrame,
  parsePluginUiRunnerHostWorkspaceChangesEventAckFrame,
} from "@picode/contracts";

/**
 * runner 帧协议的纯校验：版本、字段白名单（自报身份/能力一律不存在）、
 * 序号与错误消息边界。这些判定同时给宿主和作者使用，是拒绝越界输入的唯一入口。
 */

function problemOf(parse: () => { frame?: unknown; problem?: string }): string {
  const result = parse();
  assert.equal(result.frame, undefined);
  assert.ok(result.problem, "expected a protocol problem");
  return result.problem;
}

describe("runner host frames", () => {
  it("accepts the declared frame types and rejects nothing else", () => {
    const call = parsePluginUiRunnerHostFrame({
      action: "refresh",
      id: "call:1",
      input: { tab: "status" },
      type: "call",
      version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
    });
    assert.deepEqual(call.frame, {
      action: "refresh",
      id: "call:1",
      input: { tab: "status" },
      type: "call",
      version: 1,
    });
    for (const frame of [
      { id: "call:1", type: "cancel", version: 1 },
      { event: "session.status.changed", id: "event:1", type: "subscribe", version: 1 },
      { id: "event:1", type: "unsubscribe", version: 1 },
      { type: "shutdown", version: 1 },
    ]) {
      assert.equal(parsePluginUiRunnerHostFrame(frame).frame?.type, frame.type);
    }
    assert.equal(
      problemOf(() =>
        parsePluginUiRunnerHostFrame({ id: "call:1", type: "invoke", version: 1 }),
      ).includes("unexpected frame type"),
      true,
    );
    assert.equal(
      problemOf(() =>
        parsePluginUiRunnerHostFrame({ id: "call:1", type: "call", action: "x", version: 2 }),
      ).includes("unsupported protocol version"),
      true,
    );
  });

  it("rejects ids, action names and event names outside the bounded charset", () => {
    problemOf(() => parsePluginUiRunnerHostFrame({ id: "../../etc", type: "cancel", version: 1 }));
    problemOf(() =>
      parsePluginUiRunnerHostFrame({
        action: "bad action",
        id: "call:1",
        type: "call",
        version: 1,
      }),
    );
    problemOf(() =>
      parsePluginUiRunnerHostFrame({
        event: "session status.changed",
        id: "event:1",
        type: "subscribe",
        version: 1,
      }),
    );
  });
});

describe("runner child frames", () => {
  it("round-trips the bounded host-read request and rejects self-reported routing", () => {
    const request = { type: "hostRead", id: "call:1", version: 1, sequence: 1, capability: "session.read", input: { op: "overview" } };
    assert.deepEqual(parsePluginUiRunnerChildFrame(request).frame, request);
    problemOf(() => parsePluginUiRunnerChildFrame({ ...request, sessionId: "self-reported" }));
    problemOf(() => parsePluginUiRunnerChildFrame({ ...request, sequence: 0 }));
    const reply = { type: "hostReadResult", id: "call:1", version: 1, sequence: 1, status: "ok", output: { total: 1 } };
    assert.deepEqual(parsePluginUiRunnerHostFrame(reply).frame, reply);
    problemOf(() => parsePluginUiRunnerHostFrame({ ...reply, status: "denied" }));
  });
  it("accepts ready, result, error and event frames", () => {
    assert.deepEqual(parsePluginUiRunnerChildFrame({ type: "ready", version: 1 }).frame, {
      type: "ready",
      version: 1,
    });
    assert.deepEqual(
      parsePluginUiRunnerChildFrame({
        id: "call:1",
        output: { ok: true },
        type: "result",
        version: 1,
      }).frame,
      { id: "call:1", output: { ok: true }, type: "result", version: 1 },
    );
    assert.deepEqual(
      parsePluginUiRunnerChildFrame({
        code: "plugin_timeout",
        id: "call:1",
        message: "try again",
        retryable: true,
        type: "error",
        version: 1,
      }).frame,
      {
        code: "plugin_timeout",
        id: "call:1",
        message: "try again",
        retryable: true,
        type: "error",
        version: 1,
      },
    );
    assert.deepEqual(
      parsePluginUiRunnerChildFrame({
        id: "event:1",
        payload: { count: 1 },
        sequence: 3,
        type: "event",
        version: 1,
      }).frame,
      { id: "event:1", payload: { count: 1 }, sequence: 3, type: "event", version: 1 },
    );
  });

  it("rejects author-supplied principal, scope and capability fields", () => {
    for (const extra of [
      { capability: "session.input" },
      { pluginId: "other@inline" },
      { scope: { kind: "app" } },
      { workspaceKey: "another-workspace" },
    ]) {
      const problem = problemOf(() =>
        parsePluginUiRunnerChildFrame({ id: "call:1", type: "result", version: 1, ...extra }),
      );
      assert.match(problem, /unknown field/);
    }
  });

  it("bounds sequences, error codes and error messages", () => {
    problemOf(() =>
      parsePluginUiRunnerChildFrame({ id: "event:1", sequence: 0, type: "event", version: 1 }),
    );
    problemOf(() =>
      parsePluginUiRunnerChildFrame({ id: "event:1", sequence: 1.5, type: "event", version: 1 }),
    );
    problemOf(() =>
      parsePluginUiRunnerChildFrame({
        code: "Plugin Failed",
        id: "call:1",
        message: "x",
        type: "error",
        version: 1,
      }),
    );
    problemOf(() =>
      parsePluginUiRunnerChildFrame({
        code: "plugin_failed",
        id: "call:1",
        message: "x".repeat(2_001),
        type: "error",
        version: 1,
      }),
    );
  });
});

describe("runner settings event frames", () => {
  it("only advertises the handshake on literal true and keeps the legacy ready frame", () => {
    const legacy = parsePluginUiRunnerChildFrame({ type: "ready", version: 1 }).frame;
    assert.deepEqual(legacy, { type: "ready", version: 1 });
    assert.equal(Object.hasOwn(legacy as object, "hostSettingsEvents"), false);
    assert.deepEqual(
      parsePluginUiRunnerChildFrame({ hostSettingsEvents: true, type: "ready", version: 1 }).frame,
      { hostSettingsEvents: true, type: "ready", version: 1 },
    );
    for (const hostSettingsEvents of [false, 1, "true", null]) {
      problemOf(() =>
        parsePluginUiRunnerChildFrame({ hostSettingsEvents, type: "ready", version: 1 }),
      );
    }
  });

  it("pairs hostSettingsEvent with hostSettingsEventAck without carrying payloads or identity", () => {
    const event = {
      id: "event:1",
      payload: { changed: ["appearance.theme"], contractVersion: 1, revision: 3 },
      sequence: 4,
      type: "hostSettingsEvent",
      version: 1,
    };
    assert.deepEqual(parsePluginUiRunnerHostFrame(event).frame, event);
    const ack = { id: "event:1", sequence: 4, type: "hostSettingsEventAck", version: 1 };
    assert.deepEqual(parsePluginUiRunnerHostSettingsEventAckFrame(ack).frame, ack);
    for (const extra of [{ payload: {} }, { pluginId: "other@inline" }, { applied: true }]) {
      assert.match(
        problemOf(() => parsePluginUiRunnerHostSettingsEventAckFrame({ ...ack, ...extra })),
        /unknown field/,
      );
    }
  });

  it("requires a JSON encodable payload and leaves acks out of the legacy child dispatch", () => {
    const event = { id: "event:1", sequence: 1, type: "hostSettingsEvent", version: 1 };
    assert.match(
      problemOf(() => parsePluginUiRunnerHostFrame(event)),
      /payload/,
    );
    for (const payload of [undefined, () => undefined, 1n]) {
      assert.match(
        problemOf(() => parsePluginUiRunnerHostFrame({ ...event, payload })),
        /payload/,
      );
    }
    assert.match(
      problemOf(() =>
        parsePluginUiRunnerChildFrame({
          id: "event:1",
          sequence: 1,
          type: "hostSettingsEventAck",
          version: 1,
        }),
      ),
      /unexpected frame type/,
    );
  });
});

describe("runner workspace changes frames", () => {
  it("advertises the channel on literal true without touching the legacy ready frame", () => {
    const legacy = parsePluginUiRunnerChildFrame({ type: "ready", version: 1 }).frame;
    assert.deepEqual(legacy, { type: "ready", version: 1 });
    assert.equal(Object.hasOwn(legacy as object, "hostWorkspaceChangesEvents"), false);
    assert.deepEqual(
      parsePluginUiRunnerChildFrame({ hostWorkspaceChangesEvents: true, type: "ready", version: 1 })
        .frame,
      { hostWorkspaceChangesEvents: true, type: "ready", version: 1 },
    );
    for (const hostWorkspaceChangesEvents of [false, 1, "true", null]) {
      problemOf(() =>
        parsePluginUiRunnerChildFrame({ hostWorkspaceChangesEvents, type: "ready", version: 1 }),
      );
    }
  });

  it("pairs a strict revision payload with its acknowledgment", () => {
    const event = {
      id: "changes:1",
      payload: { revision: 7 },
      sequence: 2,
      type: "hostWorkspaceChangesEvent",
      version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
    };
    assert.deepEqual(parsePluginUiRunnerHostFrame(event).frame, event);
    const ack = { id: "changes:1", sequence: 2, type: "hostWorkspaceChangesEventAck", version: 1 };
    assert.deepEqual(parsePluginUiRunnerHostWorkspaceChangesEventAckFrame(ack).frame, ack);
    for (const extra of [{ payload: {} }, { pluginId: "other@inline" }, { applied: true }]) {
      assert.match(
        problemOf(() =>
          parsePluginUiRunnerHostWorkspaceChangesEventAckFrame({ ...ack, ...extra }),
        ),
        /unknown field/,
      );
    }
  });

  it("rejects payloads that are not exactly a positive revision", () => {
    const event = { id: "changes:1", sequence: 1, type: "hostWorkspaceChangesEvent", version: 1 };
    assert.match(problemOf(() => parsePluginUiRunnerHostFrame(event)), /payload/);
    for (const payload of [
      undefined,
      null,
      {},
      { revision: 0 },
      { revision: 1.5 },
      { revision: 7, paths: ["a.ts"] },
    ]) {
      assert.match(
        problemOf(() => parsePluginUiRunnerHostFrame({ ...event, payload })),
        /payload|revision/u,
      );
    }
  });

  it("keeps the new acknowledgment out of the legacy child dispatch", () => {
    assert.match(
      problemOf(() =>
        parsePluginUiRunnerChildFrame({
          id: "changes:1",
          sequence: 1,
          type: "hostWorkspaceChangesEventAck",
          version: 1,
        }),
      ),
      /unexpected frame type/,
    );
  });
});
