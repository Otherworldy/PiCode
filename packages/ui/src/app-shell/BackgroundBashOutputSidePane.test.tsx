import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { backgroundBashOutputResultSchema } from "@picode/shared";
import { useBackgroundBashOutput } from "@/hooks/useBackgroundBashOutput.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import type { BackgroundBashSidePaneTab } from "@/lib/workspaceSidePane.js";
import { BackgroundBashOutputSidePane } from "./BackgroundBashOutputSidePane.js";

vi.mock("@/hooks/useBackgroundBashOutput.js");

const tab: BackgroundBashSidePaneTab = {
  id: "logs",
  type: "bash-output",
  workspaceKey: "workspace",
  workspacePath: "/workspace",
  ownerTaskId: "session",
  rootSessionId: "session",
  sessionId: "session",
  workId: "work",
  title: "Worker",
};

function renderOutput(outputPath?: string) {
  const result = backgroundBashOutputResultSchema.parse({
    kind: "output",
    workId: tab.workId,
    status: "running",
    output: "Ready to serve",
    truncated: false,
    ...(outputPath === undefined ? {} : { outputPath }),
  });
  if (result.kind !== "output") throw new Error("Expected output");
  vi.mocked(useBackgroundBashOutput).mockReturnValue({
    latest: result,
    display: result,
    error: null,
    following: true,
    refresh: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
  });
  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale="en-US">
      <BackgroundBashOutputSidePane tab={tab} visible onOpenCodeViewer={vi.fn()} />
    </ZCodeIntlProvider>,
  );
}

describe("BackgroundBashOutputSidePane", () => {
  it("shows logs without an open-file button if the output has no path", () => {
    const html = renderOutput();
    expect(html).toContain("Ready to serve");
    expect(html).not.toContain('data-testid="background-bash-file"');
  });

  it("keeps the open-file button for bash output with a path", () => {
    const html = renderOutput("/workspace/output.log");
    expect(html).toContain("Ready to serve");
    expect(html).toContain('data-testid="background-bash-file"');
    expect(html).toContain('title="/workspace/output.log"');
  });
});
