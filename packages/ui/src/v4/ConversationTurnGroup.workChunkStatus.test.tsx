import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type {
  ApiRetryState,
  AssistantTextRow,
  ConversationRow,
  ReasoningRow,
  ToolCallRow,
  TurnHeaderRow,
} from "@picode/shared/picode-protocol-v4";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import zhCN from "@/i18n/locales/zh-CN.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "@/lib/codePreviewSettings.js";
import type { ConversationRowRenderContext } from "@/v4/conversationRowContext.js";
import { ConversationTurnGroup } from "@/v4/ConversationTurnGroup.js";
import { ConversationShareReadonlyTimeline } from "@/v4/ConversationShareReadonlyTimeline.js";
import { applyLiveWorkDuration } from "@/v4/conversationTimelineLiveDuration.js";
import { buildConversationTurnRenderUnits } from "@/v4/conversationTurnRenderUnits.js";

const STARTED_AT = 1_000;
/** 整轮净工时 14 分 6 秒，与 bug 现场的顶部计时同口径。 */
const TURN_ACTIVE_MS = 846_000;
const TRIGGER_PREFIX = "chat-assistant-history-trigger-";
const LABEL_OPEN = /<span class="truncate[^"]*">/;

function runningHeader(overrides: Partial<TurnHeaderRow> = {}): ConversationRow {
  const header: TurnHeaderRow = {
    rowId: 1,
    turnId: "t1",
    createdAt: STARTED_AT,
    createdAtSeq: 1,
    kind: "turnHeader",
    origin: "userInput",
    executionKind: "agent",
    state: "running",
    startedAt: STARTED_AT,
    ...overrides,
  };
  return header;
}

function toolRow(
  rowId: number,
  startedAt: number,
  endedAt: number,
  options: { toolName?: string; status?: "inputStreaming" | "running" | "success" | "error" } = {},
): ToolCallRow {
  return {
    rowId,
    turnId: "t1",
    createdAt: startedAt,
    createdAtSeq: rowId,
    kind: "toolCall",
    toolCallId: `call-${rowId}`,
    toolName: options.toolName ?? "bash",
    status: options.status ?? "success",
    inputText: "echo hi",
    startedAt,
    endedAt,
  };
}

function reasoningRow(rowId: number, startedAt: number): ReasoningRow {
  return {
    rowId,
    turnId: "t1",
    createdAt: startedAt,
    createdAtSeq: rowId,
    kind: "reasoning",
    text: "先看看项目结构",
    state: "streaming",
  };
}

function emptyReasoningRow(rowId: number): ConversationRow {
  return {
    rowId,
    turnId: "t1",
    createdAt: STARTED_AT + rowId * 1_000,
    createdAtSeq: rowId,
    kind: "reasoning",
    text: "",
    state: "complete",
  };
}

function textRow(rowId: number): AssistantTextRow {
  return {
    rowId,
    turnId: "t1",
    createdAt: STARTED_AT + rowId * 1_000,
    createdAtSeq: rowId,
    kind: "assistantText",
    text: "继续",
    state: "complete",
  };
}

/** 第一块（早就结束）+ 正文 + 第二块（此刻正在跑）。 */
function twoChunkRows(): ConversationRow[] {
  return [
    runningHeader(),
    toolRow(2, STARTED_AT + 1_000, STARTED_AT + 1_400),
    textRow(3),
    toolRow(4, STARTED_AT + 840_000, STARTED_AT + 845_000, { status: "running" }),
  ];
}

function renderTurn(
  rows: readonly ConversationRow[],
  nowMs = STARTED_AT + TURN_ACTIVE_MS,
  apiRetry: ApiRetryState | null = null,
  contextOverrides: Partial<ConversationRowRenderContext> = {},
): string {
  const baseUnit = buildConversationTurnRenderUnits(rows, { nowMs, sessionPhase: "running" })[0];
  if (!baseUnit) throw new Error("missing render unit");
  const unit = applyLiveWorkDuration(baseUnit, nowMs);
  const context: ConversationRowRenderContext = {
    workspacePath: "D:/Study/Code/Github/ZCode",
    theme: "dark",
    codePreviewSettings: DEFAULT_CODE_PREVIEW_SETTINGS,
    ...contextOverrides,
  };
  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale="zh-CN">
      <TooltipProvider>
        <ConversationTurnGroup unit={unit} context={context} apiRetry={apiRetry} />
      </TooltipProvider>
    </ZCodeIntlProvider>,
  );
}

function triggerLabel(html: string, key: string): string {
  const start = html.indexOf(`${TRIGGER_PREFIX}${key}"`);
  if (start < 0) throw new Error(`missing trigger ${key}`);
  const rest = html.slice(start);
  const match = LABEL_OPEN.exec(rest);
  if (!match) throw new Error(`missing label ${key}`);
  const labelStart = start + match.index + match[0].length;
  return html.slice(labelStart, html.indexOf("</span>", labelStart));
}

/** 标题元素本身的 HTML：只有它带 aria-expanded 与箭头。 */
function triggerHtml(html: string, key: string): string {
  const start = html.indexOf(`${TRIGGER_PREFIX}${key}"`);
  if (start < 0) throw new Error(`missing trigger ${key}`);
  return html.slice(start, html.indexOf("</button>", start));
}

/** 标题右侧有没有折叠箭头：有箭头才表示这块可以收起。 */
function triggerHasChevron(html: string, key: string): boolean {
  return triggerHtml(html, key).includes("lucide-chevron-right");
}

/** 轮尾那行运行态的可见文字：图标本身没有文本，只取带扫光的那一段。 */
function loadingSlotLabel(html: string): string {
  const start = html.indexOf('data-testid="chat-loading"');
  if (start < 0) throw new Error("missing loading slot");
  const match = /<span class="[^"]*zcode-working-shimmer[^"]*">/.exec(html.slice(start));
  if (!match) throw new Error("missing loading label");
  const textStart = start + match.index + match[0].length;
  return html.slice(textStart, html.indexOf("</span>", textStart));
}

/**
 * 一个动作备几条同义文案，标题按块和工时轮换。
 * 断言只认「这一组里的一条」，不锁死具体第几条，否则轮换一动测试就红。
 */
function expectActivity(html: string, key: string, activity: string): void {
  const labels = [1, 2, 3].map((n) => zhCN[`chat.workChunk.activity.${activity}.${n}`]);
  expect(labels).toContain(triggerLabel(html, key));
}

/** 轮尾那行的整段 HTML：从包住它的 span 开始，含外层文字色类。 */
function loadingSlotHtml(html: string): string {
  const marker = html.indexOf('data-testid="chat-loading"');
  if (marker < 0) throw new Error("missing loading slot");
  const start = html.lastIndexOf("<span class=", marker);
  return html.slice(start, html.indexOf("</div>", marker));
}

describe("重试状态沿用轮尾运行行", () => {
  const retry: ApiRetryState = {
    attempt: 1,
    maxAttempts: 11,
    nextRetryAt: STARTED_AT + TURN_ACTIVE_MS + 10_000,
    reasonCode: "rate_limit",
  };
  const statusClass = "inline-flex items-center gap-1.5 text-ui-base text-foreground-subtle";
  const spinnerClass = "size-3.5 shrink-0 animate-spin motion-reduce:animate-none";

  it.each([undefined, [{ attempt: 1, message: "HTTP 429" }]])(
    "有无失败记录都从第一次重试起展示相同的中性转圈与文字扫光：%j",
    (failures) => {
      const html = renderTurn(twoChunkRows(), undefined, { ...retry, failures });
      const marker = html.indexOf('data-zcode-chat-loading-slot="true"');
      expect(marker).toBeGreaterThanOrEqual(0);
      const slot = html.slice(marker, html.indexOf("</div>", marker));

      expect(slot).toContain(`class="${statusClass}" title="正在重试… 1/10"`);
      expect(slot).toContain("lucide-loader-circle");
      expect(slot).toContain(spinnerClass);
      expect(slot).toContain('<span class="zcode-working-shimmer">正在重试… 1/10</span>');
      expect(slot).not.toMatch(/h-7|px-1|font-medium|animated-gradient/);
      expect(slot).not.toMatch(/<svg[^>]*zcode-working-shimmer/);
      expect(slot.includes("<button")).toBe(Boolean(failures?.length));
      expect(slot).not.toContain("<ul");
      expect(html).not.toContain('data-testid="chat-loading"');
    },
  );

  it("关闭请求详情时，重试提示仍可见，恢复后省略思考档位", () => {
    const rows = twoChunkRows();
    rows[0] = runningHeader({
      lastRequestModel: { providerId: "fixture", modelId: "example-model", thinkingLevel: "high" },
    });
    const context = { showRequestDetails: false };
    const retrying = renderTurn(rows, undefined, retry, context);
    expect(retrying).toContain("继续");
    expect(retrying).toContain("正在重试… 1/10");

    const resumed = renderTurn(rows, undefined, null, context);
    expect(resumed).toContain("继续");
    expect(resumed).not.toContain("正在重试");
    expect(loadingSlotLabel(resumed)).toBe("example-model · 用时 14 分 6 秒 · 调用 2 次工具");
    expect(loadingSlotHtml(resumed)).toContain(statusClass);
    expect(loadingSlotHtml(resumed)).toContain(spinnerClass);
  });
});

it("折叠时不把 reasoning response 时长重复留在正文行", () => {
  const responseId = "assistant-response-1";
  const header = runningHeader({
    state: "completedSuccess",
    endedAt: STARTED_AT + TURN_ACTIVE_MS,
    activeMs: TURN_ACTIVE_MS,
  });
  const reasoning: ConversationRow = {
    rowId: 2,
    turnId: "t1",
    createdAt: STARTED_AT + 1_000,
    createdAtSeq: 2,
    kind: "reasoning",
    text: "thinking",
    state: "complete",
    assistantResponseId: responseId,
    assistantResponseDurationMs: 54_000,
  };
  const assistant: ConversationRow = {
    rowId: 3,
    turnId: "t1",
    createdAt: STARTED_AT + 55_000,
    createdAtSeq: 3,
    kind: "assistantText",
    text: "answer",
    state: "complete",
    assistantResponseId: responseId,
    assistantResponseDurationMs: 54_000,
  };
  const html = renderTurn([header, reasoning, assistant]);

  expect(triggerHtml(html, "t1")).toContain('aria-expanded="false"');
  expect(html).not.toContain('data-testid="conversation-row-duration-3"');
  expect(html).not.toContain("总 54 秒");
});

it("展开时 reasoning 行承载该 response 的耗时", () => {
  const reasoning: ConversationRow = {
    rowId: 2,
    turnId: "t1",
    createdAt: STARTED_AT + 1_000,
    createdAtSeq: 2,
    kind: "reasoning",
    text: "thinking",
    state: "complete",
    assistantResponseId: "assistant-response-1",
    assistantResponseDurationMs: 54_000,
  };
  const html = renderTurn([runningHeader(), reasoning]);

  expect(html).toContain('data-testid="conversation-row-duration-2"');
  expect(html).toContain("总 54 秒");
});

it.each(["running", "success"] as const)(
  "思考完成后工具为 %s 时，思考响应耗时和工具执行耗时都保留",
  (status) => {
    const rows: ConversationRow[] = [
      runningHeader(),
      {
        ...reasoningRow(2, STARTED_AT),
        kind: "reasoning",
        state: "complete",
        assistantResponseId: "response-1",
        assistantResponseTtftMs: 2_000,
        assistantResponseDurationMs: 54_000,
      },
      {
        ...toolRow(3, STARTED_AT + 54_000, STARTED_AT + 55_000, { toolName: "Read", status }),
        kind: "toolCall",
        assistantResponseId: "response-1",
        assistantResponseTtftMs: 2_000,
        assistantResponseDurationMs: 54_000,
        executionStartedAt: STARTED_AT + 54_000,
      },
    ];
    const html = renderTurn(rows, STARTED_AT + 55_000);
    expect(html).toContain('data-testid="conversation-row-duration-2"');
    expect(html).toContain("首 2 秒 · 总 54 秒");
    expect(html).toContain('data-testid="conversation-row-duration-3"');
    expect(html).toContain("首 2 秒 · 总 1 秒");

    const detailsHidden = renderTurn(rows, STARTED_AT + 55_000, null, {
      showRequestDetails: false,
    });
    expect(detailsHidden).toContain('data-row-id="2"');
    expect(detailsHidden).toContain('data-testid="chat-reasoning-trigger"');
    expect(detailsHidden).toContain("思考了 54 秒");
    expect(detailsHidden).not.toContain('data-testid="conversation-row-duration-2"');
    expect(detailsHidden).toContain('data-row-id="3"');
    expect(detailsHidden).not.toContain('data-testid="conversation-row-duration-3"');
  },
);

it("关闭请求详情时，同一响应只有最后一条可见思考行显示耗时", () => {
  const first: ReasoningRow = {
    ...reasoningRow(2, STARTED_AT),
    state: "complete",
    assistantResponseId: "response-1",
    assistantResponseDurationMs: 54_000,
  };
  const last = { ...first, rowId: 3, createdAtSeq: 3 };
  const html = renderTurn([runningHeader(), first, last], undefined, null, {
    messageStreamShowReasoning: true,
    showRequestDetails: false,
  });
  const titles = Array.from(
    html.matchAll(/data-reasoning-label="true">(?:<span[^>]*>)+([^<]+)<\/span>/g),
    ([, title]) => title,
  );
  expect(titles).toEqual(["思考", "思考了 54 秒"]);
});

it.each(["streaming", "complete"] as const)(
  "关闭请求详情时，尚在计时的 %s 思考行显示简洁标题",
  (state) => {
    const rows = [
      runningHeader(),
      {
        ...reasoningRow(2, STARTED_AT),
        state,
        assistantResponseStartedAt: STARTED_AT,
        assistantResponseTtftMs: 2_000,
      },
    ];
    const now = STARTED_AT + 5_000;
    expect(renderTurn(rows, now)).toContain("首 2 秒 · 总 5 秒");
    const hidden = renderTurn(rows, now, null, { showRequestDetails: false });
    expect(hidden).not.toContain('data-testid="conversation-row-duration-2"');
    expect(hidden).toContain('data-testid="chat-reasoning-trigger"');
    expect(hidden).toContain("思考了 5 秒");
    expect(renderTurn(rows, now + 2_000, null, { showRequestDetails: false })).toContain(
      "思考了 7 秒",
    );
    expect(renderTurn(rows, now + 2_000, null, { showRequestDetails: true })).toContain(
      "首 2 秒 · 总 7 秒",
    );
  },
);

it("只有首字耗时时，关闭请求详情的思考行沿用默认标题", () => {
  const rows = [
    runningHeader(),
    { ...reasoningRow(2, STARTED_AT), assistantResponseTtftMs: 2_000 },
  ];
  expect(renderTurn(rows)).toContain("首 2 秒");
  const hidden = renderTurn(rows, undefined, null, { showRequestDetails: false });
  expect(hidden).toContain("正在思考");
  expect(hidden).not.toContain("思考了");
  expect(hidden).not.toContain("首 2 秒");
});

it("只读分享展示思考行已持久化的耗时", () => {
  const rows: ConversationRow[] = [
    runningHeader(),
    {
      ...reasoningRow(2, STARTED_AT),
      state: "complete",
      assistantResponseTtftMs: 2_000,
      assistantResponseDurationMs: 5_000,
    },
  ];
  const html = renderToStaticMarkup(<ConversationShareReadonlyTimeline rows={rows} />);
  expect(html).toContain("首 2 秒 · 总 5 秒");
});

it.each([undefined, "tool-response", "answer-response"])(
  "正文不展示步骤耗时，不依赖 response 身份：%s",
  (assistantResponseId) => {
    const rows: ConversationRow[] = [
      runningHeader({ state: "completedSuccess", endedAt: STARTED_AT + TURN_ACTIVE_MS }),
      {
        ...toolRow(2, STARTED_AT + 1_000, STARTED_AT + 5_000, { toolName: "Read" }),
        kind: "toolCall",
        toolCallId: "read-1",
        toolName: "Read",
        status: "success",
        inputText: "{}",
        executionStartedAt: STARTED_AT + 1_000,
        endedAt: STARTED_AT + 5_000,
        assistantResponseId: "tool-response",
        assistantResponseDurationMs: 10_000,
      },
      {
        ...textRow(3),
        kind: "assistantText",
        text: "answer",
        state: "complete",
        assistantResponseId,
        assistantResponseDurationMs: 7_000,
      },
    ];
    const html = renderTurn(rows);
    expect(triggerHtml(html, "t1")).toContain('aria-expanded="false"');
    expect(html).not.toContain('data-testid="conversation-row-duration-2"');
    expect(html).not.toContain('data-testid="conversation-row-duration-3"');
    expect(html).toContain("answer");
    expect(html).toContain('aria-label="复制"');
  },
);

it("纯正文回复也不显示步骤耗时，正文和操作栏保留", () => {
  const html = renderTurn([
    runningHeader({ state: "completedSuccess", endedAt: STARTED_AT + 3_000 }),
    { ...textRow(2), assistantResponseTtftMs: 2_000, assistantResponseDurationMs: 2_000 },
  ]);
  expect(html).not.toContain('data-testid="conversation-row-duration-2"');
  expect(html).not.toContain("首 2 秒 · 总 2 秒");
  expect(html).toContain("继续");
  expect(html).toContain('aria-label="复制"');
  expect(triggerHasChevron(html, "t1")).toBe(false);
});

it("连续正文均不显示步骤耗时，正文和操作栏仍可见", () => {
  const rows: ConversationRow[] = [
    runningHeader({ state: "completedSuccess", endedAt: STARTED_AT + 9_000 }),
    toolRow(2, STARTED_AT + 1_000, STARTED_AT + 4_000),
    { ...textRow(3), text: "first-answer", assistantResponseDurationMs: 2_000 },
    { ...textRow(4), text: "second-answer", assistantResponseDurationMs: 3_000 },
  ];
  const html = renderTurn(rows);
  expect(html).not.toContain('data-testid="conversation-row-duration-3"');
  expect(html).not.toContain('data-testid="conversation-row-duration-4"');
  expect(html).toContain("first-answer");
  expect(html).toContain("second-answer");
  expect(html).toContain('aria-label="复制"');
});

it("多个工作块收起后，各自正文的耗时均隐藏", () => {
  const html = renderTurn([
    runningHeader({ state: "completedSuccess", endedAt: STARTED_AT + 12_000 }),
    toolRow(2, STARTED_AT + 1_000, STARTED_AT + 4_000),
    { ...textRow(3), assistantResponseDurationMs: 2_000 },
    toolRow(4, STARTED_AT + 6_000, STARTED_AT + 9_000),
    { ...textRow(5), assistantResponseDurationMs: 3_000 },
  ]);
  expect(triggerHtml(html, "t1")).toContain('aria-expanded="false"');
  expect(triggerHtml(html, "t1:chunk-1")).toContain('aria-expanded="false"');
  expect(html).not.toContain('data-testid="conversation-row-duration-3"');
  expect(html).not.toContain('data-testid="conversation-row-duration-5"');
});

it.each([false, true])("只读分享正文始终不显示步骤耗时：hasWork=%s", (hasWork) => {
  const rows: ConversationRow[] = [
    runningHeader({ state: "completedSuccess", endedAt: STARTED_AT + 9_000 }),
    ...(hasWork ? [toolRow(2, STARTED_AT + 1_000, STARTED_AT + 4_000)] : []),
    { ...textRow(3), text: "shared-answer", assistantResponseDurationMs: 2_000 },
  ];
  const html = renderToStaticMarkup(<ConversationShareReadonlyTimeline rows={rows} />);
  expect(html).not.toContain('data-testid="conversation-row-duration-3"');
  expect(html).toContain("shared-answer");
});

it("流式正文不显示步骤耗时，轮尾统计保留", () => {
  const assistant: ConversationRow = {
    rowId: 3,
    turnId: "t1",
    createdAt: STARTED_AT + 3_000,
    createdAtSeq: 3,
    kind: "assistantText",
    text: "继续",
    state: "streaming",
    assistantResponseStartedAt: STARTED_AT + 1_000,
  };
  const html = renderTurn(
    [runningHeader(), toolRow(2, STARTED_AT + 500, STARTED_AT + 700), assistant],
    STARTED_AT + 6_000,
  );

  expect(html).not.toContain('data-testid="conversation-row-duration-3"');
  expect(loadingSlotLabel(html)).toBe("用时 6 秒 · 调用 1 次工具");
  expect(loadingSlotLabel(renderTurn([runningHeader()], STARTED_AT + 6_000))).toBe("用时 6 秒");
});

it.each([
  ["high", " · 高"],
  ["off", " · 关闭"],
  [undefined, ""],
])("轮尾运行行显示实际请求的思考等级 %s", (thinkingLevel, expected) => {
  const rows = twoChunkRows();
  rows[0] = runningHeader({
    lastRequestModel: { providerId: "fixture", modelId: "free/deepseek-v4.1-flash", thinkingLevel },
  });
  expect(loadingSlotLabel(renderTurn(rows))).toBe(
    `free/deepseek-v4.1-flash${expected} · 用时 14 分 6 秒 · 调用 2 次工具`,
  );
  const hidden = renderTurn(rows, undefined, null, { showRequestDetails: false });
  expect(loadingSlotLabel(hidden)).toBe(
    "free/deepseek-v4.1-flash · 用时 14 分 6 秒 · 调用 2 次工具",
  );
  expect(loadingSlotHtml(hidden)).toContain("animate-spin");
});

it.each(["timelineOnly", "backgroundResult"] as const)(
  "轮尾 %s 布局也遵循显示请求情况设置",
  (layout) => {
    const requestModel = { providerId: "fixture", modelId: "example-model", thinkingLevel: "high" };
    const rows: ConversationRow[] =
      layout === "timelineOnly"
        ? [
            runningHeader({ lastRequestModel: requestModel }),
            {
              rowId: 2,
              turnId: "t1",
              createdAt: STARTED_AT + 1_000,
              createdAtSeq: 2,
              kind: "timelineMarker",
              lane: "assistantWork",
              marker: { type: "compact", origin: "manual", status: "success" },
            },
          ]
        : [
            runningHeader({
              origin: "backgroundResult",
              originMeta: { backgroundSource: "bash", title: "后台结果", workId: "bg-1" },
              lastRequestModel: requestModel,
            }),
            textRow(2),
          ];
    const visible = renderTurn(rows);
    if (layout === "backgroundResult") expect(visible).toContain("后台结果");
    expect(loadingSlotLabel(visible)).toBe("example-model · 高 · 用时 14 分 6 秒");
    const hidden = renderTurn(rows, undefined, null, { showRequestDetails: false });
    expect(loadingSlotLabel(hidden)).toBe("example-model · 用时 14 分 6 秒");
  },
);

describe("工作块折叠标题的工时口径", () => {
  it("整轮还在跑时，工作块标题报当前动作，工时和次数只报在轮尾", () => {
    const html = renderTurn(twoChunkRows());

    // 跑着的那一块报当前动作，不报工时和次数。
    expectActivity(html, "t1:chunk-1", "commands");
    // 默认展开，箭头随时可点：运行中也能收起。
    expect(triggerHtml(html, "t1:chunk-1")).toContain('aria-expanded="true"');
    expect(triggerHasChevron(html, "t1:chunk-1")).toBe(true);
    // 顶部那一块早就结束了：只报这次工具调用，不再顶着整轮累计工时走秒。
    expect(triggerLabel(html, "t1")).toBe("调用 1 次工具");
    // 轮尾按整轮累计：转圈图标 + 净工时 + 两次工具调用，不再写「工作中」。
    expect(loadingSlotLabel(html)).toBe("用时 14 分 6 秒 · 调用 2 次工具");
    expect(html).not.toContain("工作中");
    // 文字仍走中性扫光（与工作块标题同一套色阶），图标实色转圈。
    const slot = loadingSlotHtml(html);
    expect(slot).toContain("zcode-working-shimmer");
    expect(slot).not.toContain("zcode-working-shimmer-run");
    expect(slot).toContain("text-foreground-subtle");
    expect(slot).toContain("animate-spin");
  });

  it("顶部已结束的块不随时间走秒", () => {
    const early = triggerLabel(renderTurn(twoChunkRows(), STARTED_AT + 60_000), "t1");
    const late = triggerLabel(renderTurn(twoChunkRows()), "t1");

    expect(early).toBe("调用 1 次工具");
    expect(late).toBe(early);
  });

  it("轮结束后计时停住，每块只报自己的工具数和跨度", () => {
    const html = renderTurn([
      runningHeader({ state: "completedSuccess", endedAt: STARTED_AT + TURN_ACTIVE_MS }),
      toolRow(2, STARTED_AT + 1_000, STARTED_AT + 1_400),
      textRow(3),
      toolRow(4, STARTED_AT + 840_000, STARTED_AT + 845_000),
    ]);

    expect(html).not.toContain("chat-loading");
    expect(triggerLabel(html, "t1")).toBe("调用 1 次工具");
    expect(triggerLabel(html, "t1:chunk-1")).toBe("调用 1 次工具，工作 5 秒");
    // 结束后块默认收起，但标题仍可点开。
    expect(triggerHtml(html, "t1")).toContain('aria-expanded="false"');
    expect(triggerHasChevron(html, "t1:chunk-1")).toBe(true);
  });

  it("块内最后一条在思考时，标题报「正在思考」", () => {
    const html = renderTurn([runningHeader(), reasoningRow(2, STARTED_AT + 1_000)]);

    expectActivity(html, "t1", "thinking");
  });

  it("工具后面的空思考行不把标题带成「正在思考」", () => {
    const html = renderTurn([
      runningHeader(),
      toolRow(2, STARTED_AT + 1_000, STARTED_AT + 1_400, { toolName: "Read" }),
      emptyReasoningRow(3),
    ]);

    // 空的 reasoning block 不渲染，也不能把标题从工具动作改成「正在思考」。
    expectActivity(html, "t1", "read");
  });

  it("工具还在跑时，后面跟着的思考行不抢走标题", () => {
    const html = renderTurn([
      runningHeader(),
      toolRow(2, STARTED_AT + 1_000, STARTED_AT + 1_400, { toolName: "Read", status: "running" }),
      reasoningRow(3, STARTED_AT + 2_000),
    ]);

    expectActivity(html, "t1", "read");
  });

  it("explore 子工具已经落定时，标题仍报它的动作", () => {
    const html = renderTurn([
      runningHeader(),
      toolRow(2, STARTED_AT + 1_000, STARTED_AT + 1_400, { toolName: "Grep" }),
      toolRow(3, STARTED_AT + 2_000, STARTED_AT + 2_400, { toolName: "Read" }),
    ]);

    // 父阶段还在跑，子工具先 success：报的是读文件，不是退回去说思考。
    expectActivity(html, "t1", "read");
  });

  it("同一块跑久了会换一句，同一个工时不会抖", () => {
    const at = (elapsedMs: number) =>
      triggerLabel(renderTurn(twoChunkRows(), STARTED_AT + elapsedMs), "t1:chunk-1");

    // 同一个工时重算两次得到同一句：轮换不能取随机数，否则每秒重渲染都在闪。
    expect(at(10_000)).toBe(at(10_000));
    // 跑过一个轮换周期就换一句。
    expect(at(18_000)).not.toBe(at(10_000));
  });

  it("连着跑三个周期，三句都轮得到", () => {
    const seen = new Set(
      [0, 1, 2].map((step) =>
        triggerLabel(renderTurn(twoChunkRows(), STARTED_AT + 10_000 + step * 8_000), "t1:chunk-1"),
      ),
    );

    expect(seen.size).toBe(3);
  });

  it("参数还在流时标题说「准备」，不是「正在」", () => {
    const html = renderTurn([
      runningHeader(),
      toolRow(2, STARTED_AT + 1_000, STARTED_AT + 1_400, {
        toolName: "Read",
        status: "inputStreaming",
      }),
    ]);

    expect(triggerLabel(html, "t1")).toBe("准备读取文件");
  });

  it("不同工具报不同动作", () => {
    const grep = renderTurn([
      runningHeader(),
      toolRow(2, STARTED_AT + 1_000, STARTED_AT + 1_400, { toolName: "Grep", status: "running" }),
    ]);
    expectActivity(grep, "t1", "search");

    const agent = renderTurn([
      runningHeader(),
      toolRow(2, STARTED_AT + 1_000, STARTED_AT + 1_400, { toolName: "Agent", status: "running" }),
    ]);
    expectActivity(agent, "t1", "subagents");
  });

  it("没登记的工具名回退成「正在调用工具」", () => {
    const html = renderTurn([
      runningHeader(),
      toolRow(2, STARTED_AT + 1_000, STARTED_AT + 1_400, {
        toolName: "SomeUnknownTool",
        status: "running",
      }),
    ]);

    expectActivity(html, "t1", "tools");
  });

  it("还没有工具块时，状态行报当前动作，统计只在轮尾", () => {
    const html = renderTurn([runningHeader(), textRow(2)]);

    // 没有可折叠块可切：这一行只报动作，不报工时和次数。
    expectActivity(html, "t1", "answer");
    // 这一轮没有工具调用：轮尾只剩时长。
    expect(loadingSlotLabel(html)).toBe("用时 14 分 6 秒");
  });

  it("process 通知留在同一块里当状态行，不切开工作区也不上屏原始 XML", () => {
    const notice: ConversationRow = {
      rowId: 3,
      turnId: "t1",
      createdAt: STARTED_AT + 2_000,
      createdAtSeq: 3,
      kind: "assistantText",
      text: '<process_event type="log_match" kind="log_match">\n  <summary>Process "dev" matched log pattern "ready" on stdout.</summary>\n  <matched_line>ready</matched_line>\n</process_event>',
      state: "complete",
    };
    const html = renderTurn([
      runningHeader(),
      toolRow(2, STARTED_AT + 1_000, STARTED_AT + 1_400),
      notice,
      toolRow(4, STARTED_AT + 840_000, STARTED_AT + 845_000, { status: "running" }),
    ]);

    // 还是同一块：没有因为通知再切一个「调用 N 次工具」出来。
    expect(html).toContain(`${TRIGGER_PREFIX}t1"`);
    expect(html).not.toContain(`${TRIGGER_PREFIX}t1:chunk-1"`);
    // 只画 summary，且带自己的图标列。
    expect(html).toContain("matched log pattern &quot;ready&quot; on stdout.");
    expect(html).toContain("lucide-activity");
    // 原始 XML 不上屏。
    expect(html).not.toContain("process_event");
    expect(html).not.toContain("matched_line");
  });
});
