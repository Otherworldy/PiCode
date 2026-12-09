import { describe, expect, it } from "vitest";
import type { TaskChatToolCall } from "@/lib/taskChatMessageTypes.js";
import { buildReadSummary } from "./readSummary.js";

const scope = {
  workspacePath: "/project",
  workspaceIdentity: "remote-project",
  workspaceRemoteSessionId: "connection-a",
};
function summary(input: unknown, overrides?: Partial<TaskChatToolCall>, workingDirectory?: string) {
  return buildReadSummary(
    { toolId: "read-1", kind: "Read", status: "completed", input, ...overrides },
    { ...scope, workingDirectory },
  );
}

describe("Read image file target", () => {
  it.each([
    ["/tmp/a%20b.PNG", "/tmp/a b.PNG"],
    [String.raw`D:\assets\cover.JpEg`, String.raw`D:\assets\cover.JpEg`],
  ])("binds the preview of %s to the originating workspace", (path, expected) => {
    expect(summary({ path })?.imageSource).toMatchObject({
      ...scope,
      type: "file",
      path: expected,
    });
  });

  it("separates the image label from the actual preview path, even without a thumbnail binding", () => {
    const path = "/nested/assets/cover.png";
    const input = { parsed_cmd: [{ type: "read", name: path, path }] };
    const call = { kind: "Read", toolId: "tool", status: "completed", input };
    expect(buildReadSummary(call)).toMatchObject({ fileName: "cover.png", filePath: null, path });
    expect(buildReadSummary(call, scope)?.imageSource?.path).toBe(path);
    expect(summary({ path: "/nested/docs/notes.txt" })?.filePath).toContain("docs");
  });

  it("does not use an image-looking filename when the tool identifies a directory", () => {
    const path = "/project/gallery.png";
    const raw = { rawOutput: { text: "<path>/project/gallery.png</path><type>directory</type>" } };
    expect(summary({ path }, { raw })?.imageSource).toBeUndefined();
    expect(summary({ path }, { raw })?.entryType).toBe("directory");
  });

  it("uses the recorded call or session cwd, not the identity or active draft", () => {
    expect(summary({ path: "assets/pic.png" }, {}, "/worktrees/feature")?.imageSource?.path).toBe(
      "/worktrees/feature/assets/pic.png",
    );
    expect(
      summary({ parsed_cmd: [{ type: "read", path: "pic.png" }], cwd: "/step" }, {}, "/session")
        ?.imageSource?.path,
    ).toBe("/step/pic.png");
    expect(summary({ path: "pic.png" })?.imageSource).toBeUndefined();
  });

  it.each(["in_progress", "pending", "failed", "stopped"])(
    "does not request a %s call",
    (status) => {
      expect(summary({ path: "/tmp/example.png" }, { status })?.imageSource).toBeUndefined();
    },
  );

  it.each([
    { path: "/tmp/a.txt" },
    { path: "/tmp/a.svg" },
    { path: "/tmp/dir.png", type: "directory" },
    { path: "https://example.invalid/cover.png" },
    { path: "file:///elsewhere.png" },
    { path: "//other-host/share/pic.png" },
    { path: "C:relative.png" },
    { path: "~/pic.png" },
    { parsed_cmd: [{ type: "read", name: "display-only.png" }] },
  ])("declines unsupported or unbound targets: %j", (input) => {
    expect(summary(input, {}, "/project")?.imageSource).toBeUndefined();
  });

  it("never reads a title, output tag or incomplete input as a file instruction", () => {
    expect(summary({}, { title: "Read /tmp/title.png" })?.imageSource).toBeUndefined();
    expect(
      summary({}, { raw: { rawOutput: { text: "<path>/elsewhere/cover.png</path>" } } })
        ?.imageSource,
    ).toBeUndefined();
    expect(
      summary({ path: "/tmp/a.png" }, { raw: { inputPreviewComplete: false } })?.imageSource,
    ).toBeUndefined();
  });
});
