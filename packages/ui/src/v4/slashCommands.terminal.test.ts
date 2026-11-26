import { describe, expect, it } from "vitest";
import type { PluginGuiModeDescriptor } from "@/native-plugin-gui/index.js";
import {
  decodePluginModeSwitch,
  encodePluginModeSwitch,
  findPluginModeBySlashCommand,
} from "./composer/pluginSessionMode.js";
import { isExtensionSlashCommand, isTerminalOnlySlashCommand } from "./slashCommands.js";

const commands = [
  { name: "settings", source: "builtin" as const },
  { name: "compact", source: "builtin" as const },
  { name: "subagents", source: "custom" as const },
];

const sampleModes: PluginGuiModeDescriptor[] = [
  {
    pluginId: "picode-plan",
    contributionId: "plan-mode",
    modeId: "plan",
    title: "Plan",
    titleI18n: { "zh-CN": "计划", "en-US": "Plan" },
    description: "Read-only planning mode",
    exclusive: true,
    slashCommand: "plan",
  },
  {
    pluginId: "demo-review",
    contributionId: "review-mode",
    modeId: "review",
    title: "Review",
    exclusive: false,
  },
];

describe("slashCommands", () => {
  it("terminal-only pi commands are not sent to the model", () => {
    expect(
      isExtensionSlashCommand("/web-tools --show", [
        { name: "web-tools", source: "extension" },
      ]),
    ).toBe(true);
    expect(
      isExtensionSlashCommand("/compact", [{ name: "compact", source: "builtin" }]),
    ).toBe(false);
    expect(isTerminalOnlySlashCommand("/settings", [])).toBe(true);
    expect(isTerminalOnlySlashCommand("/copy", [])).toBe(true);
    expect(isTerminalOnlySlashCommand("/new", [])).toBe(true);
    expect(isTerminalOnlySlashCommand("/compact", commands)).toBe(false);
    expect(isTerminalOnlySlashCommand("/subagents list", commands)).toBe(false);
    expect(isTerminalOnlySlashCommand("/plan", commands)).toBe(false);
  });
});

describe("pluginSessionMode", () => {
  it("encodes and decodes plugin mode switch payloads", () => {
    const encoded = encodePluginModeSwitch({ pluginId: "picode-plan", modeId: "plan" });
    expect(decodePluginModeSwitch(encoded)).toEqual({
      kind: "set",
      mode: { pluginId: "picode-plan", modeId: "plan" },
    });

    const off = encodePluginModeSwitch(null);
    expect(decodePluginModeSwitch(off)).toEqual({ kind: "off" });

    expect(decodePluginModeSwitch("build")).toBeNull();
    expect(decodePluginModeSwitch("plugin-mode:not-json")).toBeNull();
    expect(decodePluginModeSwitch('plugin-mode:{"pluginId":"","modeId":"plan"}')).toBeNull();
  });

  it("matches plugin modes by slashCommand case-insensitively and extracts trailing text", () => {
    expect(findPluginModeBySlashCommand([], "/plan hello")).toBeNull();
    expect(findPluginModeBySlashCommand(sampleModes, "plan hello")).toBeNull();
    expect(findPluginModeBySlashCommand(sampleModes, "/unknown")).toBeNull();
    expect(findPluginModeBySlashCommand(sampleModes, "/review")).toBeNull();

    expect(findPluginModeBySlashCommand(sampleModes, "/plan")).toEqual({
      mode: sampleModes[0],
      rest: "",
    });
    expect(findPluginModeBySlashCommand(sampleModes, "  /PLAN   design the API  ")).toEqual({
      mode: sampleModes[0],
      rest: "design the API",
    });
  });
});
