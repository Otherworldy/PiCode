import type {
  AssistantTextRow,
  ReasoningRow,
  ToolCallRow,
} from "@picode/shared/picode-protocol-v4";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ToolSummaryInlineAfterKindLabelContext,
  ToolSummaryRow,
} from "@/ToolCallBlocks/ToolSummaryRow.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { Reasoning, ReasoningTrigger } from "@/components/ai-elements/reasoning.js";
import {
  ConversationGroupedToolDurations,
  ConversationStepDuration,
} from "@/v4/ConversationStepDuration.js";

function render(element: React.ReactNode): string {
  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale="zh-CN">{element}</ZCodeIntlProvider>,
  );
}

function visibleText(html: string): string {
  return html.replace(/<[^>]*>/gu, "");
}

function assistantRow(overrides: Partial<AssistantTextRow> = {}): AssistantTextRow {
  return {
    rowId: 1,
    turnId: "t1",
    createdAt: 1_000,
    createdAtSeq: 1,
    kind: "assistantText",
    text: "answer",
    state: "complete",
    ...overrides,
  };
}

function reasoningRow(overrides: Partial<ReasoningRow> = {}): ReasoningRow {
  return {
    rowId: 6,
    turnId: "t1",
    createdAt: 1_000,
    createdAtSeq: 6,
    kind: "reasoning",
    text: "thinking",
    state: "streaming",
    ...overrides,
  };
}

function toolRow(rowId: number, overrides: Partial<ToolCallRow> = {}): ToolCallRow {
  return {
    rowId,
    turnId: "t1",
    createdAt: 1_000,
    createdAtSeq: rowId,
    kind: "toolCall",
    toolCallId: `call-${rowId}`,
    toolName: rowId === 2 ? "Read" : "Bash",
    status: "success",
    inputText: "",
    ...overrides,
  };
}

describe("ConversationStepDuration", () => {
  it("renders the final assistant response duration on its row", () => {
    const html = render(
      <ConversationStepDuration row={assistantRow({ assistantResponseDurationMs: 2_000 })} />,
    );

    expect(html).toContain("用时 2 秒");
    expect(html).toContain("text-ui-base");
    expect(html).toContain('data-testid="conversation-row-duration-1"');
  });

  it("ticks only while a measured assistant response is active", () => {
    const row = assistantRow({
      state: "streaming",
      assistantResponseStartedAt: 2_000,
    });

    expect(render(<ConversationStepDuration row={row} nowMs={7_000} />)).toContain("用时 5 秒");
    expect(render(<ConversationStepDuration row={assistantRow()} nowMs={7_000} />)).toBe("");
  });

  it("shows live response time while tool arguments are streaming", () => {
    const row = toolRow(4, {
      status: "inputStreaming",
      assistantResponseStartedAt: 2_000,
    });

    expect(render(<ConversationStepDuration row={row} nowMs={4_000} />)).toContain("用时 2 秒");
  });

  it("shows a live tool execution duration while the tool is running", () => {
    const row = toolRow(5, { status: "running", executionStartedAt: 2_000 });

    expect(render(<ConversationStepDuration row={row} nowMs={6_000} />)).toContain("用时 4 秒");
  });

  it("renders only the row-owned reasoning duration when component timing is disabled", () => {
    const html = render(
      <Reasoning isStreaming duration={2} manageDuration={false}>
        <ReasoningTrigger
          streamingText="Inspecting the change"
          trailing={
            <span data-testid="inline-step-duration">
              <ConversationStepDuration
                row={reasoningRow({ assistantResponseStartedAt: 2_000 })}
                nowMs={7_000}
              />
            </span>
          }
        />
      </Reasoning>,
    );
    const trigger = html.match(/<button[\s\S]*?<\/button>/u)?.[0];

    expect(trigger).toBeDefined();
    expect(trigger).toContain("用时 5 秒");
    expect(trigger).not.toContain("用时 2 秒");
    expect(trigger).not.toContain("animated-gradient-text");
    expect(trigger!.match(/用时/gu)).toHaveLength(1);
    expect(trigger!.indexOf('data-reasoning-label="true"')).toBeLessThan(
      trigger!.indexOf('data-testid="inline-step-duration"'),
    );
    expect(trigger!.indexOf('data-testid="inline-step-duration"')).toBeLessThan(
      trigger!.indexOf("data-reasoning-streaming-line"),
    );
  });

  it("keeps the reasoning duration visible in the collapsed trigger", () => {
    const html = render(
      <Reasoning isStreaming duration={3} defaultOpen={false}>
        <ReasoningTrigger />
      </Reasoning>,
    );

    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("用时 3 秒");
  });

  it("shows response time before tool execution, then switches to execution time", () => {
    const responseRow = toolRow(7, {
      status: "inputStreaming",
      startedAt: 1_000,
      assistantResponseStartedAt: 2_000,
    });
    const responseHtml = render(
      <ConversationStepDuration row={responseRow} nowMs={4_000} compactToolDuration />,
    );
    const approvalRow = toolRow(8, {
      status: "pendingApproval",
      startedAt: 1_000,
      assistantResponseStartedAt: 2_000,
    });
    const approvalHtml = render(
      <ConversationStepDuration row={approvalRow} nowMs={4_000} compactToolDuration />,
    );
    const runningRow = toolRow(7, {
      status: "running",
      assistantResponseDurationMs: 5_000,
      startedAt: 1_000,
      executionStartedAt: 4_000,
    });
    const executionHtml = render(
      <ConversationStepDuration row={runningRow} nowMs={7_000} compactToolDuration />,
    );

    expect(visibleText(responseHtml)).toBe("用时 2 秒");
    expect(visibleText(responseHtml)).not.toContain("响应耗时");
    expect(visibleText(approvalHtml)).toBe("用时 2 秒");
    expect(visibleText(approvalHtml)).not.toContain("响应耗时");
    expect(visibleText(executionHtml)).toBe("用时 3 秒");
    expect(visibleText(executionHtml)).not.toContain("5 秒");
    expect(visibleText(executionHtml)).not.toContain("执行耗时");
  });

  it("keeps model response time separate from tool execution time", () => {
    const row = toolRow(3, {
      assistantResponseDurationMs: 2_000,
      startedAt: 1_000,
      executionStartedAt: 4_000,
      endedAt: 7_000,
    });
    const html = render(<ConversationStepDuration row={row} />);

    expect(html).toContain("用时 2 秒");
    expect(html).toContain("用时 3 秒");
  });

  it("places tool duration after its label and limits argument summary width", () => {
    const html = render(
      <ToolSummaryInlineAfterKindLabelContext.Provider
        value={
          <span
            className="shrink-0 whitespace-nowrap text-ui-base"
            data-testid="inline-tool-duration"
          >
            用时 2 秒
          </span>
        }
      >
        <ToolSummaryRow
          animateContent={false}
          canToggle={false}
          contentKey="call-inline"
          disableContentAnimation
          forceOpen={false}
          icon={null}
          isExpanded={false}
          kindLabel="Write"
          kindLabelClassName=""
          primaryText={<span className="truncate">src/long-file-name.ts</span>}
          showIcon={false}
          toggleAriaLabel="Toggle details"
          toolId="call-inline"
        />
      </ToolSummaryInlineAfterKindLabelContext.Provider>,
    );
    const contentStart = html.indexOf('class="tool-summary-content');

    expect(contentStart).toBeGreaterThanOrEqual(0);
    expect(html.indexOf("Write")).toBeLessThan(html.indexOf("用时 2 秒"));
    expect(html.indexOf("用时 2 秒")).toBeLessThan(html.indexOf("src/long-file-name.ts"));
    expect(html).toContain("max-w-[80cqw]");
    expect(html).toContain("overflow-hidden");
  });

  it("shows one duration per child tool in a grouped card", () => {
    const html = render(
      <ConversationGroupedToolDurations
        rows={[
          toolRow(2, { toolName: "Read", executionStartedAt: 1_000, endedAt: 3_000 }),
          toolRow(3, { toolName: "Bash", executionStartedAt: 2_000, endedAt: 6_000 }),
        ]}
      />,
    );

    expect(html).toContain('data-testid="conversation-row-duration-2"');
    expect(html).toContain('data-testid="conversation-row-duration-3"');
    expect(visibleText(html)).toContain("2 秒");
    expect(visibleText(html)).toContain("4 秒");
    expect(visibleText(html)).not.toContain("执行耗时");
  });

  it("does not reuse a legacy tool row start as an execution boundary", () => {
    const historicalRow = toolRow(8, {
      status: "success",
      startedAt: 1_000,
      endedAt: 5_000,
    });
    const runningLegacyRow = toolRow(9, {
      status: "running",
      assistantResponseStartedAt: 1_000,
      startedAt: 2_000,
    });

    expect(render(<ConversationStepDuration row={historicalRow} compactToolDuration />)).toBe("");
    expect(
      render(<ConversationStepDuration row={runningLegacyRow} nowMs={5_000} compactToolDuration />),
    ).toBe("");
  });

  it("does not turn equal or absent execution boundaries into a zero-duration label", () => {
    expect(
      render(
        <ConversationStepDuration
          row={toolRow(2, { executionStartedAt: 4_000, endedAt: 4_000 })}
        />,
      ),
    ).toBe("");
    expect(render(<ConversationStepDuration row={toolRow(3)} />)).toBe("");
  });
});
