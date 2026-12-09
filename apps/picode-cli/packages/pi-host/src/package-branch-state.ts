import { randomUUID } from "node:crypto";
import type { SessionManager } from "@earendil-works/pi-coding-agent";
import type {
  PluginBranchState,
  PluginBranchView,
  PluginBranchWrite,
  PluginSnapshotJson,
} from "@picode/contracts";

const TYPE = "picode.plugin-branch-state",
  MAX_BYTES = 32768;
type Scope = { branch: string; listeners: Set<() => void> };
type EntryData = {
  pluginId: string;
  sessionId: string;
  key: string;
  schemaVersion?: number;
  value?: unknown;
  cleared?: true;
};
const validVersion = (n: unknown): n is number =>
  typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 65535;
function checkKey(key: string) {
  if (typeof key !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(key))
    throw new TypeError("Invalid snapshot key");
}

/** Reject accessors, cycles, exotic prototypes, non-finite numbers and non-JSON properties. */
function snapshot(value: unknown): PluginSnapshotJson {
  let units = 0;
  const visit = (v: unknown, depth: number): PluginSnapshotJson => {
    if (++units > MAX_BYTES || depth > 16) throw new RangeError("Snapshot budget exceeded");
    if (v === null || typeof v === "boolean") return v;
    if (typeof v === "string") {
      units += Buffer.byteLength(v);
      if (units > MAX_BYTES) throw new RangeError("Snapshot budget exceeded");
      return v;
    }
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (!v || typeof v !== "object") throw new TypeError("Expected JSON data");
    const array = Array.isArray(v),
      proto = Object.getPrototypeOf(v);
    if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null)
      throw new TypeError("Expected plain JSON data");
    const keys = Reflect.ownKeys(v);
    if (array && (keys.length !== v.length + 1 || v.length > MAX_BYTES))
      throw new TypeError("Expected dense JSON array");
    const out: Record<string, PluginSnapshotJson> = Object.create(null);
    const items: PluginSnapshotJson[] = [];
    for (const key of keys) {
      if (array && key === "length") continue;
      if (typeof key !== "string" || (array && key !== String(items.length)))
        throw new TypeError("Invalid JSON key");
      units += Buffer.byteLength(key);
      const d = Object.getOwnPropertyDescriptor(v, key);
      if (!d?.enumerable || !("value" in d)) throw new TypeError("Expected plain JSON property");
      const item = visit(d.value, depth + 1);
      if (array) items.push(item);
      else out[key] = item;
    }
    return array ? items : out;
  };
  const text = JSON.stringify(visit(value, 1));
  if (Buffer.byteLength(text) > MAX_BYTES) throw new RangeError("Snapshot budget exceeded");
  return JSON.parse(text) as PluginSnapshotJson;
}

/** Pi owns the data and selected path. Only ephemeral generation markers/listeners are retained here. */
export class PackageBranchState {
  private readonly scopes = new Map<string, Scope>();
  constructor(private readonly manager: () => SessionManager | undefined) {}
  bind(pluginId: string, isCurrent: () => boolean, sessionId?: string): PluginBranchState {
    let existing = this.scopes.get(pluginId);
    if (!existing) {
      existing = { branch: randomUUID(), listeners: new Set() };
      this.scopes.set(pluginId, existing);
    }
    const scope = existing,
      current = () => this.scopes.get(pluginId) === scope && isCurrent();
    const get = () => {
      const m = this.manager();
      return m && (!sessionId || sessionId === m.getSessionId()) && m.isPersisted() ? m : undefined;
    };
    const write = (
      key: string,
      body: { schemaVersion: number; value: PluginSnapshotJson } | { cleared: true },
      expectedBranch?: string,
    ): PluginBranchWrite => {
      if (!current()) return { status: "stale_binding" };
      const m = get();
      if (!m) return { status: "unavailable" };
      if (expectedBranch !== undefined && scope.branch !== expectedBranch)
        return { status: "stale_branch" };
      checkKey(key);
      // 无首条助手消息时 Pi 尚未建文件；经同一个 SessionManager flush，再原子地追加该条目。
      m.flush();
      m.appendCustomEntry(TYPE, { ...body, pluginId, sessionId: m.getSessionId(), key });
      return { status: "written", branch: scope.branch };
    };
    return {
      read: (key, versions): PluginBranchView => {
        if (!current()) return { status: "stale_binding" };
        const m = get();
        if (!m) return { status: "unavailable" };
        checkKey(key);
        if (
          !Array.isArray(versions) ||
          !versions.length ||
          versions.length > 16 ||
          !versions.every(validVersion)
        )
          throw new TypeError("Invalid schema versions");
        const branch = scope.branch;
        for (const entry of m.getBranch().reverse()) {
          if (entry.type !== "custom" || entry.customType !== TYPE) continue;
          const d = entry.data as Partial<EntryData> | null;
          if (!d || d.pluginId !== pluginId || d.sessionId !== m.getSessionId() || d.key !== key)
            continue;
          if (d.cleared === true) return { status: "empty", branch };
          if (!validVersion(d.schemaVersion)) return { status: "unavailable" };
          if (!versions.includes(d.schemaVersion))
            return { status: "incompatible", branch, schemaVersion: d.schemaVersion };
          return {
            status: "value",
            branch,
            schemaVersion: d.schemaVersion,
            value: snapshot(d.value),
          };
        }
        return { status: "empty", branch };
      },
      put: (key, schemaVersion, value, expectedBranch) => {
        if (!current()) return { status: "stale_binding" };
        if (!validVersion(schemaVersion)) throw new TypeError("Invalid schema version");
        return write(key, { schemaVersion, value: snapshot(value) }, expectedBranch);
      },
      clear: (key, expectedBranch) => write(key, { cleared: true }, expectedBranch),
      onChange: (listener) => {
        if (!current()) return () => {};
        if (typeof listener !== "function" || scope.listeners.size >= 32)
          throw new RangeError("Invalid snapshot listener");
        const callback = () => {
          if (current()) listener();
        };
        scope.listeners.add(callback);
        return () => {
          scope.listeners.delete(callback);
        };
      },
    };
  }
  changed() {
    const listeners = [...this.scopes.values()].flatMap((s) => {
      s.branch = randomUUID();
      return [...s.listeners];
    });
    for (const notify of listeners) {
      try {
        notify();
      } catch {
        /* 插件回调失败不回滚 Pi 已完成的分支切换。 */
      }
    }
  }
  reset() {
    for (const scope of this.scopes.values()) scope.listeners.clear();
    this.scopes.clear();
  }
}
