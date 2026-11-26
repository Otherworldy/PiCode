import type { SessionConfigState } from "@picode/shared/picode-protocol-v4";
import type { PluginGuiModeDescriptor } from "@/native-plugin-gui/index.js";

export type ActivePluginModeRef = NonNullable<SessionConfigState["activePluginMode"]>;

const PLUGIN_MODE_PREFIX = "plugin-mode:";
const PLUGIN_MODE_OFF = "plugin-mode-off";

export type DecodedPluginModeSwitch =
  | { kind: "set"; mode: ActivePluginModeRef }
  | { kind: "off" };

export function parseActivePluginModeRef(value: unknown): ActivePluginModeRef | null {
  if (!value || typeof value !== "object") return null;
  const rawPluginId = (value as { pluginId?: unknown }).pluginId;
  const rawModeId = (value as { modeId?: unknown }).modeId;
  if (typeof rawPluginId !== "string" || typeof rawModeId !== "string") return null;
  const pluginId = rawPluginId.trim();
  const modeId = rawModeId.trim();
  if (!pluginId || pluginId.length > 256 || !modeId || modeId.length > 64) return null;
  return { pluginId, modeId };
}

export function encodePluginModeSwitch(mode: ActivePluginModeRef | null): string {
  if (!mode) return PLUGIN_MODE_OFF;
  return `${PLUGIN_MODE_PREFIX}${JSON.stringify({ pluginId: mode.pluginId, modeId: mode.modeId })}`;
}

export function decodePluginModeSwitch(raw: string): DecodedPluginModeSwitch | null {
  if (raw === PLUGIN_MODE_OFF) return { kind: "off" };
  if (!raw.startsWith(PLUGIN_MODE_PREFIX)) return null;
  try {
    const parsed = parseActivePluginModeRef(JSON.parse(raw.slice(PLUGIN_MODE_PREFIX.length)));
    if (parsed) return { kind: "set", mode: parsed };
  } catch {
    return null;
  }
  return null;
}

export function samePluginMode(
  left: ActivePluginModeRef | null | undefined,
  right: Pick<ActivePluginModeRef, "pluginId" | "modeId"> | null | undefined,
): boolean {
  if (!left && !right) return true;
  if (!left || !right) return false;
  return left.pluginId === right.pluginId && left.modeId === right.modeId;
}

/** 匹配已启用插件模式声明的 `slashCommand`（例如 `/plan` 或 `/plan <任务>`）。 */
export function findPluginModeBySlashCommand(
  modes: readonly PluginGuiModeDescriptor[],
  content: string,
): { mode: PluginGuiModeDescriptor; rest: string } | null {
  if (modes.length === 0) return null;
  const trimmed = content.trim();
  if (!trimmed.startsWith("/")) return null;
  const match = /^\/([a-z][a-z0-9-]{0,31})(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (!match) return null;
  const cmd = match[1]?.toLowerCase();
  if (!cmd) return null;
  const found = modes.find((entry) => entry.slashCommand?.toLowerCase() === cmd);
  if (!found) return null;
  return { mode: found, rest: match[2]?.trim() ?? "" };
}
