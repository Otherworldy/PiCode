import type { PluginContribution } from "../contract.js";
import { isContributionId } from "../validation.js";
import { fail, type ParseState } from "./parse-state.js";

export const PAGE_CONTRIBUTION_ID_SLOT_ERROR =
  '`pageContributionId` is only allowed in slots "app.navigation" and "workspace.navigation"';

export function parseNavigationPageId(
  value: unknown,
  slot: string,
  state: ParseState,
): string | undefined {
  if (slot !== "app.navigation" && slot !== "workspace.navigation") {
    if (value !== undefined) fail(state, PAGE_CONTRIBUTION_ID_SLOT_ERROR);
    return undefined;
  }
  const id = typeof value === "string" ? value.trim() : "";
  if (!isContributionId(id)) {
    fail(state, "`pageContributionId` must match [A-Za-z0-9][A-Za-z0-9_.-]{0,63}");
    return undefined;
  }
  return id;
}

export function linkNavigationPages(
  contributions: PluginContribution[],
  reject: (id: string, message: string) => void,
): PluginContribution[] {
  const pages = new Set(
    contributions
      .filter((entry) => entry.kind === "ui" && entry.slot === "app.page")
      .map(({ id }) => id),
  );
  return contributions.filter((entry) => {
    if (entry.kind !== "ui" || entry.pageContributionId === undefined) return true;
    if (pages.has(entry.pageContributionId)) return true;
    reject(entry.id, '`pageContributionId` must target an "app.page" contribution in this manifest');
    return false;
  });
}
