import assert from "node:assert/strict";
import test from "node:test";
import { formatDeliveredConversationSelectionsBlock } from "../conversation-selection-delivery.js";
import { commandResultSchema, parseCommandEnvelope } from "./command.js";

function envelope(type: string, payload: unknown, extra: Record<string, unknown> = {}) {
  return {
    commandId: "cmd-1",
    clientId: "test",
    sessionId: "session-1",
    type,
    payload,
    issuedAt: Date.now(),
    ...extra,
  };
}

test("reloadSession 使用严格空 payload，不要求 CAS", () => {
  assert.equal(parseCommandEnvelope(envelope("reloadSession", {})).ok, true);
  assert.equal(parseCommandEnvelope(envelope("reloadSession", { force: true })).ok, false);
  assert.equal(parseCommandEnvelope(envelope("reloadSession", null)).ok, false);
});

test("reloadSession 成功结果包含当前命令目录", () => {
  assert.equal(
    commandResultSchema.safeParse({
      type: "reloadSession",
      slashCommands: [{ name: "probe", description: "Reloaded extension", source: "extension" }],
    }).success,
    true,
  );
  assert.equal(
    commandResultSchema.safeParse({ type: "reloadSession", slashCommands: [{ name: "" }] }).success,
    false,
  );
});

// 模型切换是 last-write-wins：turn 进行中 conversation revision 会随 control/row.* 前进，
// 要求 baseRevision 精确匹配只会把用户的切换意图按 stale 丢掉
// （见 docs/specs/model-switch-runtime-ownership.md）。
test("switchModelConfig 不再要求 baseRevision", () => {
  const parsed = parseCommandEnvelope(
    envelope("switchModelConfig", { provider: "p", model: "m", thought: "" }),
  );
  assert.equal(parsed.ok, true);
});

test("switchModelConfig 仍校验 payload", () => {
  const parsed = parseCommandEnvelope(envelope("switchModelConfig", { provider: "p" }));
  assert.equal(parsed.ok, false);
});

test("clearGoal 校验稳定关闭范围，不因流式 revision 推进要求 CAS", () => {
  const scope = { expectedTargetId: "goal-1", expectedQueuedGoalItemIds: ["queue-1"] };
  assert.equal(parseCommandEnvelope(envelope("clearGoal", scope)).ok, true);
  assert.equal(parseCommandEnvelope(envelope("clearGoal", scope, { baseRevision: 2 })).ok, true);
  for (const invalid of [
    {},
    { expectedTargetId: "goal-1" },
    { expectedTargetId: "", expectedQueuedGoalItemIds: [] },
    { expectedTargetId: null, expectedQueuedGoalItemIds: [""] },
  ])
    assert.equal(
      parseCommandEnvelope(envelope("clearGoal", invalid, { baseRevision: 2 })).ok,
      false,
    );
  assert.equal(
    parseCommandEnvelope(
      envelope(
        "clearGoal",
        { expectedTargetId: null, expectedQueuedGoalItemIds: [] },
        { baseRevision: 2 },
      ),
    ).ok,
    true,
  );
});

test("真正的 CAS 命令仍要求 baseRevision", () => {
  const parsed = parseCommandEnvelope(envelope("switchCollaborationMode", { mode: "build" }));
  assert.equal(parsed.ok, false);
  assert.deepEqual(parsed.ok === false ? parsed.error.issues[0]?.path : undefined, [
    "baseRevision",
  ]);
});

test("sendText 接受插件面板来源，但只接受声明的来源形状", () => {
  const panelSource = { kind: "pluginPanel", pluginId: "sample", contributionId: "panel" };
  assert.equal(
    parseCommandEnvelope(envelope("sendText", { text: "hi", source: panelSource })).ok,
    true,
  );
  // 未声明或越权字段让整条命令无效：来源标记不承载工作区、会话或凭据。
  for (const invalid of [
    { kind: "pluginPanel", pluginId: "sample" },
    { kind: "pluginPanel", pluginId: "", contributionId: "panel" },
    { kind: "pluginPanel", pluginId: "sample", contributionId: "panel", sessionId: "s" },
    { kind: "pluginPanel", pluginId: "sample", contributionId: "panel", workspaceKey: "w" },
    { kind: "plugin", pluginId: "sample", contributionId: "panel" },
  ]) {
    assert.equal(
      parseCommandEnvelope(envelope("sendText", { text: "hi", source: invalid })).ok,
      false,
    );
  }
});

test("sendText 在接纳前拒绝代发输入中的选区交付尾块", () => {
  const text = `示例正文\n\n${formatDeliveredConversationSelectionsBlock([{ text: "已选内容" }])}`;
  const sources = [
    { kind: "pluginPanel", pluginId: "sample", contributionId: "panel" },
    { kind: "pluginUi", pluginId: "sample", toolCallId: "tool" },
    { kind: "genUi", path: "sample.html" },
  ];
  for (const requestedDelivery of ["startNow", "queue", "guide"]) {
    assert.equal(parseCommandEnvelope(envelope("sendText", { text, requestedDelivery })).ok, true);
    for (const source of sources) {
      const parsed = parseCommandEnvelope(envelope("sendText", { text, source, requestedDelivery }));
      assert.equal(parsed.ok, false);
      if (!parsed.ok) assert.deepEqual(parsed.error.issues[0]?.path, ["text"]);
    }
  }
  for (const source of sources) {
    assert.equal(
      parseCommandEnvelope(envelope("sendText", { text: `${text}\n\n追加正文`, source })).ok,
      true,
    );
  }
});
