import {
  PLUGIN_UI_WORKSPACE_FILES_READ_CAPABILITY,
  PLUGIN_UI_WORKSPACE_FILES_WRITE_CAPABILITY,
} from "./catalog.js";

export const PLUGIN_UI_PATH_PREFIXES_MAX = 16;
export const PLUGIN_UI_PATH_PREFIX_MAX_CHARS = 256;

const WINDOWS_RESERVED_DEVICE_NAMES = new Set([
  "con",
  "prn",
  "aux",
  "nul",
  "com1",
  "com2",
  "com3",
  "com4",
  "com5",
  "com6",
  "com7",
  "com8",
  "com9",
  "lpt1",
  "lpt2",
  "lpt3",
  "lpt4",
  "lpt5",
  "lpt6",
  "lpt7",
  "lpt8",
  "lpt9",
]);

const FORBIDDEN_PATH_CHARS = /[<>:"\\|?*\p{Cc}]/u;

export function supportsPathPrefixConstraint(capabilityId: string): boolean {
  return (
    capabilityId === PLUGIN_UI_WORKSPACE_FILES_READ_CAPABILITY ||
    capabilityId === PLUGIN_UI_WORKSPACE_FILES_WRITE_CAPABILITY
  );
}

export function requiresPathPrefixConstraint(capabilityId: string): boolean {
  return capabilityId === PLUGIN_UI_WORKSPACE_FILES_WRITE_CAPABILITY;
}

export function isWindowsReservedPathSegment(segment: string): boolean {
  const dot = segment.indexOf(".");
  const base = (dot === -1 ? segment : segment.slice(0, dot)).toLowerCase();
  return WINDOWS_RESERVED_DEVICE_NAMES.has(base);
}

export function validateWorkspaceRelativeSegment(segment: string): string | null {
  if (segment.length === 0) return "path contains an empty segment";
  if (segment === "." || segment === "..") return `path segment "${segment}" is not allowed`;
  if (/[. ]$/.test(segment)) return `path segment "${segment}" cannot end with a space or dot`;
  if (segment.toLowerCase() === ".git") return '".git" path segment is not allowed';
  if (isWindowsReservedPathSegment(segment)) {
    return `reserved device name "${segment}" is not allowed`;
  }
  return null;
}

export function normalizeCapabilityPathPrefix(
  raw: unknown,
): { ok: true; prefix: string } | { ok: false; reason: string } {
  if (typeof raw !== "string") {
    return { ok: false, reason: "path prefix must be a string" };
  }
  if (raw.length === 0 || raw !== raw.trim()) {
    return { ok: false, reason: "path prefix must be a non-empty trimmed relative path" };
  }
  if (raw.length > PLUGIN_UI_PATH_PREFIX_MAX_CHARS) {
    return {
      ok: false,
      reason: `path prefix must be at most ${PLUGIN_UI_PATH_PREFIX_MAX_CHARS} characters`,
    };
  }
  if (FORBIDDEN_PATH_CHARS.test(raw)) {
    return { ok: false, reason: "path prefix contains forbidden characters" };
  }
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) {
    return { ok: false, reason: "path prefix must be relative to the workspace root" };
  }
  let normalized = raw;
  if (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  if (normalized.endsWith("/")) {
    normalized = normalized.slice(0, -1);
  }
  if (normalized.length === 0 || normalized === ".") {
    return { ok: false, reason: "path prefix cannot target the workspace root" };
  }
  const segments = normalized.split("/");
  for (const segment of segments) {
    const problem = validateWorkspaceRelativeSegment(segment);
    if (problem) return { ok: false, reason: problem };
  }
  return { ok: true, prefix: segments.join("/") };
}

export function normalizeCapabilityPathPrefixes(
  raw: unknown,
): { ok: true; prefixes: string[] } | { ok: false; reason: string } {
  if (!Array.isArray(raw)) {
    return { ok: false, reason: "`pathPrefixes` must be an array" };
  }
  if (raw.length === 0) {
    return { ok: false, reason: "`pathPrefixes` must contain at least 1 prefix" };
  }
  if (raw.length > PLUGIN_UI_PATH_PREFIXES_MAX) {
    return {
      ok: false,
      reason: `\`pathPrefixes\` must contain at most ${PLUGIN_UI_PATH_PREFIXES_MAX} prefixes`,
    };
  }
  const unique = new Set<string>();
  for (const entry of raw) {
    const normalized = normalizeCapabilityPathPrefix(entry);
    if (!normalized.ok) return normalized;
    unique.add(normalized.prefix);
  }
  return {
    ok: true,
    prefixes: [...unique].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0)),
  };
}

export function samePathPrefixes(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): boolean {
  const a = left?.length ? left : undefined;
  const b = right?.length ? right : undefined;
  if (!a && !b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
}

export function mergeCapabilityPathPrefixes(
  lists: readonly (readonly string[] | undefined)[],
  required: boolean,
): string[] | undefined {
  if (lists.length === 0) return undefined;
  if (!required && lists.some((list) => !list || list.length === 0)) {
    return undefined;
  }
  const merged = new Set<string>();
  for (const list of lists) {
    for (const prefix of list ?? []) merged.add(prefix);
  }
  if (merged.size === 0) return undefined;
  return [...merged].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

export function pathMatchesAnyPrefix(
  relativePath: string,
  prefixes: readonly string[],
): boolean {
  return prefixes.some(
    (prefix) => relativePath === prefix || relativePath.startsWith(`${prefix}/`),
  );
}

export function parseCapabilitySpec(
  raw: unknown,
):
  | { ok: true; id: string; pathPrefixes?: string[] }
  | { ok: false; id: string; reason: string } {
  if (typeof raw === "string") {
    const id = raw.trim();
    if (requiresPathPrefixConstraint(id)) {
      return {
        ok: false,
        id,
        reason: `capability "${id}" requires a non-empty \`pathPrefixes\` list`,
      };
    }
    return { ok: true, id };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, id: "", reason: "capability entry must be a string or object" };
  }
  const record = raw as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== "id" && key !== "pathPrefixes") {
      return {
        ok: false,
        id: typeof record.id === "string" ? record.id.trim() : "",
        reason: `capability entry contains unknown field "${key}"`,
      };
    }
  }
  const id = typeof record.id === "string" ? record.id.trim() : "";
  if (record.pathPrefixes === undefined) {
    if (requiresPathPrefixConstraint(id)) {
      return {
        ok: false,
        id,
        reason: `capability "${id}" requires a non-empty \`pathPrefixes\` list`,
      };
    }
    return { ok: true, id };
  }
  if (!supportsPathPrefixConstraint(id)) {
    return {
      ok: false,
      id,
      reason: `capability "${id}" does not support \`pathPrefixes\``,
    };
  }
  const normalized = normalizeCapabilityPathPrefixes(record.pathPrefixes);
  if (!normalized.ok) {
    return { ok: false, id, reason: `capability "${id}": ${normalized.reason}` };
  }
  return { ok: true, id, pathPrefixes: normalized.prefixes };
}
