import type { PluginContributionIssueCode } from "../contract.js";
import { PLUGIN_UI_SCOPE_KINDS, type PluginUiScopeKind } from "./catalog.js";

/** 清单声明的硬上限：任何一侧越界都在校验阶段拒绝，不留到运行期。 */
export const PLUGIN_UI_LIMITS = {
  maxActions: 32,
  maxCapabilities: 16,
  maxDepth: 4,
  maxFormFields: 16,
  maxListItems: 32,
  maxLogLines: 50,
  maxNodes: 64,
  maxSubscriptions: 16,
  maxTableColumns: 8,
  maxTableRows: 32,
  maxTextChars: 500,
  maxTitleChars: 200,
} as const;

export interface PluginUiIssue {
  code: PluginContributionIssueCode;
  message: string;
  severity: "warning" | "error";
}

export interface ParseState {
  issues: PluginUiIssue[];
  declaredActions: Set<string>;
  writeCapabilities: Set<string>;
}

export function fail(
  state: ParseState,
  message: string,
  code: PluginContributionIssueCode = "plugin_contribution_invalid",
): void {
  state.issues.push({ code, message, severity: "error" });
}

export function warn(state: ParseState, message: string, code: PluginContributionIssueCode): void {
  state.issues.push({ code, message, severity: "warning" });
}

export function hasErrors(state: ParseState): boolean {
  return state.issues.some((issue) => issue.severity === "error");
}

export function boundedText(
  value: unknown,
  maxChars: number,
  path: string,
  state: ParseState,
): string | null {
  if (typeof value !== "string" || value.trim().length === 0) {
    fail(state, `${path} must be a non-empty string`);
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length > maxChars) {
    fail(state, `${path} must be at most ${maxChars} characters`);
    return null;
  }
  return trimmed;
}

export function isScopeKind(value: unknown): value is PluginUiScopeKind {
  return typeof value === "string" && (PLUGIN_UI_SCOPE_KINDS as readonly string[]).includes(value);
}
