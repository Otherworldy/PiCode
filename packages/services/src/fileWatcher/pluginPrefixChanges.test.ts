import { afterEach, expect, it } from "vitest";
import { mkdtemp, mkdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Emitter } from "@picode/rpc";
import type { FileWatchEvent, PrefixChangesFrame } from "@picode/shared";
import { createPluginPrefixChanges } from "./pluginPrefixChanges.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});
it("publishes only the visible end of moves; overflow, interruption and stale generations require a reread", async () => {
  const root = await mkdtemp(join(tmpdir(), "prefix-"));
  dirs.push(root);
  const d = join(root, "docs");
  await mkdir(d);
  await writeFile(join(d, "out"), "1");
  await writeFile(join(root, "in"), "2");
  const em = new Emitter<FileWatchEvent>();
  let closed = 0,
    granted = true;
  const port = createPluginPrefixChanges({
    watch: async (p) => {
      expect(p.path).toBe(d);
      return { id: "1" };
    },
    unwatch: async () => {
      closed++;
    },
    disposeAll() {},
    onDynamicChange: () => em.event,
  });
  const owner = {},
    frame: PrefixChangesFrame = {
      op: "read",
      lease: "bound",
      workspace: { workspacePath: root },
      prefixes: ["docs"],
    };
  const read = (cursor?: PrefixChangesFrame["cursor"]) =>
    port.handle(owner, { ...frame, cursor }, () => {
      if (!granted) throw Error("revoked");
    });
  const initial = await read();
  expect(initial.kind).toBe("watching");
  if (initial.kind !== "watching") throw Error("open");
  expect(typeof initial.cursor).toBe("string");
  await rename(join(d, "out"), join(root, "secret-name"));
  await rename(join(root, "in"), join(d, "visible"));
  await symlink(root, join(d, "link"), "junction");
  em.fire({ dirPath: d });
  const first = await read(initial.cursor);
  if (first.kind !== "batch") throw Error("batch");
  expect(first.changes.sort((a, b) => a.kind.localeCompare(b.kind))).toEqual([
    { kind: "added", path: "docs/visible" },
    { kind: "deleted", path: "docs/out" },
  ]);
  await writeFile(join(root, "never-publish"), "3");
  em.fire({ dirPath: d });
  expect(await read(first.cursor)).toMatchObject({
    kind: "batch",
    reset: false,
    changes: [],
    cursor: first.cursor,
  });
  expect(await read(initial.cursor)).toMatchObject({ kind: "batch", reset: true, changes: [] });
  await Promise.all(Array.from({ length: 34 }, (_, i) => writeFile(join(d, String(i)), "x")));
  em.fire({ dirPath: d });
  const flood = await read(first.cursor);
  expect(flood).toMatchObject({ kind: "batch", reset: true, changes: [] });
  if (flood.kind !== "batch") throw Error("batch");
  granted = false;
  await expect(read(flood.cursor)).rejects.toThrow("revoked");
  granted = true;
  em.fire({ dirPath: d, interrupted: true });
  expect(await read(flood.cursor)).toMatchObject({ kind: "batch", reset: true, changes: [] });
  expect(closed).toBe(1);
  expect(await read(flood.cursor)).toMatchObject({ kind: "batch", reset: true, changes: [] });
  port.release(owner);
  expect(closed).toBe(2);
});

it("does not label a snapshot as complete when the watcher was interrupted during the read", async () => {
  const root = await mkdtemp(join(tmpdir(), "prefix-"));
  dirs.push(root);
  const dir = join(root, "docs");
  await mkdir(dir);
  const events = new Emitter<FileWatchEvent>();
  let closed = 0;
  const port = createPluginPrefixChanges({
    watch: async () => ({ id: "observer" }),
    unwatch: async () => {
      closed++;
    },
    disposeAll() {},
    onDynamicChange: () => events.event,
  });
  const owner = {};
  const frame: PrefixChangesFrame = {
    op: "read",
    lease: "fixture",
    workspace: { workspacePath: root },
    prefixes: ["docs"],
  };
  const first = await port.handle(owner, frame, () => {});
  if (first.kind !== "watching") throw Error("not watching");
  await writeFile(join(dir, "incomplete.txt"), "fixture");
  events.fire({ dirPath: dir });
  let checks = 0;
  const next = await port.handle(owner, { ...frame, cursor: first.cursor }, () => {
    // 第三次复核发生在快照读完、尚未交付时，不用计时器制造竞态。
    if (++checks === 3) events.fire({ dirPath: dir, interrupted: true });
  });
  expect(next).toMatchObject({ kind: "batch", reset: true, changes: [] });
  expect(closed).toBe(1);
});
