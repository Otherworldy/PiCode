import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { createGitCliRepo } from "../src/git/repo/gitCliRepo.js";
import { createPluginGitReader } from "../src/git/pluginGitRead.js";

test("a plugin patch only reads the literal file in its workspace", async () => {
  const repoRoot = await mkdtemp(join(tmpdir(), "picode-git-plugin-"));
  const workspacePath = join(repoRoot, "inside");
  const git = (...args: string[]) => promisify(execFile)("git", args, { cwd: repoRoot, timeout: 5000 });
  try {
    await mkdir(workspacePath);
    await git("init", "-q");
    for (const path of ["inside/[a].txt", "inside/a.txt", "outside.txt"]) {
      await writeFile(join(repoRoot, path), "before\n");
    }
    await git("add", "--", ".");
    await git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Fixture");
    await writeFile(join(workspacePath, "[a].txt"), "selected\n");
    await writeFile(join(workspacePath, "a.txt"), "sibling\n");
    await writeFile(join(repoRoot, "outside.txt"), "outside\n");

    const repo = createGitCliRepo();
    const read = (path: string, maxBytes = 65_536) => repo.readPluginPatch({ workspacePath, path, staged: false, maxBytes });
    const selected = await read("[a].txt");
    assert.equal(selected.availability, "patch");
    assert.match(selected.patch!, /\+selected/u);
    assert.doesNotMatch(selected.patch!, /sibling|outside/u);
    assert.equal(selected.beforeContent, null);
    assert.equal(selected.afterContent, null);
    assert.equal((await read("../outside.txt")).availability, "unavailable");
    assert.equal((await read("[a].txt", 64)).availability, "truncated");

    const project = createPluginGitReader(repo);
    const readScoped = (input: unknown) => project({ workspacePath, input, authorize() {} });
    const status = await readScoped({ view: "status" });
    assert.equal(status?.view, "status");
    assert.deepEqual(status.summary.changes.map(({ path }) => path).sort(), ["[a].txt", "a.txt"]);
    assert.equal(status.summary.totals.changed, 2);
    assert.equal(Object.hasOwn(status.summary, "repoRoot"), false);
    assert.equal(await readScoped({ view: "diff", path: "../outside.txt" }), undefined);
    assert.equal(await readScoped({ view: "diff", path: "[a].txt", staged: true }), undefined);
    const patch = await readScoped({ view: "diff", path: "[a].txt" });
    assert.equal(patch?.view, "diff");
    assert.match(patch.diff.patch!, /\+selected/u);
    assert.equal(Object.hasOwn(patch.diff, "beforeContent"), false);

    let validated = 0;
    await assert.rejects(project({ workspacePath, input: { view: "status" }, authorize() {
      if (++validated > 1) throw new Error("revoked");
    } }), /revoked/u);
  } finally {
    await rm(repoRoot, { force: true, recursive: true });
  }
});
