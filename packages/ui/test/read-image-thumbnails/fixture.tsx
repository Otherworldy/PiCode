import { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { ReadToolCallBlock } from "../../src/ToolCallBlocks/renderers/read.js";
import { ExploreToolCallBlock } from "../../src/ToolCallBlocks/renderers/explore.js";
import { ReadImageContext } from "../../src/ToolCallBlocks/renderers/readImageContext.js";
import {
  createReadImageQueue,
  readImageDataUrl,
} from "../../src/ToolCallBlocks/renderers/readImageLoader.js";
import { TooltipProvider } from "../../src/components/ui/tooltip.js";
import { ZCodeIntlProvider } from "../../src/i18n/IntlProvider.js";
import { buildToolDisplayModel } from "../../src/lib/toolDisplay.js";
import type { CodeViewerSource } from "../../src/lib/codeViewer.js";

const longName = "screenshot-" + "important-detail-".repeat(12) + "end.png";
const scopeCase = location.hash === "#scope";
const reads: string[] = [];
const opens: CodeViewerSource[] = [];
let releaseA = () => {};
Object.assign(window, { readFixture: { reads, opens } });

function png(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas.toDataURL("image/png").split(",")[1]!;
}

function Fixture() {
  const [host, setHost] = useState<string | null>(scopeCase ? "A" : "B");
  const [thumbnailsEnabled, setThumbnailsEnabled] = useState(true);
  const binding = useMemo(
    () =>
      host
        ? {
            scope: {
              workspacePath: "/repo",
              workspaceIdentity: host,
              workspaceRemoteSessionId: host,
              workingDirectory: "/repo",
            },
            queue: createReadImageQueue((path) =>
              readImageDataUrl(
                {
                  async readMediaPreview() {
                    reads.push(host + ":" + path);
                    if (scopeCase && host === "A")
                      await new Promise<void>((resolve) => {
                        releaseA = resolve;
                      });
                    if (path.endsWith("missing.png")) throw new Error("ENOENT");
                    const dataBase64 = path.endsWith("corrupt.png")
                      ? "AA=="
                      : host === "A" || path.endsWith("portrait.png")
                        ? png(9, 40)
                        : png(80, 20);
                    return {
                      path,
                      mediaType: "image/png",
                      dataBase64,
                      totalBytes: atob(dataBase64).length,
                    };
                  },
                },
                path,
              ),
            ),
          }
        : null,
    [host],
  );
  const row = (path: string, status = "completed") => {
    const toolCall = {
      kind: "Read",
      toolName: "Read",
      toolId: path,
      title: `Read ${path}`,
      status,
      input: { path },
    };
    return (
      <ReadToolCallBlock
        key={path}
        toolCallNode={{ toolCall, childToolCalls: [] }}
        workspacePath="/repo"
        displayModel={buildToolDisplayModel(toolCall, "/repo")}
        viewerSource={null}
        rawFileSummaries={[]}
        theme="light"
        statusLabel=""
        isRunning={false}
        childToolList={null}
        onOpenCodeViewer={(source) => opens.push(source)}
      />
    );
  };
  return (
    <section className="@container/conversation w-full">
      <ReadImageContext.Provider
        value={binding && !thumbnailsEnabled ? { ...binding, queue: undefined } : binding}
      >
        <button onClick={() => setThumbnailsEnabled(!thumbnailsEnabled)}>
          {thumbnailsEnabled ? "Hide thumbnails" : "Show thumbnails"}
        </button>
        {scopeCase ? (
          <>
            <button onClick={() => setHost("B")}>Switch host</button>
            <button onClick={() => releaseA()}>Finish A</button>
            <button onClick={() => setHost(null)}>Disconnect</button>
            {row("assets/same.png")}
          </>
        ) : (
          <>
            {row("assets/" + longName)}
            {row("portrait.png")}
            {row("corrupt.png")}
            {row("missing.png")}
            {row("docs/notes.txt")}
            {row("failed.png", "failed")}
            <ExploreToolCallBlock
              toolCallNode={{
                toolCall: {
                  kind: "Explore",
                  toolName: "Explore",
                  toolId: "group",
                  status: "in_progress",
                  input: {},
                },
                childToolCalls: [
                  {
                    toolCall: {
                      kind: "Read",
                      toolName: "Read",
                      toolId: "child",
                      status: "completed",
                      input: { path: "assets/child.png" },
                    },
                    childToolCalls: [],
                  },
                ],
              }}
              workspacePath="/repo"
              displayModel={buildToolDisplayModel(
                {
                  kind: "Explore",
                  toolName: "Explore",
                  toolId: "group",
                  status: "in_progress",
                  input: {},
                },
                "/repo",
              )}
              viewerSource={null}
              rawFileSummaries={[]}
              theme="light"
              statusLabel=""
              isRunning={true}
              childToolList={null}
              onOpenCodeViewer={(source) => opens.push(source)}
            />
            <div style={{ height: "150vh" }} />
            {row("offscreen.png")}
          </>
        )}
      </ReadImageContext.Provider>
    </section>
  );
}
createRoot(document.getElementById("root")!).render(
  <ZCodeIntlProvider initialLocale="en-US">
    <TooltipProvider>
      <Fixture />
    </TooltipProvider>
  </ZCodeIntlProvider>,
);
