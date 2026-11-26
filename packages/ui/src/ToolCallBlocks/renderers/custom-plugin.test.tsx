import { Emitter } from "@picode/rpc";
import type { IServiceAccessor, INativePluginGuiService } from "@picode/services";
import type { IPlatformService } from "@picode/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { PlatformProvider } from "@/hooks/usePlatform.js";
import { ServiceProvider } from "@/hooks/useServices.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import {
  PluginGuiDirectoryProvider,
  type PluginGuiContribution,
  type PluginGuiSurfaceSnapshot,
  type PluginGuiToolLabel,
} from "@/native-plugin-gui/index.js";
import { guiSurfaceKeyOf } from "@/native-plugin-gui/domain/directoryState.js";
import { ToolCallBlock } from "@/ToolCallBlocks.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "@/lib/codePreviewSettings.js";

function renderToolCall(input: {
  toolName: string;
  toolInput: unknown;
  toolOutput?: unknown;
  contributions?: PluginGuiContribution[];
  surfaces?: Record<string, PluginGuiSurfaceSnapshot>;
  toolLabels?: Readonly<Record<string, PluginGuiToolLabel>>;
  locale?: "zh-CN" | "en-US";
}) {
  const emitter = new Emitter<any>();
  const guiService: INativePluginGuiService = {
    request: vi.fn(async () => ({
      status: "contributions" as const,
      contributions: input.contributions ?? [],
      ...(input.toolLabels ? { toolLabels: input.toolLabels } : {}),
    })),
    onGuiEvent: () => emitter.event,
  };
  const services = { nativePluginGuiService: guiService } as unknown as IServiceAccessor;
  const platform = {
    resolveNativePluginPageOrigin: async () => "picode-native-page://win-1",
  } as unknown as IPlatformService;

  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale={input.locale ?? "zh-CN"}>
      <ServiceProvider services={services}>
        <PlatformProvider platform={platform}>
          <TooltipProvider>
            <PluginGuiDirectoryProvider
              activeSessionId="sess-1"
              initialContributions={input.contributions}
              initialSurfaces={input.surfaces}
              initialToolLabels={input.toolLabels}
              workspace={{ workspacePath: "/repo", workspaceIdentity: "ws-1" }}
            >
              <ToolCallBlock
                codePreviewSettings={DEFAULT_CODE_PREVIEW_SETTINGS}
                theme="light"
                toolCallNode={{
                  toolCall: {
                    toolId: "tc-1",
                    toolName: input.toolName,
                    kind: input.toolName,
                    status: "completed",
                    input: input.toolInput,
                    output: input.toolOutput,
                  } as never,
                  childToolCalls: [],
                }}
                workspacePath="/repo"
              />
            </PluginGuiDirectoryProvider>
          </TooltipProvider>
        </PlatformProvider>
      </ServiceProvider>
    </ZCodeIntlProvider>,
  );
}

describe("ToolCallBlock 统一工具行外观", () => {
  it("未知扩展工具（如 process_start / process_output）沿用 PiCode 单行折叠摘要", () => {
    const startHtml = renderToolCall({
      toolName: "process_start",
      toolInput: { command: "while true; do date; sleep 3; done", name: "clock" },
      toolOutput: "Started background process proc_1 (clock)",
    });
    expect(startHtml).toContain('data-testid="tool-summary-trigger-tc-1"');
    expect(startHtml).toContain("Process start");
    expect(startHtml).toContain("while true; do date; sleep 3; done");
    expect(startHtml).not.toContain("border-card-border bg-card");

    const outHtml = renderToolCall({
      toolName: "process_output",
      toolInput: { id: "proc_1" },
      toolOutput: "2026-11-26 09:17:03",
    });
    expect(outHtml).toContain("Process output");
    expect(outHtml).toContain("proc_1");
  });

  it("声明了 session.tool.renderer 的工具仍保留 ToolLayout 折叠摘要行而非直接展开卡片", () => {
    const key = guiSurfaceKeyOf("demo-plugin", "card", "sess-1");
    const html = renderToolCall({
      toolName: "demo_tool",
      toolInput: { query: "status" },
      contributions: [
        {
          pluginId: "demo-plugin",
          contributionId: "card",
          surfaceId: "card",
          slot: "session.tool.renderer",
          container: "section",
          scope: "session",
          renderer: "native",
          title: "Demo",
          toolNames: ["demo_tool"],
          actionIds: [],
          hasBackend: true,
          view: { type: "text", text: "Always-hidden-until-expanded" },
        },
      ],
      surfaces: {
        [key]: {
          loaded: true,
          stateRevision: 1,
          state: {},
          streams: {},
          streamWatermarks: {},
          pendingInteractions: [],
        },
      },
    });
    expect(html).toContain('data-testid="tool-summary-trigger-tc-1"');
    expect(html).toContain("Demo tool");
    expect(html).toContain("status");
    // 折叠态不直接摊开白盒插件卡片
    expect(html).not.toContain("Always-hidden-until-expanded");
    expect(html).not.toContain("border-card-border bg-card");
  });

  it("插件提供 toolLabels 时，兜底工具卡按当前语言显示本地化类别标签", () => {
    const toolLabels: Record<string, PluginGuiToolLabel> = {
      process_start: {
        title: "Start process",
        titleI18n: { "zh-CN": "启动进程", "en-US": "Start process" },
      },
      process_list: {
        title: "List processes",
        titleI18n: { "zh-CN": "查看进程列表", "en-US": "List processes" },
      },
    };
    const zhStartHtml = renderToolCall({
      locale: "zh-CN",
      toolName: "process_start",
      toolInput: { name: "clock", command: "node -e 1" },
      toolLabels,
    });
    expect(zhStartHtml).toContain(">启动进程<");
    expect(zhStartHtml).toContain("node -e 1");

    const zhListHtml = renderToolCall({
      locale: "zh-CN",
      toolName: "process_list",
      toolInput: {},
      toolLabels,
    });
    expect(zhListHtml).toContain(">查看进程列表<");
    expect(zhListHtml).not.toContain("工具调用");

    const enStartHtml = renderToolCall({
      locale: "en-US",
      toolName: "process_start",
      toolInput: { name: "clock", command: "node -e 1" },
      toolLabels,
    });
    expect(enStartHtml).toContain(">Start process<");
  });
});
