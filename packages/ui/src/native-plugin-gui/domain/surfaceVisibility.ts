import { isPluginUiStateBinding, type PluginUiStateBinding } from "@picode/plugin-sdk";
import type { PluginGuiContribution, PluginGuiSurfaceSnapshot } from "../contract.js";

const BLOCKED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function readStatePath(path: string, state: Readonly<Record<string, unknown>>): unknown {
  const segments = path.split(".");
  if (segments.length === 0 || segments.length > 8) return undefined;
  let current: unknown = state;
  const startIndex = segments[0] === "$state" ? 1 : 0;
  for (let i = startIndex; i < segments.length; i += 1) {
    const key = segments[i]!;
    if (!key || BLOCKED_KEYS.has(key) || typeof current !== "object" || current === null || Array.isArray(current)) {
      return undefined;
    }
    if (!Object.prototype.hasOwnProperty.call(current, key)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

export function isGuiSectionVisible(
  contribution: PluginGuiContribution,
  snapshot: PluginGuiSurfaceSnapshot,
): boolean {
  if (contribution.renderer !== "native") return true;
  const view = contribution.view;
  if (!view || typeof view !== "object" || Array.isArray(view)) return true;
  const when = (view as { when?: unknown }).when;
  if (!isPluginUiStateBinding(when)) return true;
  const typedWhen = when as PluginUiStateBinding<boolean>;
  const resolved = readStatePath(typedWhen.$bind, snapshot.state);
  return Boolean(resolved === undefined ? typedWhen.fallback : resolved);
}
