import { expect, it, vi } from "vitest";
import type { PluginPlatformOpenHostResult } from "@picode/shared";
import { executeNativePluginWorkspaceFileOpen } from "./nativePluginWorkspaceFileOpen.js";

const reference = { referenceId: "workspace-ref-0001", displayName: "index.txt", source: "workspace" } as const;
const request = {
  instance: { surface: "page", instanceId: "page-instance-a", pluginId: "plugin-a" },
  workspace: { workspaceKey: "/repo", workspacePath: "/repo" },
  referenceId: reference.referenceId,
} as const;

function setup() {
  const resolve = vi.fn(async (): Promise<PluginPlatformOpenHostResult> => ({
    status: "resolved", reference, workspaceRoot: "/canonical", path: "/canonical/index.txt",
  }));
  const openExternalFile = vi.fn(async () => ({ success: true }));
  const isCurrent = vi.fn(() => true);
  return {
    input: {
      request, isCurrent, trusted: true, clientKind: "desktop" as const,
      resolve, platform: { openExternalFile, openExternal: vi.fn() },
    },
    resolve, openExternalFile, isCurrent,
  };
}

it("opens a Host-resolved file exactly once after a trusted confirmation, with no path in its receipt", async () => {
  const { input, resolve, openExternalFile } = setup();
  await expect(executeNativePluginWorkspaceFileOpen(input)).resolves.toEqual({
    intent: "open-workspace-file", status: "completed",
  });
  expect(resolve).toHaveBeenCalledExactlyOnceWith(request);
  expect(openExternalFile).toHaveBeenCalledExactlyOnceWith("/canonical/index.txt");
});

it("does not request Host resolution for untrusted clicks or paired Web", async () => {
  const { input, resolve, openExternalFile } = setup();
  await expect(executeNativePluginWorkspaceFileOpen({ ...input, trusted: false })).resolves.toMatchObject({
    reason: "gesture-missing", status: "rejected",
  });
  await expect(executeNativePluginWorkspaceFileOpen({ ...input, clientKind: "mobile" })).resolves.toMatchObject({
    reason: "workspace-host-requires-desktop-client", status: "unavailable",
  });
  expect(resolve).not.toHaveBeenCalled();
  expect(openExternalFile).not.toHaveBeenCalled();
});

it("does not open on Host rejection, a stale document, or a target outside the anchored root", async () => {
  const { input, resolve, openExternalFile, isCurrent } = setup();
  resolve.mockResolvedValueOnce({ status: "rejected", reason: "reference-expired" });
  await expect(executeNativePluginWorkspaceFileOpen(input)).resolves.toMatchObject({
    reason: "reference-expired", status: "rejected",
  });
  isCurrent.mockReturnValueOnce(true).mockReturnValueOnce(false);
  await expect(executeNativePluginWorkspaceFileOpen(input)).resolves.toMatchObject({ status: "rejected" });
  resolve.mockResolvedValueOnce({ status: "resolved", reference, workspaceRoot: "/canonical", path: "/outside/a" });
  await expect(executeNativePluginWorkspaceFileOpen(input)).resolves.toMatchObject({ status: "rejected" });
  expect(openExternalFile).not.toHaveBeenCalled();
});

it("does not relay system error details", async () => {
  const { input, openExternalFile } = setup();
  openExternalFile.mockRejectedValueOnce(new Error("system error with a private path"));
  await expect(executeNativePluginWorkspaceFileOpen(input)).resolves.toEqual({
    intent: "open-workspace-file", reason: "open-failed", status: "failed",
  });
});
