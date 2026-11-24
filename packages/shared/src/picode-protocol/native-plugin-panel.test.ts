import { describe, expect, it } from "vitest";
import {
  NATIVE_PLUGIN_PANEL_ACTION_LIMIT,
  NATIVE_PLUGIN_PANEL_CODE_MAX_CHARS,
  NATIVE_PLUGIN_PANEL_ID_MAX_CHARS,
  NATIVE_PLUGIN_PANEL_INPUT_FIELD_LIMIT,
  NATIVE_PLUGIN_PANEL_INPUT_KEY_MAX_CHARS,
  NATIVE_PLUGIN_PANEL_INPUT_MAX_BYTES,
  NATIVE_PLUGIN_PANEL_LIMIT,
  NATIVE_PLUGIN_PANEL_OBSERVATION_LIMITS,
  NATIVE_PLUGIN_PANEL_WATERMARK_MAX_CHARS,
  NATIVE_PLUGIN_PANEL_RESERVED_INPUT_KEYS,
  NATIVE_PLUGIN_PANEL_SLOTS,
  zcodeNativePluginPanelParamsSchema,
  zcodeNativePluginPanelResultSchema,
  zcodeNativePluginPanelTargetSchema,
} from "./native-plugin-panel.js";

const target = {
  workspacePath: "/demo",
  sessionId: "session-1",
  operation: { kind: "open", pluginId: "demo@picode-local", contributionId: "summary" },
};
const frame = {
  attachmentId: "host-port-1",
  connectionGeneration: 2,
  workspace: { workspacePath: "/demo", workspaceKey: "/demo" },
  sessionId: target.sessionId,
  operation: target.operation,
};
const panel = { pluginId: "demo@picode-local", contributionId: "summary", title: "Summary" };

describe("static native session panel frames", () => {
  it("keeps client selectors and Host-issued transport identity in separate envelopes", () => {
    expect(zcodeNativePluginPanelTargetSchema.safeParse(target).success).toBe(true);
    expect(zcodeNativePluginPanelParamsSchema.safeParse(frame).success).toBe(true);
    for (const field of [
      "attachmentId",
      "connectionGeneration",
      "profile",
      "hostId",
      "workspaceKey",
    ]) {
      expect(
        zcodeNativePluginPanelTargetSchema.safeParse({ ...target, [field]: "injected" }).success,
      ).toBe(false);
    }
    expect(
      zcodeNativePluginPanelParamsSchema.safeParse({ ...frame, principal: "injected" }).success,
    ).toBe(false);
  });

  it("limits selectors to discovery and opening and rejects fields from the other operation", () => {
    expect(
      zcodeNativePluginPanelTargetSchema.safeParse({ ...target, operation: { kind: "list" } })
        .success,
    ).toBe(true);
    for (const operation of [
      { kind: "list", pluginId: "demo@picode-local" },
      { kind: "invoke", actionId: "reset" },
      { ...target.operation, bindingId: "external" },
    ]) {
      expect(zcodeNativePluginPanelParamsSchema.safeParse({ ...frame, operation }).success).toBe(
        false,
      );
    }
  });

  it("accepts a display-only open without extending the other operations", () => {
    expect(
      zcodeNativePluginPanelParamsSchema.safeParse({
        ...frame,
        operation: { ...target.operation, displayOnly: true },
      }).success,
    ).toBe(true);
    for (const operation of [
      { ...target.operation, displayOnly: false },
      { kind: "list", displayOnly: true },
    ]) {
      expect(zcodeNativePluginPanelParamsSchema.safeParse({ ...frame, operation }).success).toBe(
        false,
      );
    }
  });

  it("puts a bound on discovery and the inert view payload and has no action grant field", () => {
    const opened = {
      status: "opened",
      panel: { ...panel, viewJson: '{"type":"text","text":"Ok"}', actionIds: [] },
    };
    expect(zcodeNativePluginPanelResultSchema.safeParse(opened).success).toBe(true);
    expect(
      zcodeNativePluginPanelResultSchema.safeParse({ ...opened, allowedActions: ["write"] })
        .success,
    ).toBe(false);
    expect(
      zcodeNativePluginPanelResultSchema.safeParse({
        ...opened,
        panel: { ...opened.panel, viewJson: "x".repeat(256_001) },
      }).success,
    ).toBe(false);
    expect(
      zcodeNativePluginPanelResultSchema.safeParse({
        status: "listed",
        panels: Array(NATIVE_PLUGIN_PANEL_LIMIT + 1).fill(panel),
      }).success,
    ).toBe(false);
  });
});

const invoke = {
  kind: "invoke",
  instanceId: "instance-1",
  commandId: "command-1",
  actionId: "reset",
  input: { confirm: true, count: 2, label: "reset" },
};

function parseOperation(operation: unknown) {
  return zcodeNativePluginPanelParamsSchema.safeParse({ ...frame, operation });
}

function parseOpened(runner: unknown, extra: Record<string, unknown> = {}) {
  return zcodeNativePluginPanelResultSchema.safeParse({
    status: "opened",
    panel: {
      ...panel,
      actionIds: ["refresh", "reset"],
      viewJson: '{"type":"text","text":"Ok"}',
      ...(runner === undefined ? {} : { runner }),
      ...extra,
    },
  });
}

describe("runner-backed session panel frames", () => {
  it("accepts a bounded invoke and close with no caller identity or output fields", () => {
    expect(parseOperation(invoke).success).toBe(true);
    expect(
      parseOperation({ kind: "invoke", instanceId: "i", commandId: "c", actionId: "a" }).success,
    ).toBe(true);
    expect(parseOperation({ kind: "close", instanceId: "instance-1" }).success).toBe(true);
    // 客户端选择器与私有帧用同一组 operation：invoke 仍然不能自带身份。
    expect(
      zcodeNativePluginPanelTargetSchema.safeParse({ ...target, operation: invoke }).success,
    ).toBe(true);
    expect(
      zcodeNativePluginPanelTargetSchema.safeParse({
        ...target,
        operation: { ...invoke, workspaceKey: "/other" },
      }).success,
    ).toBe(false);
    // 打开/关闭共用一个实例句柄，但关闭不带动作、命令或输入。
    expect(
      parseOperation({ kind: "close", instanceId: "instance-1", commandId: "c" }).success,
    ).toBe(false);
    for (const field of ["principal", "attachmentId", "capabilities", "token", "output"]) {
      expect(parseOperation({ ...invoke, [field]: "injected" }).success).toBe(false);
    }
    // 不透明 ID 有上限，且不允许空字符串。
    const long = "x".repeat(NATIVE_PLUGIN_PANEL_ID_MAX_CHARS + 1);
    for (const field of ["instanceId", "commandId", "actionId"]) {
      expect(parseOperation({ ...invoke, [field]: "" }).success).toBe(false);
      expect(parseOperation({ ...invoke, [field]: long }).success).toBe(false);
      expect(
        parseOperation({ ...invoke, [field]: "x".repeat(NATIVE_PLUGIN_PANEL_ID_MAX_CHARS) })
          .success,
      ).toBe(true);
    }
  });

  it("rejects nested, non-finite and unbounded action input", () => {
    const parseInput = (input: unknown) => parseOperation({ ...invoke, input });
    expect(parseInput({}).success).toBe(true);
    expect(parseInput(undefined).success).toBe(true);
    for (const input of [
      null,
      [],
      "scalar",
      { nested: { value: 1 } },
      { list: [1, 2] },
      { missing: null },
      { nan: Number.NaN },
      { infinite: Number.POSITIVE_INFINITY },
      { "": 1 },
      { ["k".repeat(NATIVE_PLUGIN_PANEL_INPUT_KEY_MAX_CHARS + 1)]: 1 },
      { text: "x".repeat(NATIVE_PLUGIN_PANEL_INPUT_MAX_BYTES + 1) },
    ]) {
      expect(parseInput(input).success).toBe(false);
    }
    // 字段数与整体编码字节都有上限。
    const wide = Object.fromEntries(
      Array.from({ length: NATIVE_PLUGIN_PANEL_INPUT_FIELD_LIMIT + 1 }, (_, index) => [
        `f${index}`,
        1,
      ]),
    );
    expect(parseInput(wide).success).toBe(false);
    expect(
      parseInput(
        Object.fromEntries(
          Array.from({ length: 4 }, (_, index) => [
            `f${index}`,
            "x".repeat(NATIVE_PLUGIN_PANEL_INPUT_MAX_BYTES / 4 + 1),
          ]),
        ),
      ).success,
    ).toBe(false);
  });

  it("rejects host-owned fields smuggled through action input", () => {
    for (const key of NATIVE_PLUGIN_PANEL_RESERVED_INPUT_KEYS) {
      expect(parseOperation({ ...invoke, input: { [key]: "injected" } }).success).toBe(false);
    }
    expect(NATIVE_PLUGIN_PANEL_RESERVED_INPUT_KEYS).toContain("principal");
    expect(NATIVE_PLUGIN_PANEL_RESERVED_INPUT_KEYS).toContain("workspaceKey");
    expect(NATIVE_PLUGIN_PANEL_RESERVED_INPUT_KEYS).toContain("sessionId");
    // 成员目标同样只在开打时冻结，不能借动作输入交给插件。
    expect(NATIVE_PLUGIN_PANEL_RESERVED_INPUT_KEYS).toContain("memberId");
  });

  it("keeps the static opened panel compatible and adds a strict runner handle", () => {
    expect(parseOpened(undefined).success).toBe(true);
    const runner = { instanceId: "instance-1", enabledActionIds: ["reset"] };
    expect(parseOpened(runner).success).toBe(true);
    // 空授权集合仍然合法：面板可见但没有可触发动作。
    expect(parseOpened({ instanceId: "instance-1", enabledActionIds: [] }).success).toBe(true);
    for (const broken of [
      { enabledActionIds: [] },
      { instanceId: "instance-1" },
      { instanceId: "", enabledActionIds: [] },
      { instanceId: "instance-1", enabledActionIds: ["reset"], principal: "injected" },
      {
        instanceId: "instance-1",
        enabledActionIds: Array(NATIVE_PLUGIN_PANEL_ACTION_LIMIT + 1).fill("reset"),
      },
    ]) {
      expect(parseOpened(broken).success).toBe(false);
    }
    // runner 句柄不替代快照字段：动作声明与视图仍然必填。
    expect(
      zcodeNativePluginPanelResultSchema.safeParse({
        status: "opened",
        panel: { ...panel, runner },
      }).success,
    ).toBe(false);
  });

  it("returns only stable terminal receipts for invoke and close", () => {
    for (const outcome of ["ok", "error", "rejected"]) {
      expect(
        zcodeNativePluginPanelResultSchema.safeParse({
          status: "invoked",
          commandId: "command-1",
          outcome,
        }).success,
      ).toBe(true);
    }
    expect(
      zcodeNativePluginPanelResultSchema.safeParse({
        status: "invoked",
        commandId: "command-1",
        outcome: "error",
        code: "plugin_capability_revoked",
      }).success,
    ).toBe(true);
    expect(zcodeNativePluginPanelResultSchema.safeParse({ status: "closed" }).success).toBe(true);
    for (const invalid of [
      { status: "invoked", commandId: "command-1" },
      { status: "invoked", commandId: "command-1", outcome: "pending" },
      { status: "invoked", commandId: "", outcome: "ok" },
      { status: "invoked", commandId: "command-1", outcome: "ok", code: "" },
      { status: "invoked", commandId: "command-1", outcome: "error", code: "subprocess crashed" },
      { status: "invoked", commandId: "command-1", outcome: "error", code: "/tmp/panel.mjs" },
      {
        status: "invoked",
        commandId: "command-1",
        outcome: "error",
        code: "x".repeat(NATIVE_PLUGIN_PANEL_CODE_MAX_CHARS + 1),
      },
      { status: "invoked", commandId: "command-1", outcome: "ok", output: "text" },
      { status: "closed", instanceId: "instance-1" },
    ]) {
      expect(zcodeNativePluginPanelResultSchema.safeParse(invalid).success).toBe(false);
    }
  });
});

describe("session panel slot selectors", () => {
  it("accepts the published slots on list and open and keeps the omitted default", () => {
    for (const slot of NATIVE_PLUGIN_PANEL_SLOTS) {
      expect(
        zcodeNativePluginPanelTargetSchema.safeParse({
          ...target,
          operation: { kind: "list", slot },
        }).success,
      ).toBe(true);
      // 消息操作栏的打开必须带手势冻结的消息身份，工具附页还必须带工具调用身份；
      // 其它扩展点则不能带。
      const open = {
        ...target.operation,
        slot,
        ...(slot === "session.message.actions" ? { messageId: "entry-1" } : {}),
        ...(slot === "session.tool.detail" ? { messageId: "entry-1", toolCallId: "tool-1" } : {}),
      };
      expect(
        zcodeNativePluginPanelTargetSchema.safeParse({ ...target, operation: open }).success,
      ).toBe(true);
      expect(parseOperation({ kind: "list", slot }).success).toBe(true);
    }
    // 缺省不发选择器：Host 仍裁决 `session.panel`，旧调用方语义不变。
    expect(parseOperation({ kind: "list" }).success).toBe(true);
    expect(zcodeNativePluginPanelTargetSchema.safeParse(target).success).toBe(true);
  });

  it("accepts the expanded capsule block selector on list, open and observe", () => {
    // 展开后自动显示的独立区块与入口/正文同属胶囊：白名单接受它，但
    // 不因此放宽授权；`invoke`/`close` 仍只认打开时签发的实例。
    for (const operation of [
      { kind: "list", slot: "session.capsule.section" },
      { ...target.operation, slot: "session.capsule.section" },
      { ...observe, slot: "session.capsule.section" },
    ]) {
      expect(parseOperation(operation).success).toBe(true);
    }
    expect(parseOperation({ ...invoke, slot: "session.capsule.section" }).success).toBe(false);
  });

  it("rejects unpublished slots and keeps instance receipts slot-free", () => {
    for (const slot of [
      "session.message.action",
      "session.tool.details",
      "project.menu",
      "session.panel.view",
      "",
      1,
      null,
      ["session.panel"],
    ]) {
      expect(parseOperation({ kind: "list", slot }).success).toBe(false);
      expect(
        zcodeNativePluginPanelTargetSchema.safeParse({
          ...target,
          operation: { ...target.operation, slot },
        }).success,
      ).toBe(false);
    }
    // 页头与输入工具栏是已发布的选择器，但仍只用于列举与打开：白名单不等于可用性。
    for (const slot of ["session.header", "session.composer.toolbar"]) {
      expect(parseOperation({ kind: "list", slot }).success).toBe(true);
      expect(parseOperation({ ...invoke, slot }).success).toBe(false);
    }
    // 实例续帧只认打开时签发的句柄：不能自带扩展点改投其它位置。
    for (const operation of [
      { ...invoke, slot: "session.capsule.body" },
      { instanceId: "instance-1", kind: "close", slot: "session.capsule.entry" },
    ]) {
      expect(parseOperation(operation).success).toBe(false);
      expect(zcodeNativePluginPanelTargetSchema.safeParse({ ...target, operation }).success).toBe(
        false,
      );
    }
  });

  it("pairs the selected message id with the message action slot only", () => {
    const messageSlot = "session.message.actions";
    const messageOpen = { ...target.operation, messageId: "entry-1", slot: messageSlot };
    const messageObserve = { ...observe, messageId: "entry-1", slot: messageSlot };
    for (const operation of [messageOpen, messageObserve]) {
      expect(parseOperation(operation).success).toBe(true);
      expect(zcodeNativePluginPanelParamsSchema.safeParse({ ...frame, operation }).success).toBe(
        true,
      );
    }
    for (const operation of [
      // 该扩展点必须给出消息身份：缺省不能回退成"不限消息"。
      { ...target.operation, slot: messageSlot },
      { ...observe, slot: messageSlot },
      // 其它扩展点不接受该选择器：不能把消息身份带到胶囊/页头/侧栏。
      { ...target.operation, messageId: "entry-1", slot: "session.header" },
      { ...target.operation, messageId: "entry-1" },
      { ...observe, messageId: "entry-1", slot: "session.panel" },
      // 列举与实例续帧都没有这个消息身份入口。
      { kind: "list", messageId: "entry-1", slot: messageSlot },
      { ...invoke, messageId: "entry-1" },
      { instanceId: "instance-1", kind: "close", messageId: "entry-1" },
      { ...awaitOperation, messageId: "entry-1", slot: messageSlot },
      { kind: "release", messageId: "entry-1", watermark: "npw-1" },
      // 不透明 ID：不接受空串、嵌套结构与超长值。
      { ...target.operation, messageId: "", slot: messageSlot },
      { ...target.operation, messageId: { id: "entry-1" }, slot: messageSlot },
      { ...target.operation, messageId: "x".repeat(257), slot: messageSlot },
    ]) {
      expect(parseOperation(operation).success).toBe(false);
      expect(zcodeNativePluginPanelTargetSchema.safeParse({ ...target, operation }).success).toBe(
        false,
      );
    }
  });

  it("pairs the selected tool call with the tool detail slot and its message", () => {
    const toolSlot = "session.tool.detail";
    const toolOpen = {
      ...target.operation,
      messageId: "entry-1",
      slot: toolSlot,
      toolCallId: "tool-1",
    };
    const toolObserve = { ...observe, messageId: "entry-1", slot: toolSlot, toolCallId: "tool-1" };
    for (const operation of [toolOpen, toolObserve]) {
      expect(parseOperation(operation).success).toBe(true);
      expect(zcodeNativePluginPanelParamsSchema.safeParse({ ...frame, operation }).success).toBe(
        true,
      );
    }
    for (const operation of [
      // 工具附页必须同时给出消息身份与工具调用身份：缺任何一个都不能回退成"不限目标"。
      { ...target.operation, messageId: "entry-1", slot: toolSlot },
      { ...target.operation, slot: toolSlot, toolCallId: "tool-1" },
      { ...observe, messageId: "entry-1", slot: toolSlot },
      { ...observe, slot: toolSlot, toolCallId: "tool-1" },
      // 其它扩展点不接受工具调用身份：不能把工具身份带到消息栏、胶囊、页头或侧栏。
      {
        ...target.operation,
        messageId: "entry-1",
        slot: "session.message.actions",
        toolCallId: "tool-1",
      },
      { ...target.operation, slot: "session.header", toolCallId: "tool-1" },
      { ...target.operation, toolCallId: "tool-1" },
      { ...observe, slot: "session.panel", toolCallId: "tool-1" },
      // 列举与实例续帧都没有工具调用身份入口。
      { kind: "list", slot: toolSlot, toolCallId: "tool-1" },
      { ...invoke, toolCallId: "tool-1" },
      { instanceId: "instance-1", kind: "close", toolCallId: "tool-1" },
      { ...awaitOperation, slot: toolSlot, toolCallId: "tool-1" },
      { kind: "release", toolCallId: "tool-1", watermark: "npw-1" },
      // 不透明 ID：不接受空串、嵌套结构与超长值。
      { ...target.operation, messageId: "entry-1", slot: toolSlot, toolCallId: "" },
      { ...target.operation, messageId: "entry-1", slot: toolSlot, toolCallId: { id: "tool-1" } },
      {
        ...target.operation,
        messageId: "entry-1",
        slot: toolSlot,
        toolCallId: "x".repeat(257),
      },
    ]) {
      expect(parseOperation(operation).success).toBe(false);
      expect(zcodeNativePluginPanelTargetSchema.safeParse({ ...target, operation }).success).toBe(
        false,
      );
    }
  });

  it("reports the resolved slot on listed and opened panels", () => {
    for (const slot of NATIVE_PLUGIN_PANEL_SLOTS) {
      expect(
        zcodeNativePluginPanelResultSchema.safeParse({
          panels: [{ ...panel, slot }],
          status: "listed",
        }).success,
      ).toBe(true);
      expect(parseOpened(undefined, { slot }).success).toBe(true);
    }
    // 旧 Host 不回该字段仍可解析：客户端据此不投影胶囊（fail closed）。
    expect(
      zcodeNativePluginPanelResultSchema.safeParse({ panels: [panel], status: "listed" }).success,
    ).toBe(true);
    expect(parseOpened(undefined).success).toBe(true);
    // 回执不能自报未发布的扩展点，也不能把消息身份带回客户端。
    expect(
      zcodeNativePluginPanelResultSchema.safeParse({
        panels: [{ ...panel, slot: "session.message.action" }],
        status: "listed",
      }).success,
    ).toBe(false);
  });

  it("carries the capsule body binding only as a Host-derived optional id", () => {
    // 胶囊入口与正文是两条贡献，入口项带 `bodyContributionId` 才能打开正确的正文。
    expect(
      zcodeNativePluginPanelResultSchema.safeParse({
        panels: [{ ...panel, bodyContributionId: "capsule-body", slot: "session.capsule.entry" }],
        status: "listed",
      }).success,
    ).toBe(true);
    // 缺省仍可解析：旧 Host 不回该字段时客户端不展开正文（fail closed）。
    expect(
      zcodeNativePluginPanelResultSchema.safeParse({
        panels: [{ ...panel, slot: "session.capsule.entry" }],
        status: "listed",
      }).success,
    ).toBe(true);
    // strict 且只接受不透明 ID：调用方不能塞嵌套结构或自报目标。
    for (const bodyContributionId of [1, null, ["capsule-body"], "", {}]) {
      expect(
        zcodeNativePluginPanelResultSchema.safeParse({
          panels: [{ ...panel, bodyContributionId, slot: "session.capsule.entry" }],
          status: "listed",
        }).success,
      ).toBe(false);
    }
  });
});

const observe = { kind: "observe", pluginId: "demo@picode-local", contributionId: "summary" };
const awaitOperation = { ...observe, kind: "await", watermark: "npw-1" };
/** 归还只带自己拿到的水位：不重新裁决授权，也不重新选贡献。 */
const releaseOperation = { kind: "release", watermark: "npw-1" };

describe("panel snapshot invalidation observation frames", () => {
  it("adds observe and await to the same strict panel frame without a second scope channel", () => {
    for (const operation of [observe, { ...observe, slot: "session.header" }, awaitOperation]) {
      expect(zcodeNativePluginPanelTargetSchema.safeParse({ ...target, operation }).success).toBe(
        true,
      );
      expect(zcodeNativePluginPanelParamsSchema.safeParse({ ...frame, operation }).success).toBe(
        true,
      );
    }
    // 观察不是第二条流：任何附件、代次、工作区或水位以外的宿主字段都在同一处被拒。
    for (const injected of [
      { ...observe, watermark: "npw-1" },
      { ...observe, attachmentId: "injected" },
      { ...awaitOperation, connectionGeneration: 3 },
      { ...awaitOperation, bindingId: "injected" },
    ]) {
      expect(
        zcodeNativePluginPanelParamsSchema.safeParse({ ...frame, operation: injected }).success,
      ).toBe(false);
    }
  });

  it("requires an opaque Host-issued watermark for the parked wait", () => {
    expect(parseOperation(observe).success).toBe(true);
    expect(parseOperation({ ...observe, kind: "await" }).success).toBe(false);
    for (const watermark of [
      "",
      "npw 1",
      "npw/1",
      "../npw",
      "w".repeat(NATIVE_PLUGIN_PANEL_WATERMARK_MAX_CHARS + 1),
      "\u0000",
      7,
    ]) {
      expect(parseOperation({ ...awaitOperation, watermark }).success).toBe(false);
    }
    expect(parseOperation({ ...awaitOperation, watermark: "w".repeat(128) }).success).toBe(true);
  });

  it("keeps the invalidation results scoped to a watermark and never a delta", () => {
    for (const result of [
      { status: "observed", watermark: "npw-1" },
      { status: "invalidated" },
      { status: "idle", watermark: "npw-1" },
      { status: "closed" },
    ]) {
      expect(zcodeNativePluginPanelResultSchema.safeParse(result).success).toBe(true);
    }
    // 失效不带可复用的旧引用，`idle` 必须回同一水位，也不能夹带增量或事件周期。
    expect(zcodeNativePluginPanelResultSchema.safeParse({ status: "observed" }).success).toBe(
      false,
    );
    expect(zcodeNativePluginPanelResultSchema.safeParse({ status: "idle" }).success).toBe(false);
    for (const result of [
      { status: "invalidated", watermark: "npw-1" },
      { status: "invalidated", revision: 2 },
      { status: "idle", watermark: "npw-1", revision: 2 },
      { status: "observed", watermark: "npw-1", attachments: [] },
    ]) {
      expect(zcodeNativePluginPanelResultSchema.safeParse(result).success).toBe(false);
    }
  });

  it("accepts a release of the caller's own watermark and nothing else", () => {
    expect(parseOperation(releaseOperation).success).toBe(true);
    // 归还不再带贡献选择器、附件、代次或授权字段：它只退休自己那份观察。
    for (const operation of [
      { ...releaseOperation, pluginId: "demo@picode-local" },
      { ...releaseOperation, contributionId: "summary" },
      { ...releaseOperation, attachmentId: "injected" },
      { ...releaseOperation, connectionGeneration: 2 },
      { ...releaseOperation, grant: "session.panel.view" },
      { kind: "release" },
      { kind: "release", watermark: "npw 1" },
    ]) {
      expect(parseOperation(operation).success).toBe(false);
    }
    // 幂等终态就是共享的 `closed`：归还不需要新的回执形状。
    expect(zcodeNativePluginPanelResultSchema.safeParse({ status: "closed" }).success).toBe(true);
    expect(
      zcodeNativePluginPanelResultSchema.safeParse({ status: "released", watermark: "npw-1" })
        .success,
    ).toBe(false);
  });

  it("bounds the parked window and the per-attachment observation count", () => {
    expect(NATIVE_PLUGIN_PANEL_OBSERVATION_LIMITS.holdMs).toBeGreaterThan(0);
    expect(NATIVE_PLUGIN_PANEL_OBSERVATION_LIMITS.maxPerAttachment).toBeGreaterThan(0);
    expect(NATIVE_PLUGIN_PANEL_OBSERVATION_LIMITS.maxWatermarkChars).toBe(
      NATIVE_PLUGIN_PANEL_WATERMARK_MAX_CHARS,
    );
  });
});
