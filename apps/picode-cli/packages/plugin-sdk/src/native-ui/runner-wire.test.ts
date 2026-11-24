import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
  parsePluginUiRunnerChildFrame,
  parsePluginUiRunnerHostFrame,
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
