import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
  parsePluginUiRunnerChildFrame,
  parsePluginUiRunnerHostFrame,
  parsePluginUiRunnerHostPluginSettingsChangesEventAckFrame,
  parsePluginUiRunnerHostSessionHistoryEventAckFrame,
  parsePluginUiRunnerHostSettingsEventAckFrame,
  parsePluginUiRunnerHostWorkspaceChangesEventAckFrame,
} from "./runner-wire.js";

/**
 * 宿主设置事件帧（task 4.2 wire-only）：`ready` 的可选通告、Host→runner 的
 * `hostSettingsEvent`、runner→Host 的 `hostSettingsEventAck`。帧层只认字段集合、
 * id/sequence 边界与 payload 的 JSON 可编码性；payload 语义属于 `@picode/shared`。
 */

function problemOf(parse: () => { frame?: unknown; problem?: string }): string {
  const result = parse();
  assert.equal(result.frame, undefined);
  assert.ok(result.problem, "expected a protocol problem");
  return result.problem;
}

function hostSettingsEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: "event:1",
    payload: { changed: ["appearance.theme"], contractVersion: 1, revision: 3 },
    sequence: 4,
    type: "hostSettingsEvent",
    version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
    ...overrides,
  };
}

function hostSettingsEventAck(overrides: Record<string, unknown> = {}) {
  return {
    id: "event:1",
    sequence: 4,
    type: "hostSettingsEventAck",
    version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
    ...overrides,
  };
}

describe("runner settings handshake", () => {
  it("keeps the legacy ready frame byte-identical when the field is absent", () => {
    const parsed = parsePluginUiRunnerChildFrame({
      type: "ready",
      version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
    });
    assert.deepEqual(parsed.frame, { type: "ready", version: 1 });
    assert.equal(Object.hasOwn(parsed.frame as object, "hostSettingsEvents"), false);
  });

  it("accepts the optional opt-in and rejects anything but literal true", () => {
    assert.deepEqual(
      parsePluginUiRunnerChildFrame({
        hostSettingsEvents: true,
        type: "ready",
        version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
      }).frame,
      { hostSettingsEvents: true, type: "ready", version: 1 },
    );
    for (const hostSettingsEvents of [false, 1, 0, "true", null]) {
      problemOf(() =>
        parsePluginUiRunnerChildFrame({
          hostSettingsEvents,
          type: "ready",
          version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
        }),
      );
    }
  });

  it("still rejects unknown fields on ready", () => {
    problemOf(() =>
      parsePluginUiRunnerChildFrame({
        hostSettingsEvent: true,
        type: "ready",
        version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
      }),
    );
  });
});

describe("host settings event frames", () => {
  it("round-trips a host-owned subscription id and sequence", () => {
    assert.deepEqual(parsePluginUiRunnerHostFrame(hostSettingsEvent()).frame, hostSettingsEvent());
  });

  it("keeps the payload opaque to the framing layer", () => {
    for (const payload of [null, { nested: [{ value: 1 }] }, "app.settings.changed"]) {
      assert.deepEqual(parsePluginUiRunnerHostFrame(hostSettingsEvent({ payload })).frame, {
        ...hostSettingsEvent({ payload }),
      });
    }
  });

  it("requires a payload that JSON can encode", () => {
    const { payload: _omitted, ...withoutPayload } = hostSettingsEvent();
    assert.match(
      problemOf(() => parsePluginUiRunnerHostFrame(withoutPayload)),
      /payload/,
    );
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    for (const payload of [undefined, () => undefined, 1n, circular]) {
      assert.match(
        problemOf(() => parsePluginUiRunnerHostFrame(hostSettingsEvent({ payload }))),
        /payload/,
      );
    }
  });

  it("bounds the id and keeps the sequence a positive safe integer", () => {
    for (const id of ["", "../../etc", "event 1", "a".repeat(65)]) {
      problemOf(() => parsePluginUiRunnerHostFrame(hostSettingsEvent({ id })));
    }
    for (const sequence of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "1"]) {
      problemOf(() => parsePluginUiRunnerHostFrame(hostSettingsEvent({ sequence })));
    }
  });

  it("rejects self-reported routing and a second event channel", () => {
    for (const extra of [
      { pluginId: "other@inline" },
      { applied: true },
      { event: "app.settings.changed" },
      { scope: { kind: "app" } },
    ]) {
      assert.match(
        problemOf(() => parsePluginUiRunnerHostFrame(hostSettingsEvent(extra))),
        /unknown field/,
      );
    }
    problemOf(() =>
      parsePluginUiRunnerHostFrame(
        hostSettingsEvent({ version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION + 1 }),
      ),
    );
  });
});

describe("settings event acks", () => {
  it("round-trips the exact (id, sequence) pairing", () => {
    assert.deepEqual(
      parsePluginUiRunnerHostSettingsEventAckFrame(hostSettingsEventAck()).frame,
      hostSettingsEventAck(),
    );
  });

  it("rejects payloads and identity claims", () => {
    for (const extra of [
      { payload: { changed: [] } },
      { pluginId: "other@inline" },
      { applied: true },
      { scope: { kind: "app" } },
      { sessionId: "self-reported" },
    ]) {
      assert.match(
        problemOf(() => parsePluginUiRunnerHostSettingsEventAckFrame(hostSettingsEventAck(extra))),
        /unknown field/,
      );
    }
  });

  it("requires every field with Object.hasOwn", () => {
    const { id: _id, ...withoutId } = hostSettingsEventAck();
    const { sequence: _sequence, ...withoutSequence } = hostSettingsEventAck();
    for (const frame of [withoutId, withoutSequence]) {
      problemOf(() => parsePluginUiRunnerHostSettingsEventAckFrame(frame));
    }
    problemOf(() =>
      parsePluginUiRunnerHostSettingsEventAckFrame(
        Object.create(hostSettingsEventAck()) as Record<string, unknown>,
      ),
    );
    for (const id of ["", "../../etc", "a".repeat(65)]) {
      problemOf(() => parsePluginUiRunnerHostSettingsEventAckFrame(hostSettingsEventAck({ id })));
    }
    for (const sequence of [0, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      problemOf(() =>
        parsePluginUiRunnerHostSettingsEventAckFrame(hostSettingsEventAck({ sequence })),
      );
    }
  });

  it("only accepts its own type and protocol version", () => {
    problemOf(() =>
      parsePluginUiRunnerHostSettingsEventAckFrame(hostSettingsEventAck({ type: "event" })),
    );
    problemOf(() =>
      parsePluginUiRunnerHostSettingsEventAckFrame(
        hostSettingsEventAck({ version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION + 1 }),
      ),
    );
  });

  it("stays outside the legacy child frame dispatch", () => {
    assert.match(
      problemOf(() => parsePluginUiRunnerChildFrame(hostSettingsEventAck())),
      /unexpected frame type/,
    );
  });
});

function hostWorkspaceChangesEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: "changes:1",
    payload: { revision: 7 },
    sequence: 2,
    type: "hostWorkspaceChangesEvent",
    version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
    ...overrides,
  };
}

function hostWorkspaceChangesEventAck(overrides: Record<string, unknown> = {}) {
  return {
    id: "changes:1",
    sequence: 2,
    type: "hostWorkspaceChangesEventAck",
    version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
    ...overrides,
  };
}

describe("runner workspace changes handshake", () => {
  it("keeps the legacy ready frame and accepts the additive opt-in", () => {
    const legacy = parsePluginUiRunnerChildFrame({
      type: "ready",
      version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
    });
    assert.deepEqual(legacy.frame, { type: "ready", version: 1 });
    assert.equal(Object.hasOwn(legacy.frame as object, "hostWorkspaceChangesEvents"), false);
    assert.deepEqual(
      parsePluginUiRunnerChildFrame({
        hostWorkspaceChangesEvents: true,
        type: "ready",
        version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
      }).frame,
      { hostWorkspaceChangesEvents: true, type: "ready", version: 1 },
    );
  });

  it("keeps both opt-ins independent of each other", () => {
    assert.deepEqual(
      parsePluginUiRunnerChildFrame({
        hostSettingsEvents: true,
        hostWorkspaceChangesEvents: true,
        type: "ready",
        version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
      }).frame,
      { hostSettingsEvents: true, hostWorkspaceChangesEvents: true, type: "ready", version: 1 },
    );
  });

  it("rejects anything but literal true on the new flag", () => {
    for (const hostWorkspaceChangesEvents of [false, 1, 0, "true", null]) {
      problemOf(() =>
        parsePluginUiRunnerChildFrame({
          hostWorkspaceChangesEvents,
          type: "ready",
          version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
        }),
      );
    }
    problemOf(() =>
      parsePluginUiRunnerChildFrame({
        hostWorkspaceChangesEvent: true,
        type: "ready",
        version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
      }),
    );
  });
});

describe("host workspace changes event frames", () => {
  it("round-trips the strict revision payload", () => {
    assert.deepEqual(
      parsePluginUiRunnerHostFrame(hostWorkspaceChangesEvent()).frame,
      hostWorkspaceChangesEvent(),
    );
  });

  it("rejects any payload that is not exactly a positive revision", () => {
    const { payload: _omitted, ...withoutPayload } = hostWorkspaceChangesEvent();
    assert.match(problemOf(() => parsePluginUiRunnerHostFrame(withoutPayload)), /payload/);
    for (const payload of [
      undefined,
      null,
      7,
      "7",
      [],
      {},
      { revision: 0 },
      { revision: -1 },
      { revision: 1.5 },
      { revision: "7" },
      { revision: null },
      { revision: Number.MAX_SAFE_INTEGER + 1 },
      { revision: 7, workspacePath: "D:/code/repo" },
      { paths: [], revision: 7 },
    ]) {
      assert.ok(
        problemOf(() => parsePluginUiRunnerHostFrame(hostWorkspaceChangesEvent({ payload }))),
      );
    }
  });

  it("bounds the id and keeps the sequence a positive safe integer", () => {
    for (const id of ["", "../../etc", "changes 1", "a".repeat(65)]) {
      problemOf(() => parsePluginUiRunnerHostFrame(hostWorkspaceChangesEvent({ id })));
    }
    for (const sequence of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "1"]) {
      problemOf(() => parsePluginUiRunnerHostFrame(hostWorkspaceChangesEvent({ sequence })));
    }
  });

  it("rejects self-reported routing and a second event channel", () => {
    for (const extra of [
      { pluginId: "other@inline" },
      { applied: true },
      { event: "workspace.changed" },
      { workspaceKey: "workspace-1" },
      { scope: { kind: "workspace" } },
    ]) {
      assert.match(
        problemOf(() => parsePluginUiRunnerHostFrame(hostWorkspaceChangesEvent(extra))),
        /unknown field/,
      );
    }
    problemOf(() =>
      parsePluginUiRunnerHostFrame(
        hostWorkspaceChangesEvent({ version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION + 1 }),
      ),
    );
  });
});

describe("workspace changes event acks", () => {
  it("round-trips the exact (id, sequence) pairing", () => {
    assert.deepEqual(
      parsePluginUiRunnerHostWorkspaceChangesEventAckFrame(hostWorkspaceChangesEventAck()).frame,
      hostWorkspaceChangesEventAck(),
    );
  });

  it("rejects payloads, identity claims and missing fields", () => {
    for (const extra of [
      { payload: { revision: 7 } },
      { pluginId: "other@inline" },
      { applied: true },
      { workspaceKey: "workspace-1" },
    ]) {
      assert.match(
        problemOf(() =>
          parsePluginUiRunnerHostWorkspaceChangesEventAckFrame({
            ...hostWorkspaceChangesEventAck(),
            ...extra,
          }),
        ),
        /unknown field/,
      );
    }
    const { id: _id, ...withoutId } = hostWorkspaceChangesEventAck();
    const { sequence: _sequence, ...withoutSequence } = hostWorkspaceChangesEventAck();
    for (const frame of [withoutId, withoutSequence]) {
      problemOf(() => parsePluginUiRunnerHostWorkspaceChangesEventAckFrame(frame));
    }
    problemOf(() =>
      parsePluginUiRunnerHostWorkspaceChangesEventAckFrame(
        Object.create(hostWorkspaceChangesEventAck()) as Record<string, unknown>,
      ),
    );
    for (const sequence of [0, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      problemOf(() =>
        parsePluginUiRunnerHostWorkspaceChangesEventAckFrame(
          hostWorkspaceChangesEventAck({ sequence }),
        ),
      );
    }
  });

  it("only accepts its own type and protocol version", () => {
    problemOf(() =>
      parsePluginUiRunnerHostWorkspaceChangesEventAckFrame(
        hostWorkspaceChangesEventAck({ type: "hostSettingsEventAck" }),
      ),
    );
    problemOf(() =>
      parsePluginUiRunnerHostWorkspaceChangesEventAckFrame(
        hostWorkspaceChangesEventAck({ version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION + 1 }),
      ),
    );
  });

  it("stays outside the legacy child frame dispatch", () => {
    assert.match(
      problemOf(() => parsePluginUiRunnerChildFrame(hostWorkspaceChangesEventAck())),
      /unexpected frame type/,
    );
    assert.match(
      problemOf(() => parsePluginUiRunnerHostFrame(hostWorkspaceChangesEventAck())),
      /unexpected frame type/,
    );
  });
});

describe("settings frames leave legacy frames alone", () => {
  it("keeps the legacy host and child frame outputs", () => {
    assert.deepEqual(
      parsePluginUiRunnerHostFrame({
        action: "refresh",
        id: "call:1",
        input: { tab: "status" },
        type: "call",
        version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
      }).frame,
      { action: "refresh", id: "call:1", input: { tab: "status" }, type: "call", version: 1 },
    );
    assert.deepEqual(
      parsePluginUiRunnerChildFrame({
        id: "event:1",
        payload: { count: 1 },
        sequence: 3,
        type: "event",
        version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
      }).frame,
      { id: "event:1", payload: { count: 1 }, sequence: 3, type: "event", version: 1 },
    );
    assert.equal(
      problemOf(() =>
        parsePluginUiRunnerHostFrame({ id: "call:1", type: "shutdown", version: 1 }),
      ).includes("unknown field"),
      true,
    );
  });
});

/**
 * 私有存储写帧（task 4.1）：`call.hostWrite` 通告、runner→Host 的 `hostWrite`、Host→runner 的
 * `hostWriteResult`。字段集合与读帧完全一致：帧里没有插件、工作区或作用域字段。
 */
function hostWrite(overrides: Record<string, unknown> = {}) {
  return {
    capability: "plugin.settings.write",
    id: "call:1",
    input: { set: { note: "draft" } },
    sequence: 1,
    type: "hostWrite",
    version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
    ...overrides,
  };
}

function hostWriteResult(overrides: Record<string, unknown> = {}) {
  return {
    id: "call:1",
    output: { appliedKeys: ["note"], status: "ok" },
    sequence: 1,
    status: "ok",
    type: "hostWriteResult",
    version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
    ...overrides,
  };
}

describe("runner host write frames", () => {
  it("accepts the optional call flag and keeps the legacy call frame byte-identical", () => {
    const legacy = {
      action: "persist",
      id: "call:1",
      type: "call",
      version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
    };
    const plain = parsePluginUiRunnerHostFrame(legacy).frame as Record<string, unknown>;
    assert.deepEqual(plain, {
      action: "persist",
      id: "call:1",
      input: undefined,
      type: "call",
      version: 1,
    });
    // 缺省通告不出现该字段：旧 peer 看到的 call 帧与之前一致。
    assert.equal(Object.hasOwn(plain, "hostWrite"), false);
    assert.deepEqual(parsePluginUiRunnerHostFrame({ ...legacy, hostWrite: true }).frame, {
      action: "persist",
      hostWrite: true,
      id: "call:1",
      input: undefined,
      type: "call",
      version: 1,
    });
    for (const hostWrite of [false, 1, "true", null]) {
      problemOf(() => parsePluginUiRunnerHostFrame({ ...legacy, hostWrite }));
    }
  });

  it("round-trips a write request and its receipt", () => {
    assert.deepEqual(parsePluginUiRunnerChildFrame(hostWrite()).frame, {
      capability: "plugin.settings.write",
      id: "call:1",
      input: { set: { note: "draft" } },
      sequence: 1,
      type: "hostWrite",
      version: 1,
    });
    assert.deepEqual(parsePluginUiRunnerHostFrame(hostWriteResult()).frame, {
      id: "call:1",
      output: { appliedKeys: ["note"], status: "ok" },
      sequence: 1,
      status: "ok",
      type: "hostWriteResult",
      version: 1,
    });
  });

  it("rejects self-reported identity, workspace or scope on a write", () => {
    for (const extra of [
      { pluginId: "other@plugin" },
      { workspaceKey: "D:/other" },
      { scope: { kind: "workspace", workspaceKey: "D:/other" } },
      { attachmentId: "desktop-1" },
    ]) {
      problemOf(() => parsePluginUiRunnerChildFrame(hostWrite(extra)));
    }
  });

  it("bounds the id, sequence and capability of a write", () => {
    problemOf(() => parsePluginUiRunnerChildFrame(hostWrite({ id: "" })));
    problemOf(() => parsePluginUiRunnerChildFrame(hostWrite({ sequence: 0 })));
    problemOf(() => parsePluginUiRunnerChildFrame(hostWrite({ sequence: 1.5 })));
    problemOf(() => parsePluginUiRunnerChildFrame(hostWrite({ capability: "not a capability" })));
  });

  it("refuses to carry output on a failed receipt", () => {
    for (const status of ["denied", "unavailable"] as const) {
      const withoutOutput = hostWriteResult({ status });
      delete (withoutOutput as { output?: unknown }).output;
      assert.deepEqual(parsePluginUiRunnerHostFrame(withoutOutput).frame, {
        id: "call:1",
        sequence: 1,
        status,
        type: "hostWriteResult",
        version: 1,
      });
      problemOf(() => parsePluginUiRunnerHostFrame(hostWriteResult({ status })));
    }
    problemOf(() => parsePluginUiRunnerHostFrame(hostWriteResult({ status: "failed" })));
  });

  it("keeps the read and write channels separate", () => {
    // 写请求不是 Host 帧；写回执也不是子进程帧。两个方向都按未知帧类型拒绝。
    problemOf(() => parsePluginUiRunnerHostFrame(hostWrite()));
    problemOf(() => parsePluginUiRunnerChildFrame(hostWriteResult()));
  });
});

function hostSessionHistoryEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: "history:1",
    payload: { revision: 7 },
    sequence: 2,
    type: "hostSessionHistoryEvent",
    version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
    ...overrides,
  };
}

function hostSessionHistoryEventAck(overrides: Record<string, unknown> = {}) {
  return {
    id: "history:1",
    sequence: 2,
    type: "hostSessionHistoryEventAck",
    version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
    ...overrides,
  };
}

describe("runner session history handshake", () => {
  it("accepts only a bounded history lease id on hostRead", () => {
    const frame = {
      capability: "session.read",
      historyLeaseId: "history:1",
      id: "history:1",
      input: { kind: "page" },
      sequence: 1,
      type: "hostRead",
      version: 1,
    };
    assert.deepEqual(parsePluginUiRunnerChildFrame(frame).frame, frame);
    assert.ok(problemOf(() => parsePluginUiRunnerChildFrame({ ...frame, historyLeaseId: "bad id" })));
    assert.ok(problemOf(() => parsePluginUiRunnerChildFrame({ ...frame, extra: true })));
  });

  it("accepts the additive ready opt-in without changing the legacy frame", () => {
    const legacy = parsePluginUiRunnerChildFrame({ type: "ready", version: 1 });
    assert.deepEqual(legacy.frame, { type: "ready", version: 1 });
    // 三个通告可以同时出现：历史失效与设置/工作区失效各占一格。
    assert.deepEqual(
      parsePluginUiRunnerChildFrame({
        hostSettingsEvents: true,
        hostWorkspaceChangesEvents: true,
        sessionHistoryEvents: true,
        type: "ready",
        version: 1,
      }).frame,
      {
        hostSettingsEvents: true,
        hostWorkspaceChangesEvents: true,
        sessionHistoryEvents: true,
        type: "ready",
        version: 1,
      },
    );
    // 只有字面量 `true` 表示可用；别的取值一律判协议错误。
    for (const sessionHistoryEvents of [false, 1, "true", null]) {
      assert.match(
        problemOf(() =>
          parsePluginUiRunnerChildFrame({ sessionHistoryEvents, type: "ready", version: 1 }),
        ),
        /must be true/,
      );
    }
  });

  it("keeps the failure one-field frame: only a positive revision", () => {
    assert.deepEqual(parsePluginUiRunnerHostFrame(hostSessionHistoryEvent()).frame, {
      id: "history:1",
      payload: { revision: 7 },
      sequence: 2,
      type: "hostSessionHistoryEvent",
      version: 1,
    });
    // 会话、条目、正文与游标都不能从载荷漂进来：多一个键就整条拒绝。
    for (const payload of [
      { revision: 7, sessionId: "s-1" },
      { revision: 7, entries: [] },
      { revision: 7, cursor: "c" },
      {},
      { revision: 0 },
      { revision: -1 },
      { revision: 1.5 },
      { revision: "7" },
      [7],
      null,
    ]) {
      assert.ok(problemOf(() => parsePluginUiRunnerHostFrame(hostSessionHistoryEvent({ payload }))));
    }
  });

  it("bounds the lease id and the sequence", () => {
    for (const id of ["", "history id", "history/1", "x".repeat(65)]) {
      assert.match(
        problemOf(() => parsePluginUiRunnerHostFrame(hostSessionHistoryEvent({ id }))),
        /lease id/,
      );
    }
    for (const sequence of [0, -1, 1.5, "2", Number.MAX_SAFE_INTEGER + 2]) {
      assert.match(
        problemOf(() => parsePluginUiRunnerHostFrame(hostSessionHistoryEvent({ sequence }))),
        /sequence/,
      );
    }
    // 省略 `payload` 不是「没有变化」：这一格没有正文就没有可交付的事实。
    assert.match(
      problemOf(() => {
        const omitted = hostSessionHistoryEvent();
        delete (omitted as { payload?: unknown }).payload;
        return parsePluginUiRunnerHostFrame(omitted);
      }),
      /requires a payload/,
    );
  });

  it("parses the acknowledgment as an exact field set", () => {
    assert.deepEqual(parsePluginUiRunnerHostSessionHistoryEventAckFrame(hostSessionHistoryEventAck()).frame, {
      id: "history:1",
      sequence: 2,
      type: "hostSessionHistoryEventAck",
      version: 1,
    });
    // 回执不携带 payload、插件身份或「已重新查询」之类的自报声明。
    for (const extra of [{ payload: { revision: 7 } }, { sessionId: "s-1" }, { applied: true }]) {
      assert.match(
        problemOf(() =>
          parsePluginUiRunnerHostSessionHistoryEventAckFrame(
            hostSessionHistoryEventAck(extra),
          ),
        ),
        /unknown field/,
      );
    }
  });

  it("stays outside the legacy child frame dispatch and the Host call frames", () => {
    // 历史失效只能由 Host 发出，ACK 只能由子进程发出。
    assert.match(
      problemOf(() => parsePluginUiRunnerChildFrame(hostSessionHistoryEventAck())),
      /unexpected frame type/,
    );
    assert.match(
      problemOf(() => parsePluginUiRunnerHostFrame(hostSessionHistoryEventAck())),
      /unexpected frame type/,
    );
  });
});

describe("private settings change wire", () => {
  const ready = { type: "ready", version: 1, hostWorkspaceChangesEvents: true };
  const event = {
    type: "hostPluginSettingsChangesEvent",
    version: 1,
    id: "plugin-settings-changes:1",
    sequence: 1,
    payload: { revision: 7 },
  };
  const ack = { type: "hostPluginSettingsChangesEventAck", version: 1, id: event.id, sequence: 1 };

  it("negotiates independently of the existing optional channels", () => {
    assert.deepEqual(parsePluginUiRunnerChildFrame(ready).frame, ready);
    const optedIn = { ...ready, hostPluginSettingsChangesEvents: true };
    assert.deepEqual(parsePluginUiRunnerChildFrame(optedIn).frame, optedIn);
    for (const flag of [false, 1, "true", null, undefined]) {
      problemOf(() =>
        parsePluginUiRunnerChildFrame({ ...ready, hostPluginSettingsChangesEvents: flag }),
      );
    }
  });

  it("allows only a positive safe revision and forbids identity or document data", () => {
    assert.deepEqual(parsePluginUiRunnerHostFrame(event).frame, event);
    const { payload: _payload, ...missingPayload } = event;
    problemOf(() => parsePluginUiRunnerHostFrame(missingPayload));
    for (const payload of [
      null,
      [],
      {},
      { revision: "7" },
      { revision: 0 },
      { revision: -1 },
      { revision: 1.5 },
      { revision: Number.MAX_SAFE_INTEGER + 1 },
      { revision: 7, keys: ["example"] },
      { revision: 7, value: "example" },
      Object.create({ revision: 7 }),
    ]) {
      problemOf(() => parsePluginUiRunnerHostFrame({ ...event, payload }));
    }
    for (const extra of [
      { workspaceKey: "other" },
      { pluginId: "other" },
      { sequence: 0 },
      { version: 2 },
    ]) {
      problemOf(() => parsePluginUiRunnerHostFrame({ ...event, ...extra }));
    }
  });

  it("keeps the exact ACK separate from all existing ACK parsers", () => {
    assert.deepEqual(parsePluginUiRunnerHostPluginSettingsChangesEventAckFrame(ack).frame, ack);
    for (const extra of [
      { payload: {} },
      { scope: "workspace" },
      { id: "" },
      { sequence: 0 },
      { version: 2 },
    ]) {
      problemOf(() =>
        parsePluginUiRunnerHostPluginSettingsChangesEventAckFrame({ ...ack, ...extra }),
      );
    }
    for (const parse of [
      parsePluginUiRunnerChildFrame,
      parsePluginUiRunnerHostSettingsEventAckFrame,
      parsePluginUiRunnerHostWorkspaceChangesEventAckFrame,
      parsePluginUiRunnerHostSessionHistoryEventAckFrame,
    ]) {
      problemOf(() => parse(ack));
    }
    problemOf(() =>
      parsePluginUiRunnerHostPluginSettingsChangesEventAckFrame({
        ...ack,
        type: "hostWorkspaceChangesEventAck",
      }),
    );
  });
});
