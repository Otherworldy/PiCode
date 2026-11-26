import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  backgroundWorkSummarySchema,
  type BackgroundWorkSummary,
} from "@picode/shared/picode-protocol-v4";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { ConversationStatusPanel } from "./ConversationStatusPanel.js";

function renderPanel(children: ReactNode, locale: "zh-CN" | "en-US" = "zh-CN") {
  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale={locale}>
      <TooltipProvider>{children}</TooltipProvider>
    </ZCodeIntlProvider>,
  );
}

function nativeProcessWork(workId: string, title: string): BackgroundWorkSummary {
  return {
    workId: `native-process:9f1c0d:${workId}`,
    kind: "bash",
    title,
    status: "running",
    startedAt: 1_700_000_000_000,
    cancellable: false,
    anchorRowId: null,
  };
}

function terminalWork(): BackgroundWorkSummary {
  return {
    workId: "bash-1",
    kind: "bash",
    title: "pnpm dev",
    status: "running",
    startedAt: 1_700_000_000_000,
    cancellable: true,
    anchorRowId: null,
  };
}

describe("ConversationStatusPanel native plugin processes", () => {
  it("renders projected processes in their own section without output or stop controls", () => {
    const html = renderPanel(
      <ConversationStatusPanel
        workspacePath="D:/Study/Code/Github/ZCode"
        summaryPanelVariantOverride="panel"
        processSectionOpen
        onOpenBackgroundBash={() => undefined}
        onCancelBackgroundWork={() => undefined}
        backgroundWorks={[nativeProcessWork("ffmpeg", "ffmpeg -i input.mp4")]}
      />,
    );

    expect(html).toContain("进程");
    expect(html).toContain('data-status-section-trigger="process"');
    expect(html).toContain('data-native-process="true"');
    expect(html).toContain("ffmpeg -i input.mp4");
    // 终端分区不能因为进程行借用了 bash 形状就出现，也没有可打开的输出或停止按钮。
    expect(html).not.toContain('data-status-section="terminal"');
    expect(html).not.toContain('data-testid="background-bash-open"');
    expect(html).not.toContain('data-testid="background-process-logs-open"');
    expect(html).not.toContain(">查看日志<");
    expect(html).not.toContain(">停止<");
    expect(html).not.toContain(">管理权限<");
  });

  it.each([
    { cancellable: undefined, outputAvailable: undefined, stop: false, logs: false },
    { cancellable: true, outputAvailable: false, stop: true, logs: false },
    { cancellable: false, outputAvailable: true, stop: false, logs: true },
    { cancellable: true, outputAvailable: true, stop: true, logs: true },
  ])("gates native controls independently (%j)", ({ cancellable, outputAvailable, stop, logs }) => {
    const work = backgroundWorkSummarySchema.parse({
      ...nativeProcessWork("worker", "worker --watch"),
      cancellable,
      outputAvailable,
    });
    const html = renderPanel(
      <ConversationStatusPanel
        workspacePath="D:/Study/Code/Github/ZCode"
        summaryPanelVariantOverride="panel"
        processSectionOpen
        onOpenBackgroundBash={() => undefined}
        onCancelBackgroundWork={() => undefined}
        onManageProcessPermissions={() => undefined}
        backgroundWorks={[work]}
      />,
    );

    expect(html.includes('data-testid="background-process-logs-open"')).toBe(logs);
    expect(html.includes('aria-label="查看日志：worker --watch"')).toBe(logs);
    expect(html.match(/<button[^>]*>查看日志<\/button>/g) ?? []).toHaveLength(logs ? 1 : 0);
    expect(html.includes(">停止</button>")).toBe(stop);
    expect(html.includes(">管理权限</button>")).toBe(!logs || !stop);
    expect(html).not.toContain('data-testid="background-bash-open"');
  });

  it("does not suggest changing permissions while an authorized stop is in progress", () => {
    const work = backgroundWorkSummarySchema.parse({
      ...nativeProcessWork("worker", "worker"),
      stopAuthorized: true,
      outputAvailable: true,
    });
    const html = renderPanel(
      <ConversationStatusPanel
        workspacePath="D:/Study/Code/Github/ZCode"
        summaryPanelVariantOverride="panel"
        processSectionOpen
        onOpenBackgroundBash={() => undefined}
        onCancelBackgroundWork={() => undefined}
        onManageProcessPermissions={() => undefined}
        backgroundWorks={[work]}
      />,
    );
    expect(html).toContain(">查看日志</button>");
    expect(html).not.toContain(">停止</button>");
    expect(html).not.toContain(">管理权限</button>");
  });

  it.each([true, false])("shows one permissions action for the entire section (open=%s)", (open) => {
    const html = renderPanel(
      <ConversationStatusPanel
        workspacePath="D:/Study/Code/Github/ZCode"
        summaryPanelVariantOverride="panel"
        processSectionOpen={open}
        onOpenBackgroundBash={() => undefined}
        onManageProcessPermissions={() => undefined}
        backgroundWorks={[
          { ...nativeProcessWork("worker", "worker"), outputAvailable: true, cancellable: true },
          { ...nativeProcessWork("ffmpeg", "ffmpeg"), outputAvailable: true, cancellable: true },
        ]}
      />,
      "en-US",
    );

    expect(html.match(/>Manage permissions<\/button>/g)).toHaveLength(1);
  });

  it("keeps logs available without the stop or management callbacks", () => {
    const html = renderPanel(
      <ConversationStatusPanel
        workspacePath="D:/Study/Code/Github/ZCode"
        summaryPanelVariantOverride="panel"
        processSectionOpen
        onOpenBackgroundBash={() => undefined}
        backgroundWorks={[
          { ...nativeProcessWork("worker", "worker"), outputAvailable: true, cancellable: true },
        ]}
      />,
      "en-US",
    );

    expect(html).toContain('data-testid="background-process-logs-open"');
    expect(html).toContain(">View logs</button>");
    expect(html).not.toContain(">Stop</button>");
    expect(html).not.toContain(">Manage permissions</button>");
  });

  it("keeps terminal rows clickable and stoppable", () => {
    const html = renderPanel(
      <ConversationStatusPanel
        workspacePath="D:/Study/Code/Github/ZCode"
        summaryPanelVariantOverride="panel"
        terminalSectionOpen
        onOpenBackgroundBash={() => undefined}
        onCancelBackgroundWork={() => undefined}
        onManageProcessPermissions={() => undefined}
        backgroundWorks={[terminalWork()]}
      />,
    );

    expect(html).toContain('data-status-section-trigger="terminal"');
    expect(html).toContain('data-testid="background-bash-open"');
    expect(html).toContain(">停止<");
    expect(html).not.toContain("data-native-process");
    expect(html).not.toContain("进程");
    expect(html).not.toContain(">管理权限<");
  });

  it("reports the host's full running count while listing only the given rows", () => {
    // 宿主按行数上限分页投影，把截断前的总数与已列行数之差放在首行。
    const works = [
      { ...nativeProcessWork("worker", "worker --watch"), additionalProcessCount: 40 },
      nativeProcessWork("ffmpeg", "ffmpeg -i input.mp4"),
    ];
    const panel = renderPanel(
      <ConversationStatusPanel
        workspacePath="D:/Study/Code/Github/ZCode"
        summaryPanelVariantOverride="panel"
        processSectionOpen
        backgroundWorks={works}
      />,
    );

    expect(panel).toContain('data-running-process-count="42"');
    expect(panel).toContain('data-running-background-count="42"');
    // 分区标题报完整总数。
    expect(panel).toContain("42 个后台运行");
    // 列表仍然只有宿主给的两行，溢出只体现在计数上。
    expect(panel.match(/data-native-process="true"/g)).toHaveLength(2);

    const capsule = renderPanel(
      <ConversationStatusPanel
        workspacePath="D:/Study/Code/Github/ZCode"
        summaryPanelVariantOverride="mini"
        backgroundWorks={works}
      />,
    );

    expect(capsule).toContain("42 进程");
  });

  it("counts processes as live content so the collapsed capsule is not empty", () => {
    const html = renderPanel(
      <ConversationStatusPanel
        workspacePath="D:/Study/Code/Github/ZCode"
        summaryPanelVariantOverride="mini"
        backgroundWorks={[nativeProcessWork("worker", "worker --watch")]}
      />,
    );

    expect(html).toContain('data-running-process-count="1"');
    expect(html).toContain('data-running-terminal-count="0"');
    expect(html).toContain("1 进程");
  });
});
