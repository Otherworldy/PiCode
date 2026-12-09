import { randomUUID } from "node:crypto";
import { lstat, opendir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  PREFIX_CHANGE_LIMITS as LIMIT,
  validPluginChangePath as valid,
  type PrefixChangesFrame,
  type PrefixChangesReply,
} from "@picode/shared";
import type { IFileWatcherService } from "./fileWatcher.js";

const inside = (root: string, p: string) => {
  const r = relative(root, p);
  return r !== "" && r !== ".." && !r.startsWith(".." + sep) && !isAbsolute(r);
};
type Snapshot = Map<string, string>;
type Change = { kind: "added" | "modified" | "deleted"; path: string };
async function inspect(root: string, path: string) {
  if (!valid(path)) throw Error("invalid");
  let abs = root;
  for (const part of path.split("/")) {
    abs = join(abs, part);
    const s = await lstat(abs);
    if (s.isSymbolicLink() || !inside(root, await realpath(abs))) throw Error("link");
  }
  return { abs, stat: await lstat(abs) };
}
async function snapshot(root: string, prefixes: readonly string[]): Promise<Snapshot> {
  const entries = new Map<string, string>();
  let visited = 0;
  async function walk(path: string, depth: number) {
    if (++visited > LIMIT.files || depth > 16) throw Error("budget");
    const { abs, stat } = await inspect(root, path);
    if (stat.isDirectory()) {
      const dir = await opendir(abs);
      for await (const child of dir) {
        const next = path + "/" + child.name;
        if (!valid(next) || child.isSymbolicLink() || (!child.isDirectory() && !child.isFile()))
          continue;
        await walk(next, depth + 1);
      }
    } else if (stat.isFile()) {
      entries.set(path, [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(":"));
    }
    const verified = await inspect(root, path);
    if (verified.stat.ino !== stat.ino || verified.stat.dev !== stat.dev) throw Error("replaced");
  }
  for (const p of prefixes) await walk(p, 0);
  return entries;
}
function diff(before: Snapshot, after: Snapshot) {
  const changes: Change[] = [];
  for (const [path, v] of before)
    if (!after.has(path)) changes.push({ path, kind: "deleted" });
    else if (after.get(path) !== v) changes.push({ path, kind: "modified" });
  for (const path of after.keys()) if (!before.has(path)) changes.push({ path, kind: "added" });
  return changes;
}
interface Lease {
  cursor: string;
  key: string;
  ids: string[];
  clean: (() => void)[];
  last: Snapshot;
  dirty: boolean;
  reset: boolean;
  closed: boolean;
  ready: boolean;
  busy: boolean;
}
export function createPluginPrefixChanges(watcher: IFileWatcherService) {
  const owners = new Map<object, Map<string, Lease>>();
  const close = (owner: object, id: string) => {
    const leases = owners.get(owner),
      v = leases?.get(id);
    if (!v) return;
    v.closed = true;
    leases!.delete(id);
    if (!leases!.size) owners.delete(owner);
    for (const stop of v.clean) stop();
    for (const wid of v.ids) void watcher.unwatch({ id: wid }).catch(() => {});
  };
  return {
    release(owner: object) {
      for (const id of owners.get(owner)?.keys() ?? []) close(owner, id);
    },
    async handle(
      owner: object,
      f: PrefixChangesFrame,
      authorize: () => void,
    ): Promise<PrefixChangesReply> {
      authorize();
      const prefixes = [...new Set(f.prefixes)].sort();
      if (!prefixes.length || prefixes.length > LIMIT.prefixes || !prefixes.every(valid))
        return { kind: "unavailable" };
      const key = JSON.stringify([
        f.workspace.workspaceIdentity ?? "",
        f.workspace.workspacePath,
        prefixes,
      ]);
      let leases = owners.get(owner),
        v = leases?.get(f.lease);
      if (f.op === "release") {
        if (v?.key === key) close(owner, f.lease);
        return { kind: "closed" };
      }
      if (v && (v.key !== key || v.busy || !v.ready)) return { kind: "unavailable" };
      if (v) v.busy = true;
      try {
        const root = await realpath(resolve(f.workspace.workspacePath));
        authorize();
        if (!v) {
          if (
            owners.get(owner)?.has(f.lease) ||
            [...owners.values()].reduce((n, o) => n + o.size, 0) >= LIMIT.watchers
          )
            return { kind: "unavailable" };
          leases = owners.get(owner) ?? new Map();
          owners.set(owner, leases);
          v = {
            key,
            cursor: randomUUID(),
            ids: [],
            clean: [],
            last: new Map(),
            reset: false,
            dirty: false,
            ready: false,
            closed: false,
            busy: true,
          };
          leases.set(f.lease, v);
          for (const p of prefixes) {
            const { abs, stat } = await inspect(root, p);
            authorize();
            if (v.closed) throw Error("closed");
            const { id } = await watcher.watch({ path: abs, recursive: stat.isDirectory() });
            if (v.closed) {
              await watcher.unwatch({ id });
              throw Error("closed");
            }
            v.ids.push(id);
            const item = v;
            const sub = watcher.onDynamicChange(id)((e) => {
              item.dirty = true;
              if (e.interrupted) item.reset = true;
            });
            v.clean.push(() => sub.dispose());
          }
          v.last = await snapshot(root, prefixes);
          authorize();
          if (v.closed) throw Error("closed");
          v.ready = true;
          v.busy = false;
          const cursor = v.cursor;
          return f.cursor
            ? { kind: "batch", reset: true, changes: [], cursor }
            : { kind: "watching", cursor };
        }
        if (v.closed) return { kind: "unavailable" };
        if (v.reset) throw Error("interrupted");
        const cursor = v.cursor;
        if (!f.cursor) return { kind: "watching", cursor };
        if (f.cursor !== cursor) return { kind: "batch", reset: true, changes: [], cursor };
        if (!v.dirty) return { kind: "batch", cursor, reset: false, changes: [] };
        v.dirty = false;
        const next = await snapshot(root, prefixes);
        authorize();
        if (v.closed) throw Error("closed");
        // 枚举目录有多个 await；中断可能发生在读快照期间。不能把缺口两侧的路径当成完整增量。
        if (v.reset) throw Error("interrupted");
        const changes = diff(v.last, next);
        v.last = next;
        if (changes.length) v.cursor = randomUUID();
        return {
          kind: "batch",
          cursor: v.cursor,
          reset: changes.length > LIMIT.changes,
          changes: changes.length > LIMIT.changes ? [] : changes,
        };
      } catch {
        const current = v && !v.closed;
        if (v && owners.get(owner)?.get(f.lease) === v) close(owner, f.lease);
        authorize();
        return current && v!.ready
          ? { kind: "batch", cursor: randomUUID(), reset: true, changes: [] }
          : { kind: "unavailable" };
      } finally {
        if (v) v.busy = false;
      }
    },
  };
}
export type PluginPrefixChangesPort = ReturnType<typeof createPluginPrefixChanges>;
