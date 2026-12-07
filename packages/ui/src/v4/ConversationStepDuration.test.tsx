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
  hasVisibleOwnedConversationStepDuration,
  resolveAssistantResponseDurationOwnerRowIds,
} from "@/v4/ConversationStepDuration.js";

function render(element: React.ReactNode, locale: "zh-CN" | "en-US" = "zh-CN"): string {
  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale={locale}>{element}</ZCodeIntlProvider>,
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
  it.each([
    [
      "zh-CN",
      "首 2 秒",
      "总 32 秒",
      "首 2 秒 · 总 32 秒",
      "首字耗时 2 秒",
      "响应总耗时 32 秒",
      "首字耗时 2 秒；响应总耗时 32 秒",
    ],
    [
      "en-US",
      "First 2s",
      "Total 32s",
      "First 2s · Total 32s",
      "Time to first token 2s",
      "Response total 32s",
      "Time to first token 2s; response total 32s",
    ],
  ] as const)(
    "omits missing measurements in %s text and aria labels",
    (locale, first, total, both, firstAria, totalAria, bothAria) => {
      for (const [measurements, text, aria] of [
        [{ assistantResponseTtftMs: 2_000 }, first, firstAria],
        [{ assistantResponseDurationMs: 32_000 }, total, totalAria],
        [{ assistantResponseTtftMs: 2_000, assistantResponseDurationMs: 32_000 }, both, bothAria],
      ] as const) {
        const html = render(<ConversationStepDuration row={reasoningRow(measurements)} />, locale);
        expect(visibleText(html)).toBe(text);
        expect(html).toContain(`aria-label="${aria}"`);
      }
      expect(render(<ConversationStepDuration row={reasoningRow()} />, locale)).toBe("");
    },
  );

  it.each([
    ["zh-CN", "总 32 秒", "执行总耗时 32 秒", "首 1 秒", "首字耗时 1 秒"],
    ["en-US", "Total 32s", "Execution total 32s", "First 1s", "Time to first token 1s"],
  ] as const)(
    "preserves execution total semantics and measured zero TTFT in %s",
    (locale, total, totalAria, first, firstAria) => {
      const html = render(
        <ConversationStepDuration
          row={toolRow(2, { executionStartedAt: 1_000, endedAt: 33_000 })}
        />,
        locale,
      );
      expect(visibleText(html)).toBe(total);
      expect(html).toContain(`aria-label="${totalAria}"`);
      const zeroHtml = render(
        <ConversationStepDuration row={reasoningRow({ assistantResponseTtftMs: 0 })} />,
        locale,
      );
      expect(visibleText(zeroHtml)).toBe(first);
      expect(zeroHtml).toContain(`aria-label="${firstAria}"`);
    },
  );

  it("renders response TTFT with its total and keeps TTFT fixed while total ticks", () => {
    const row = reasoningRow({
      state: "complete",
      assistantResponseTtftMs: 2_000,
      assistantResponseStartedAt: 1_000,
    });
    expect(visibleText(render(<ConversationStepDuration row={row} nowMs={6_000} />))).toBe(
      "首 2 秒 · 总 5 秒",
    );
    expect(visibleText(render(<ConversationStepDuration row={row} nowMs={9_000} />))).toBe(
      "首 2 秒 · 总 8 秒",
    );
  });

  it("keeps the same TTFT when the tool switches to execution timing", () => {
    const row = toolRow(2, {
      status: "inputStreaming",
      assistantResponseTtftMs: 2_000,
      assistantResponseStartedAt: 1_000,
    });
    expect(visibleText(render(<ConversationStepDuration row={row} nowMs={6_000} />))).toBe(
      "首 2 秒 · 总 5 秒",
    );
    expect(
      visibleText(
        render(
          <ConversationStepDuration
            row={{ ...row, status: "running", executionStartedAt: 6_000 }}
            nowMs={9_000}
          />,
        ),
      ),
    ).toBe("首 2 秒 · 总 3 秒");
  });

  it("shows measured TTFT without inventing a missing total", () => {
    const row = reasoningRow({ state: "complete", assistantResponseTtftMs: 2_000 });
    expect(visibleText(render(<ConversationStepDuration row={row} />))).toBe("首 2 秒");
  });

  it("localizes the label and explains the two clocks accessibly", () => {
    const html = renderToStaticMarkup(
      <ZCodeIntlProvider initialLocale="en-US">
        <ConversationStepDuration
          row={toolRow(2, {
            assistantResponseTtftMs: 2_000,
            executionStartedAt: 4_000,
            endedAt: 7_000,
          })}
        />
      </ZCodeIntlProvider>,
    );
    expect(visibleText(html)).toBe("First 2s · Total 3s");
    expect(html).toContain('aria-label="Time to first token 2s; execution total 3s"');
  });

  it("does not clamp model TTFT to the shorter local tool execution", () => {
    const html = render(
      <ConversationStepDuration
        row={toolRow(2, {
          assistantResponseTtftMs: 12_000,
          executionStartedAt: 20_000,
          endedAt: 24_000,
        })}
      />,
    );
    expect(visibleText(html)).toBe("首 12 秒 · 总 4 秒");
  });

  it("keeps TTFT-only response labels inside their work-row owner", () => {
    const owners = resolveAssistantResponseDurationOwnerRowIds(
      [
        reasoningRow({
          rowId: 4,
          state: "complete",
          assistantResponseId: "a1",
          assistantResponseTtftMs: 2000,
        }),
        assistantRow({ rowId: 9, assistantResponseId: "a1", assistantResponseTtftMs: 2000 }),
      ],
      () => true,
    );
    expect([...owners]).toEqual([4]);
  });

  it("renders the final reasoning response duration on its row", () => {
    const html = render(
      <ConversationStepDuration
        row={reasoningRow({ state: "complete", assistantResponseDurationMs: 2_000 })}
      />,
    );

    expect(html).toContain("总 2 秒");
    expect(html).toContain("text-ui-base");
    expect(html).toContain('data-testid="conversation-row-duration-6"');
  });

  it("ticks only while a measured assistant response is active", () => {
    const row = reasoningRow({
      state: "streaming",
      assistantResponseStartedAt: 2_000,
    });

    expect(render(<ConversationStepDuration row={row} nowMs={7_000} />)).toContain("总 5 秒");
    expect(render(<ConversationStepDuration row={reasoningRow()} nowMs={7_000} />)).toBe("");
  });

  it("keeps elapsed time ticking after a reasoning segment ends while its response is open", () => {
    const row = reasoningRow({
      state: "complete",
      assistantResponseStartedAt: 2_000,
    });

    expect(render(<ConversationStepDuration row={row} nowMs={7_000} />)).toContain("总 5 秒");
  });

  it("assigns each response duration to its last visible reasoning row", () => {
    const owners = resolveAssistantResponseDurationOwnerRowIds(
      [
        reasoningRow({
          rowId: 4,
          assistantResponseId: "response-1",
          assistantResponseDurationMs: 54_000,
        }),
        reasoningRow({
          rowId: 5,
          assistantResponseId: "response-1",
          assistantResponseDurationMs: 54_000,
        }),
        assistantRow({
          rowId: 7,
          assistantResponseId: "response-1",
          assistantResponseDurationMs: 54_000,
        }),
      ],
      () => true,
    );

    expect([...owners]).toEqual([5]);
  });

  it.each(["inputStreaming", "running", "success"] as const)(
    "keeps completed reasoning as response owner when its tool is %s",
    (status) => {
      const reasoning = reasoningRow({
        rowId: 4,
        state: "complete",
        assistantResponseId: "response-1",
        assistantResponseStartedAt: status === "inputStreaming" ? 1_000 : undefined,
        assistantResponseDurationMs: status === "inputStreaming" ? undefined : 54_000,
        assistantResponseTtftMs: 2_000,
      });
      const tool = toolRow(8, {
        status,
        assistantResponseId: "response-1",
        assistantResponseTtftMs: 2_000,
        assistantResponseStartedAt: status === "inputStreaming" ? 1_000 : undefined,
        assistantResponseDurationMs: status === "inputStreaming" ? undefined : 54_000,
        executionStartedAt: status === "inputStreaming" ? undefined : 55_000,
        endedAt: status === "success" ? 56_000 : undefined,
      });
      const owners = resolveAssistantResponseDurationOwnerRowIds(
        [
          reasoning,
          tool,
          assistantRow({ assistantResponseId: "response-1", assistantResponseTtftMs: 2_000 }),
        ],
        () => true,
        55_000,
      );
      expect([...owners]).toEqual([4]);
      expect(hasVisibleOwnedConversationStepDuration(reasoning, owners, 55_000)).toBe(true);
      expect(hasVisibleOwnedConversationStepDuration(tool, owners, 56_000)).toBe(
        status !== "inputStreaming",
      );
    },
  );

  it("assigns a response-stage tool duration to the tool row", () => {
    const owners = resolveAssistantResponseDurationOwnerRowIds(
      [
        toolRow(8, {
          status: "pendingApproval",
          assistantResponseId: "response-1",
          assistantResponseDurationMs: 54_000,
        }),
        assistantRow({
          rowId: 7,
          assistantResponseId: "response-1",
          assistantResponseDurationMs: 54_000,
        }),
      ],
      () => true,
    );

    expect([...owners]).toEqual([8]);
  });

  it("keeps execution duration visible when the tool does not own response duration", () => {
    const row = toolRow(8, {
      status: "success",
      assistantResponseId: "response-1",
      assistantResponseDurationMs: 54_000,
      executionStartedAt: 2_000,
      endedAt: 5_000,
    });

    expect(hasVisibleOwnedConversationStepDuration(row, new Set<number>(), 6_000)).toBe(true);
    expect(
      hasVisibleOwnedConversationStepDuration(
        { ...row, executionStartedAt: undefined, endedAt: undefined },
        new Set<number>(),
        6_000,
      ),
    ).toBe(false);
  });

  it("does not move a tool response duration back to the body when execution starts", () => {
    const owners = resolveAssistantResponseDurationOwnerRowIds(
      [
        toolRow(8, {
          status: "success",
          assistantResponseId: "response-1",
          assistantResponseDurationMs: 10_000,
          executionStartedAt: 2_000,
          endedAt: 6_000,
        }),
        assistantRow({
          rowId: 9,
          assistantResponseId: "response-1",
          assistantResponseDurationMs: 10_000,
        }),
      ],
      () => true,
    );
    expect([...owners]).toEqual([8]);
  });

  it("shows measured duration for a legacy TodoWrite tool row", () => {
    const owners = resolveAssistantResponseDurationOwnerRowIds(
      [
        toolRow(8, {
          toolName: "TodoWrite",
          assistantResponseId: "response-1",
          assistantResponseDurationMs: 10_000,
        }),
        assistantRow({
          rowId: 9,
          assistantResponseId: "response-1",
          assistantResponseDurationMs: 10_000,
        }),
      ],
      () => true,
    );
    expect([...owners]).toEqual([8]);
  });

  it("preserves measured legacy rows without guessing response identity", () => {
    const owners = resolveAssistantResponseDurationOwnerRowIds(
      [
        reasoningRow({ rowId: 4, assistantResponseDurationMs: 10_000 }),
        assistantRow({ rowId: 9, assistantResponseDurationMs: 10_000 }),
      ],
      () => true,
    );
    expect([...owners]).toEqual([4]);
  });

  it("does not fall back to assistant text when no reasoning row is visible", () => {
    const owners = resolveAssistantResponseDurationOwnerRowIds(
      [
        reasoningRow({
          rowId: 4,
          assistantResponseId: "response-1",
          assistantResponseDurationMs: 54_000,
        }),
        assistantRow({
          rowId: 7,
          assistantResponseId: "response-1",
          assistantResponseDurationMs: 54_000,
        }),
      ],
      () => false,
    );

    expect([...owners]).toEqual([]);
  });

  it.each([undefined, "body-response"])(
    "never assigns duration ownership to standalone body: %s",
    (assistantResponseId) => {
      const owners = resolveAssistantResponseDurationOwnerRowIds(
        [
          assistantRow({
            assistantResponseId,
            assistantResponseTtftMs: 2_000,
            assistantResponseDurationMs: 32_000,
          }),
        ],
        () => true,
      );
      expect([...owners]).toEqual([]);
    },
  );

  it("shows live response time while tool arguments are streaming", () => {
    const row = toolRow(4, {
      status: "inputStreaming",
      assistantResponseStartedAt: 2_000,
    });

    expect(render(<ConversationStepDuration row={row} nowMs={4_000} />)).toContain("总 2 秒");
  });

  it("shows a live tool execution duration while the tool is running", () => {
    const row = toolRow(5, { status: "running", executionStartedAt: 2_000 });

    expect(render(<ConversationStepDuration row={row} nowMs={6_000} />)).toContain("总 4 秒");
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
    expect(trigger).toContain("总 5 秒");
    expect(trigger).not.toContain("总 2 秒");
    expect(trigger).not.toContain("animated-gradient-text");
    expect(visibleText(trigger!).match(/总/gu)).toHaveLength(1);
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
    const responseHtml = render(<ConversationStepDuration row={responseRow} nowMs={4_000} />);
    const approvalRow = toolRow(8, {
      status: "pendingApproval",
      startedAt: 1_000,
      assistantResponseStartedAt: 2_000,
    });
    const approvalHtml = render(<ConversationStepDuration row={approvalRow} nowMs={4_000} />);
    const runningRow = toolRow(7, {
      status: "running",
      assistantResponseDurationMs: 5_000,
      startedAt: 1_000,
      executionStartedAt: 4_000,
    });
    const executionHtml = render(<ConversationStepDuration row={runningRow} nowMs={7_000} />);

    expect(visibleText(responseHtml)).toBe("总 2 秒");
    expect(visibleText(responseHtml)).not.toContain("响应耗时");
    expect(visibleText(approvalHtml)).toBe("总 2 秒");
    expect(visibleText(approvalHtml)).not.toContain("响应耗时");
    expect(visibleText(executionHtml)).toBe("总 3 秒");
    expect(visibleText(executionHtml)).not.toContain("5 秒");
    expect(visibleText(executionHtml)).not.toContain("执行耗时");
  });

  it("uses only execution time for the total once a tool starts", () => {
    const row = toolRow(3, {
      assistantResponseDurationMs: 2_000,
      startedAt: 1_000,
      executionStartedAt: 4_000,
      endedAt: 7_000,
    });
    const html = render(<ConversationStepDuration row={row} />);

    expect(visibleText(html)).toBe("总 3 秒");
    expect(visibleText(html)).not.toContain("2 秒");
  });

  it("places tool duration after its label and limits argument summary width", () => {
    const html = render(
      <ToolSummaryInlineAfterKindLabelContext.Provider
        value={
          <span
            className="shrink-0 whitespace-nowrap text-ui-base"
            data-testid="inline-tool-duration"
          >
            总 2 秒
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
    expect(html.indexOf("Write")).toBeLessThan(html.indexOf("总 2 秒"));
    expect(html.indexOf("总 2 秒")).toBeLessThan(html.indexOf("src/long-file-name.ts"));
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

    expect(render(<ConversationStepDuration row={historicalRow} />)).toBe("");
    expect(render(<ConversationStepDuration row={runningLegacyRow} nowMs={5_000} />)).toBe("");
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
