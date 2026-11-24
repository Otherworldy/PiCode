import assert from "node:assert/strict";
import test from "node:test";
import type { PluginUiNode } from "@picode/contracts";
import type { CommandAck, CommandEnvelope } from "@picode/shared/picode-protocol-v4";
import {
  NATIVE_PLUGIN_PANEL_INPUT_CODES,
  collectNativePluginPanelInputRoutes,
  createNativePluginPanelSessionInputPort,
  nativePluginPanelSessionInputOutcome,
  resolveNativePluginPanelInputText,
} from "./native-plugin-panel-input.js";

/**
 * 会话面板会话输入的 Host 侧工具：路由声明、正文归一、命令端口与回执收口。
 *
 * 这里只验证面板自己的稳定口径；真实 admission 与 `CommandInbox` 的接纳规则由会话命令
 * 通道自己的测试覆盖，面板不另立一套。
 */

const VIEW: PluginUiNode = {
  items: [
    { text: "Deployment panel", type: "text" },
    {
      action: "summarize",
      submits: "session-input",
      text: "  Summarize this session  ",
      title: "Summarize",
      type: "button",
    },
    {
      fields: [
        { id: "note", title: "Note", type: "text" },
        { id: "count", title: "Count", type: "number" },
      ],
      submitAction: "brief",
      submits: "session-input",
      textField: "note",
      type: "form",
    },
    { action: "refresh", title: "Refresh", type: "button" },
  ],
  type: "list",
};

function ack(overrides: Partial<CommandAck> = {}): CommandAck {
  return { commandId: "command-1", revisionAtDecision: 1, status: "accepted", ...overrides };
}

test("collects only declared session-input routes from the frozen view", () => {
  const routes = collectNativePluginPanelInputRoutes(VIEW);
  assert.deepEqual([...routes.keys()], ["summarize", "brief"]);
  assert.deepEqual(routes.get("summarize"), { kind: "declared", text: "  Summarize this session  " });
  assert.deepEqual(routes.get("brief"), { fieldId: "note", kind: "field" });
  // 未声明输入路由的动作沿用 runner 路径。
  assert.equal(routes.get("refresh"), undefined);
  // 同一动作多处引用时以第一次声明为准。
  const duplicated = collectNativePluginPanelInputRoutes({
    items: [
      { action: "ask", submits: "session-input", text: "first", title: "One", type: "button" },
      { action: "ask", submits: "session-input", text: "second", title: "Two", type: "button" },
    ],
    type: "list",
  });
  assert.deepEqual(duplicated.get("ask"), { kind: "declared", text: "first" });
});

test("normalizes the declared body and rejects everything else", () => {
  assert.deepEqual(resolveNativePluginPanelInputText({ kind: "declared", text: "  hello  " }), {
    ok: true,
    text: "hello",
  });
  assert.deepEqual(
    resolveNativePluginPanelInputText({ fieldId: "note", kind: "field" }, { note: "  hi  " }),
    { ok: true, text: "hi" },
  );
  for (const input of [undefined, {}, { note: "" }, { note: "   " }, { note: 42 }, { note: false }]) {
    assert.deepEqual(resolveNativePluginPanelInputText({ fieldId: "note", kind: "field" }, input), {
      code: NATIVE_PLUGIN_PANEL_INPUT_CODES.invalid,
      ok: false,
    });
  }
  assert.equal(
    resolveNativePluginPanelInputText({ fieldId: "note", kind: "field" }, { note: "x".repeat(501) })
      .ok,
    false,
  );
  assert.equal(resolveNativePluginPanelInputText({ kind: "declared", text: "   " }).ok, false);
});

test("submits one sendText command through the conversation gateway", async () => {
  const envelopes: CommandEnvelope[] = [];
  const port = createNativePluginPanelSessionInputPort(() => ({
    handleCommand: (raw) => {
      envelopes.push(raw as CommandEnvelope);
      return Promise.resolve(ack({ commandId: (raw as CommandEnvelope).commandId }));
    },
  }));
  const result = await port.submitSessionInput({
    commandId: "panel-invoke-1",
    sessionId: "session-a",
    source: { contributionId: "panel", pluginId: "sample@market" },
    text: "Summarize this session",
  });
  assert.equal(result.commandId, "panel-invoke-1");
  assert.equal(envelopes.length, 1);
  const envelope = envelopes[0]!;
  assert.equal(envelope.type, "sendText");
  assert.equal(envelope.sessionId, "session-a");
  assert.equal(envelope.commandId, "panel-invoke-1");
  assert.equal(typeof envelope.issuedAt, "number");
  // 来源只用于投影归属：由面板实例派生，不是调用方可自报的字段。
  assert.deepEqual(envelope.payload, {
    source: { contributionId: "panel", kind: "pluginPanel", pluginId: "sample@market" },
    text: "Summarize this session",
  });
  // 与 PiCode 原输入同一条命令：不补投递偏好、模型或模式。
  const payload = envelope.payload as Record<string, unknown>;
  assert.equal(payload.requestedDelivery, undefined);
  assert.equal(payload.modelSelection, undefined);
  assert.equal(payload.mode, undefined);
});

test("fails closed when the command gateway is not available", async () => {
  const port = createNativePluginPanelSessionInputPort(() => undefined);
  await assert.rejects(
    port.submitSessionInput({
      commandId: "panel-invoke-1",
      sessionId: "session-a",
      source: { contributionId: "panel", pluginId: "sample" },
      text: "hi",
    }),
  );
});

test("settles admission acks into stable panel states", () => {
  assert.deepEqual(nativePluginPanelSessionInputOutcome(ack()), { status: "accepted" });
  // 已收口的写入不当成新的写入，也不当成失败。
  assert.deepEqual(nativePluginPanelSessionInputOutcome(ack({ status: "duplicate" })), {
    status: "accepted",
  });
  assert.deepEqual(nativePluginPanelSessionInputOutcome(ack({ status: "noop" })), {
    status: "accepted",
  });
  for (const reasonCode of ["heldQueueDispositionRequired", "guard.heldQueueConfirmationStale"]) {
    assert.deepEqual(
      nativePluginPanelSessionInputOutcome(ack({ reasonCode, status: "rejected" })),
      { code: NATIVE_PLUGIN_PANEL_INPUT_CODES.confirmationRequired, status: "rejected" },
    );
  }
  assert.deepEqual(
    nativePluginPanelSessionInputOutcome(
      ack({ reasonCode: "fault.command.executionFailed", status: "failed" }),
    ),
    { code: NATIVE_PLUGIN_PANEL_INPUT_CODES.failed, status: "error" },
  );
  // 其它拒绝不复述 guard/队列内部的码。
  assert.deepEqual(
    nativePluginPanelSessionInputOutcome(ack({ reasonCode: "guard.queuePromotionBusy", status: "rejected" })),
    { code: NATIVE_PLUGIN_PANEL_INPUT_CODES.rejected, status: "rejected" },
  );
  assert.deepEqual(nativePluginPanelSessionInputOutcome(ack({ status: "stale" })), {
    code: NATIVE_PLUGIN_PANEL_INPUT_CODES.rejected,
    status: "rejected",
  });
});