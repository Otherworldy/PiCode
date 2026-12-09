import { expect, it, vi } from "vitest";
import type { PluginGuiContribution } from "../contract.js";
import type { PluginGuiDirectoryValue } from "../store/pluginGuiDirectoryContext.js";
import { dispatchPaletteCommand } from "./PluginPaletteCommands.js";

it("dispatches one current menu entry, never an uninstalled, replaced or wrong-session entry", async () => {
  const entry: PluginGuiContribution = {
    pluginId: "fixture",
    contributionId: "review",
    surfaceId: "review",
    scope: "session",
    title: "Review",
    slot: "app.commandPalette",
    renderer: "native",
    container: "action",
    actionIds: ["show"],
    hasBackend: true,
    viewId: "original",
    shortcutCommandId: "plugin:" + "a".repeat(64) + ":review",
  };
  const opened = vi.fn<PluginGuiDirectoryValue["openSurface"]>();
  const call = vi.fn<PluginGuiDirectoryValue["call"]>().mockResolvedValue({
    status: "called",
    commandId: "fixture-command",
    outcome: "ok",
  });
  const directory = (
    contributions: readonly PluginGuiContribution[],
    revision: number | null = 1,
  ) => ({
    activeSessionId: "A",
    loading: false,
    contributions,
    refreshRevision: revision,
    openSurface: opened,
    call,
  });
  const live = directory([entry]);
  await dispatchPaletteCommand(live, entry, "A");
  expect(call).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ sessionId: "A", expectedViewId: "original", method: "show" }),
  );
  const panel = { ...entry, targetSurfaceId: "details" };
  dispatchPaletteCommand(directory([panel]), panel, "A");
  expect(opened).toHaveBeenCalledTimes(1);
  for (const unavailable of [
    directory([]),
    directory([{ ...panel, viewId: "replacement" }]),
    directory([panel], null),
    { ...directory([panel], null), loadFailed: true },
    { ...directory([panel]), loading: true },
  ]) {
    dispatchPaletteCommand(unavailable, panel, "A");
  }
  dispatchPaletteCommand(directory([panel]), panel, "B");
  expect(opened).toHaveBeenCalledTimes(1);
  expect(call).toHaveBeenCalledTimes(1);
  const legacy = { ...entry, shortcutCommandId: undefined, shortcut: "Ctrl+L" };
  await dispatchPaletteCommand(directory([legacy]), legacy, "A");
  expect(call).toHaveBeenCalledTimes(2);
  expect(call.mock.lastCall?.[0]).not.toHaveProperty("expectedViewId");
});
