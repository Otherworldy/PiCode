export interface PluginApiQuery {
  kind: "capability" | "event";
  id: string;
  versions: readonly number[];
}

export type PluginApiAvailability =
  | { status: "available" | "not_granted" | "missing_target" | "gesture_required"; version: number }
  | { status: "unsupported_route"; version?: number }
  | { status: "unknown" | "unsupported_host" | "unsupported_version" | "stale_binding" };

export function validApiQuery(value: PluginApiQuery): boolean {
  return !!value && (value.kind === "capability" || value.kind === "event") &&
    typeof value.id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/u.test(value.id) &&
    Object.keys(value).every(key => key === "kind" || key === "id" || key === "versions") &&
    Array.isArray(value.versions) && value.versions.length > 0 && value.versions.length <= 8 &&
    value.versions.every(v => Number.isInteger(v) && v > 0 && v <= 65535) &&
    new Set(value.versions).size === value.versions.length;
}

export function readApiAvailability(reply: Record<string, unknown>, versions: readonly number[]): PluginApiAvailability | undefined {
  const { status, version } = reply;
  if (Object.keys(reply).some(k => k !== "status" && k !== "version")) return;
  if (status === "unknown" || status === "unsupported_host" || status === "unsupported_version" || status === "stale_binding") {
    return version === undefined ? { status } : undefined;
  }
  if (status === "unsupported_route" && version === undefined) return { status };
  if (typeof version !== "number" || !versions.includes(version)) return;
  if (status === "available" || status === "unsupported_route" || status === "missing_target" || status === "gesture_required" || status === "not_granted") {
    return { status, version };
  }
}
