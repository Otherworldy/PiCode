import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { PackageBranchState } from "./package-branch-state.js";

test("Pi custom entries follow the selected branch, not UI state or a forked copy", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "picode-branch-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  let manager = SessionManager.create(dir, dir),
    valid = true;
  const owner = new PackageBranchState(() => manager),
    plugin = owner.bind("plan", () => valid),
    other = owner.bind("other", () => true);
  assert.equal(plugin.read("progress", [1]).status, "empty");
  const fail = () => {
    throw new Error("accessor must not run");
  };
  const invalid = Object.defineProperty({}, "x", { get: fail, enumerable: true });
  assert.throws(() => plugin.put("progress", 1, invalid), /JSON property/);
  assert.throws(() => plugin.put("progress", 1, NaN), /JSON data/);
  const cycle: Record<string, unknown> = {};
  cycle.ref = cycle;
  assert.throws(() => plugin.put("progress", 1, cycle as never), /budget/);
  const baseline = manager.appendCustomEntry("old-extension-data", { progress: 99 });
  assert.equal(plugin.put("progress", 1, { n: 1 }).status, "written");
  const common = manager.getLeafId()!;
  assert.equal(plugin.put("progress", 1, { n: 2 }).status, "written");
  const a = manager.getLeafId()!,
    marker = plugin.read("progress", [1]).branch;
  assert.equal(other.read("progress", [1]).status, "empty");
  let notified = 0;
  plugin.onChange(() => notified++);
  manager.branch(common);
  owner.changed();
  assert.equal(notified, 1);
  assert.deepEqual(plugin.read("progress", [1]).value, { n: 1 });
  assert.equal(plugin.put("progress", 1, { n: 3 }, marker).status, "stale_branch");
  assert.equal(plugin.clear("progress").status, "written");
  assert.equal(plugin.read("progress", [1]).status, "empty");
  manager.branch(a);
  owner.changed();
  assert.deepEqual(plugin.read("progress", [1]).value, { n: 2 });
  assert.equal(plugin.put("progress", 2, { n: 9 }).status, "written");
  assert.equal(plugin.read("progress", [1]).status, "incompatible");
  assert.equal(manager.buildSessionContext().messages.length, 0);
  assert.ok(manager.getEntry(baseline));
  const path = manager.getSessionFile()!;
  manager = SessionManager.open(path);
  const cold = new PackageBranchState(() => manager).bind("plan", () => true);
  assert.deepEqual(cold.read("progress", [2]).value, { n: 9 });
  const child = SessionManager.forkFrom(path, dir, dir);
  assert.equal(
    new PackageBranchState(() => child).bind("plan", () => true).read("progress", [2]).status,
    "empty",
  );
  assert.throws(() => plugin.put("progress", 1, "x".repeat(32769)));
  valid = false;
  assert.equal(plugin.clear("progress").status, "stale_binding");
  owner.reset();
  valid = true;
  assert.equal(plugin.put("progress", 1, 0).status, "stale_binding");
  assert.equal(
    new PackageBranchState(() => undefined).bind("plan", () => true).clear("progress").status,
    "unavailable",
  );
});
