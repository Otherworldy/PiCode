import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BackgroundWorkSummary } from "@picode/shared/picode-protocol-v4";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { ConversationBackgroundWorkTrigger } from "./ConversationBackgroundWorkTrigger.js";

/**
 * Composer 的活动入口是实时活动的唯一计数器：原生插件进程不算终端，
 * 必须单独成一段计数，同时保留既有终端／智能体的计数与语义。
 */
function render(backgroundWorks: readonly BackgroundWorkSummary[], runningSubagentCount = 0) {
  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale="zh-CN">
      <TooltipProvider>
        <ConversationBackgroundWorkTrigger
          backgroundWorks={backgroundWorks}
          runningSubagentCount={runningSubagentCount}
          onOpen={() => undefined}
        />
      </TooltipProvider>
    </ZCodeIntlProvider>,
  );
}

function work(workId: string, kind: "bash" | "subagent"): BackgroundWorkSummary {
  return {
    workId,
    kind,
    title: workId,
    status: "running",
    startedAt: 1_700_000_000_000,
    cancellable: true,
    anchorRowId: null,
  };
}

describe("ConversationBackgroundWorkTrigger", () => {
  it("shows the process count next to terminals and agents", () => {
    const html = render(
      [
        work("bash-1", "bash"),
        work("native-process:abc:ffmpeg", "bash"),
        work("native-process:abc:worker", "bash"),
      ],
      1,
    );

    expect(html).toContain('data-background-bash-count="1"');
    expect(html).toContain('data-background-process-count="2"');
    expect(html).toContain('data-background-subagent-count="1"');
    expect(html).toContain('data-background-total-count="4"');
    expect(html).toContain('data-composer-background-kind="process"');
    expect(html).toContain("插件进程 2 个");
  });

  it("counts the host's overflow beyond the listed process rows", () => {
    // 快照被截断时行数小于真实运行数，溢出量由宿主放在首行，徽标必须报完整总数。
    const html = render([
      { ...work("native-process:abc:ffmpeg", "bash"), additionalProcessCount: 40 },
    ]);

    expect(html).toContain('data-background-process-count="41"');
    expect(html).toContain('data-background-total-count="41"');
  });

  it("renders for processes alone and keeps terminals untouched", () => {
    const processesOnly = render([work("native-process:abc:ffmpeg", "bash")]);
    expect(processesOnly).toContain('data-background-bash-count="0"');
    expect(processesOnly).toContain('data-background-process-count="1"');
    expect(processesOnly).toContain('data-background-total-count="1"');

    // 没有进程行时既有行为不变：bash 计数、图标与 tooltip 都不新增进程段。
    const terminalsOnly = render([work("bash-1", "bash")]);
    expect(terminalsOnly).toContain('data-background-bash-count="1"');
    expect(terminalsOnly).toContain('data-background-process-count="0"');
    expect(terminalsOnly).not.toContain('data-composer-background-kind="process"');
  });
});
