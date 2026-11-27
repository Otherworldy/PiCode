import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import {
  executeScopedWorkspaceRead,
  executeScopedWorkspaceWrite,
  ScopedWorkspaceFileError,
  withScopedWorkspaceFileLock,
} from "./scoped-workspace-files.js";

const roots: string[] = [];
after(async () => {
  for (const root of roots) await rm(root, { force: true, recursive: true });
});

async function makeWorkspace(): Promise<{ root: string; workspacePath: string; storageRoot: string }> {
  const root = await mkdtemp(join(tmpdir(), "picode-scoped-files-"));
  roots.push(root);
  const workspacePath = join(root, "workspace");
  const storageRoot = join(root, "storage");
  await mkdir(workspacePath, { recursive: true });
  await mkdir(storageRoot, { recursive: true });
  return { root, workspacePath, storageRoot };
}

function sha256(text: string): string {
  return createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
}

describe("scoped workspace file operations", () => {
  it("lists, batch-reads with sha256, and atomically applies optimistic-concurrency batches", async () => {
    const { workspacePath, storageRoot } = await makeWorkspace();
    const target = { workspacePath };
    const prefixes = [".pi/memory"];

    // Listing a missing directory returns empty cleanly
    const initialList = await executeScopedWorkspaceRead({
      allowedPrefixes: prefixes,
      request: { op: "list", prefix: ".pi/memory" },
      target,
    });
    assert.deepEqual(initialList, {
      entries: [],
      exists: false,
      prefix: ".pi/memory",
      status: "ok",
      truncated: false,
    });

    // Apply initial writes with expectedMissing: true
    const mem1 = "# Fact 1\n";
    const index1 = "- [Fact 1](fact1.md) — hook\n";
    const write1 = await executeScopedWorkspaceWrite({
      allowedPrefixes: prefixes,
      request: {
        op: "applyBatch",
        ops: [
          { content: mem1, expectedMissing: true, op: "write", path: ".pi/memory/fact1.md" },
          { content: index1, expectedMissing: true, op: "write", path: ".pi/memory/MEMORY.md" },
        ],
      },
      storageRoot,
      target,
    });
    assert.equal(write1.status, "ok");

    // Batch read by prefix returns contents and sha256 digests
    const batch = (await executeScopedWorkspaceRead({
      allowedPrefixes: prefixes,
      request: { op: "readBatch", prefix: ".pi/memory" },
      target,
    })) as {
      files: Array<{ path: string; content: string; sha256: string }>;
      status: string;
    };
    assert.equal(batch.status, "ok");
    assert.equal(batch.files.length, 2);
    assert.equal(batch.files.find((f) => f.path === ".pi/memory/fact1.md")?.sha256, sha256(mem1));

    // Concurrent external edit causes whole batch conflict without partial disk writes
    await writeFile(join(workspacePath, ".pi", "memory", "fact1.md"), "# Edited externally\n", "utf8");
    const staleApply = await executeScopedWorkspaceWrite({
      allowedPrefixes: prefixes,
      request: {
        op: "applyBatch",
        ops: [
          { content: "# Should not write\n", expectedSha256: sha256(mem1), op: "write", path: ".pi/memory/fact1.md" },
          { content: "# Brand new\n", expectedMissing: true, op: "write", path: ".pi/memory/fact2.md" },
          { expectedSha256: sha256(index1), op: "delete", path: ".pi/memory/MEMORY.md" },
        ],
      },
      storageRoot,
      target,
    });
    assert.equal(staleApply.status, "conflict");
    if (staleApply.status === "conflict") {
      assert.equal(staleApply.conflicts[0]?.path, ".pi/memory/fact1.md");
      assert.equal(staleApply.conflicts[0]?.reason, "sha256_mismatch");
    }
    // Neither fact2.md nor MEMORY.md deletion happened!
    assert.equal(await lstat(join(workspacePath, ".pi", "memory", "fact2.md")).catch(() => null), null);
    assert.equal(await readFile(join(workspacePath, ".pi", "memory", "MEMORY.md"), "utf8"), index1);
  });

  it("rejects traversal, absolute paths, .git, reserved device names, and prefix escapes", async () => {
    const { workspacePath, storageRoot } = await makeWorkspace();
    await writeFile(join(workspacePath, ".env"), "SECRET=123\n", "utf8");
    const target = { workspacePath };
    const prefixes = [".pi/memory"];

    for (const badPath of [
      ".env",
      ".pi/memory/../.env",
      ".pi/memory/../../etc/passwd",
      "/etc/passwd",
      "C:\\Windows\\win.ini",
      ".pi/memory/.git/config",
      ".pi/memory/.GIT/hooks",
      ".pi/memory/nul.md",
      ".pi/memory/CON.txt",
      ".pi/memory/bad\u0000name.md",
      ".pi/memory/trailing.",
      ".pi/memory-other/file.md",
    ]) {
      await assert.rejects(
        executeScopedWorkspaceRead({
          allowedPrefixes: prefixes,
          request: { op: "readBatch", paths: [badPath] },
          target,
        }),
        (err: unknown) => err instanceof ScopedWorkspaceFileError,
        `read should reject ${badPath}`,
      );
      await assert.rejects(
        executeScopedWorkspaceWrite({
          allowedPrefixes: prefixes,
          request: { op: "applyBatch", ops: [{ content: "x", op: "write", path: badPath }] },
          storageRoot,
          target,
        }),
        (err: unknown) => err instanceof ScopedWorkspaceFileError,
        `write should reject ${badPath}`,
      );
    }

    // Remote workspace is strictly rejected
    await assert.rejects(
      executeScopedWorkspaceWrite({
        allowedPrefixes: prefixes,
        request: { op: "applyBatch", ops: [{ content: "x", op: "write", path: ".pi/memory/a.md" }] },
        storageRoot,
        target: { workspacePath, remoteSessionId: "ssh-1" },
      }),
      (err: unknown) => err instanceof ScopedWorkspaceFileError && err.code === "remote_unsupported",
    );
  });

  it("detects and rejects symbolic links on parent directories and target files", async () => {
    const { root, workspacePath, storageRoot } = await makeWorkspace();
    const outsideDir = join(root, "outside");
    await mkdir(outsideDir, { recursive: true });
    await writeFile(join(outsideDir, "secret.md"), "TOP SECRET\n", "utf8");
    await mkdir(join(workspacePath, ".pi"), { recursive: true });

    let symlinkCreated = false;
    try {
      await symlink(outsideDir, join(workspacePath, ".pi", "memory"), "junction");
      symlinkCreated = true;
    } catch {
      // Skip symlink creation if OS permissions disallow it (rare on modern Windows/POSIX)
    }
    if (symlinkCreated) {
      await assert.rejects(
        executeScopedWorkspaceRead({
          allowedPrefixes: [".pi/memory"],
          request: { op: "list", prefix: ".pi/memory" },
          target: { workspacePath },
        }),
        (err: unknown) => err instanceof ScopedWorkspaceFileError && err.code === "symlink",
      );
      await assert.rejects(
        executeScopedWorkspaceWrite({
          allowedPrefixes: [".pi/memory"],
          request: { op: "applyBatch", ops: [{ content: "x", op: "write", path: ".pi/memory/pwn.md" }] },
          storageRoot,
          target: { workspacePath },
        }),
        (err: unknown) => err instanceof ScopedWorkspaceFileError && err.code === "symlink",
      );
    }
  });

  it("serializes runner batch writes and extension locked operations through shared workspace lock", async () => {
    const { workspacePath, storageRoot } = await makeWorkspace();
    const events: string[] = [];

    let lockEntered!: () => void;
    const enteredPromise = new Promise<void>((resolve) => {
      lockEntered = resolve;
    });
    let releaseExtension!: () => void;
    const releasePromise = new Promise<void>((resolve) => {
      releaseExtension = resolve;
    });

    const extensionOp = withScopedWorkspaceFileLock({ storageRoot, workspacePath }, async () => {
      events.push("ext:start");
      lockEntered();
      await releasePromise;
      await mkdir(join(workspacePath, ".pi", "memory"), { recursive: true });
      await writeFile(join(workspacePath, ".pi", "memory", "shared.md"), "from-ext", "utf8");
      events.push("ext:end");
    });

    await enteredPromise;
    const runnerOp = executeScopedWorkspaceWrite({
      allowedPrefixes: [".pi/memory"],
      request: {
        op: "applyBatch",
        ops: [{ content: "from-runner", expectedMissing: true, op: "write", path: ".pi/memory/shared.md" }],
      },
      storageRoot,
      target: { workspacePath },
    }).then((res) => {
      events.push(`runner:${res.status}`);
      return res;
    });

    // Give runnerOp a tick to queue behind the shared lock
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(events, ["ext:start"]);

    releaseExtension();
    const [, runnerRes] = await Promise.all([extensionOp, runnerOp]);
    assert.deepEqual(events, ["ext:start", "ext:end", "runner:conflict"]);
    assert.equal(runnerRes.status, "conflict");
    assert.equal(await readFile(join(workspacePath, ".pi", "memory", "shared.md"), "utf8"), "from-ext");
  });
});
