import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createNodePluginFileReferenceStorage,
  createNodePluginFileReferenceWorkspacePort,
} from "./nativePluginFileReferenceStorage.js";

const tempDirs: string[] = [];

async function makeTemp(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

afterEach(async () => {
  const pending = tempDirs.splice(0);
  await Promise.all(pending.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("node workspace file port", () => {
  it("reads a regular file inside the workspace without returning a path", async () => {
    const workspace = await makeTemp("plugin-file-ref-workspace-");
    const path = join(workspace, "src", "notes.txt");
    await mkdir(join(workspace, "src"), { recursive: true });
    await writeFile(path, "hello");

    const result = await createNodePluginFileReferenceWorkspacePort().read({
      workspaceRoot: workspace,
      path,
      maxBytes: 1024,
    });
    expect(result.status).toBe("read");
    if (result.status !== "read") return;
    expect(decoder.decode(result.bytes)).toBe("hello");
    expect(result.displayName).toBe("notes.txt");
    expect(result).not.toHaveProperty("path");
  });

  it("rejects paths outside the workspace and traversal segments", async () => {
    const workspace = await makeTemp("plugin-file-ref-workspace-");
    const outside = await makeTemp("plugin-file-ref-outside-");
    const outsideFile = join(outside, "secret.txt");
    await writeFile(outsideFile, "secret");
    const port = createNodePluginFileReferenceWorkspacePort();

    await expect(
      port.read({ workspaceRoot: workspace, path: outsideFile, maxBytes: 1024 }),
    ).resolves.toEqual({ status: "rejected", reason: "target-outside-workspace" });
    await expect(
      port.read({
        workspaceRoot: workspace,
        path: join(workspace, "..", "secret.txt"),
        maxBytes: 1024,
      }),
    ).resolves.toEqual({ status: "rejected", reason: "target-outside-workspace" });
    await expect(
      port.read({ workspaceRoot: "relative/root", path: outsideFile, maxBytes: 1024 }),
    ).resolves.toEqual({ status: "rejected", reason: "target-outside-workspace" });
  });

  it("rejects symlinks, directories and missing files", async () => {
    const workspace = await makeTemp("plugin-file-ref-workspace-");
    const outside = await makeTemp("plugin-file-ref-outside-");
    const outsideFile = join(outside, "secret.txt");
    await writeFile(outsideFile, "secret");
    await mkdir(join(workspace, "dir"));
    const port = createNodePluginFileReferenceWorkspacePort();

    const linked = await symlink(outsideFile, join(workspace, "link.txt"), "file")
      .then(() => true)
      .catch(() => false);
    if (linked) {
      await expect(
        port.read({ workspaceRoot: workspace, path: join(workspace, "link.txt"), maxBytes: 1024 }),
      ).resolves.toEqual({ status: "rejected", reason: "target-not-regular-file" });
    }

    await expect(
      port.read({ workspaceRoot: workspace, path: join(workspace, "dir"), maxBytes: 1024 }),
    ).resolves.toEqual({ status: "rejected", reason: "target-not-regular-file" });
    await expect(
      port.read({ workspaceRoot: workspace, path: join(workspace, "missing.txt"), maxBytes: 1024 }),
    ).resolves.toEqual({ status: "rejected", reason: "target-not-regular-file" });
  });

  it("rejects a file above the byte bound before reading it", async () => {
    const workspace = await makeTemp("plugin-file-ref-workspace-");
    const path = join(workspace, "big.bin");
    await writeFile(path, encoder.encode("0123456789"));

    await expect(
      createNodePluginFileReferenceWorkspacePort().read({
        workspaceRoot: workspace,
        path,
        maxBytes: 4,
      }),
    ).resolves.toEqual({ status: "rejected", reason: "target-too-large" });
  });
});

describe("node workspace open resolution", () => {
  /** 生产适配器必须实现执行期解析；测试里把它收窄成非可选调用。 */
  function openResolver() {
    const port = createNodePluginFileReferenceWorkspacePort();
    const resolve = port.resolveForOpen;
    if (!resolve) throw new Error("node workspace port must resolve files for opening");
    return (input: { workspaceRoot: string; relativePath: string }) => resolve.call(port, input);
  }

  it("reports the anchored root, relative path and file identity when reading", async () => {
    const workspace = await makeTemp("plugin-file-ref-workspace-");
    await mkdir(join(workspace, "src"), { recursive: true });
    const path = join(workspace, "src", "notes.txt");
    await writeFile(path, "hello");

    const result = await createNodePluginFileReferenceWorkspacePort().read({
      workspaceRoot: workspace,
      path,
      maxBytes: 1024,
    });
    expect(result.status).toBe("read");
    if (result.status !== "read") return;
    expect(result.openTarget?.relativePath).toBe("src/notes.txt");
    expect(result.openTarget?.workspaceRoot).toBe(await realpath(workspace));
    // 文件系统不提供 inode 时只能是 null，不能拿 0 当“已验证”。
    const identity = result.openTarget?.identity;
    if (identity) {
      expect(identity.dev).toBeGreaterThan(0);
      expect(identity.ino).toBeGreaterThan(0);
    } else {
      expect(identity).toBeNull();
    }
  });

  it("resolves a regular file for opening without leaving the workspace", async () => {
    const workspace = await makeTemp("plugin-file-ref-workspace-");
    await mkdir(join(workspace, "src"), { recursive: true });
    await writeFile(join(workspace, "src", "notes.txt"), "hello");
    const resolveForOpen = openResolver();
    const root = await realpath(workspace);

    const resolved = await resolveForOpen({
      workspaceRoot: workspace,
      relativePath: "src/notes.txt",
    });
    expect(resolved.status).toBe("resolved");
    if (resolved.status !== "resolved") return;
    expect(resolved.workspaceRoot).toBe(root);
    expect(resolved.path).toBe(join(root, "src", "notes.txt"));
    expect(resolved.identity?.ino).toBeGreaterThan(0);
  });

  it("rejects traversal, absolute paths, symlinks, directories and missing files", async () => {
    const workspace = await makeTemp("plugin-file-ref-workspace-");
    const outside = await makeTemp("plugin-file-ref-outside-");
    await writeFile(join(outside, "secret.txt"), "secret");
    await mkdir(join(workspace, "dir"));
    const resolveForOpen = openResolver();

    for (const relativePath of ["../secret.txt", "/etc/passwd", ""]) {
      await expect(resolveForOpen({ workspaceRoot: workspace, relativePath })).resolves.toEqual({
        status: "rejected",
        reason: "target-outside-workspace",
      });
    }

    await expect(
      resolveForOpen({ workspaceRoot: workspace, relativePath: "dir" }),
    ).resolves.toEqual({ status: "rejected", reason: "target-not-regular-file" });
    await expect(
      resolveForOpen({ workspaceRoot: workspace, relativePath: "missing.txt" }),
    ).resolves.toEqual({ status: "rejected", reason: "target-not-regular-file" });

    const linked = await symlink(join(outside, "secret.txt"), join(workspace, "link.txt"), "file")
      .then(() => true)
      .catch(() => false);
    if (linked) {
      await expect(
        resolveForOpen({ workspaceRoot: workspace, relativePath: "link.txt" }),
      ).resolves.toEqual({ status: "rejected", reason: "target-not-regular-file" });
    }
  });

  it("reports a different file identity after the path is replaced", async () => {
    const workspace = await makeTemp("plugin-file-ref-workspace-");
    const path = join(workspace, "notes.txt");
    await writeFile(path, "first");
    const resolveForOpen = openResolver();
    const root = await realpath(workspace);

    const before = await resolveForOpen({ workspaceRoot: root, relativePath: "notes.txt" });
    expect(before.status).toBe("resolved");
    if (before.status !== "resolved" || !before.identity) return;

    await rm(path);
    await writeFile(path, "second");
    const after = await resolveForOpen({ workspaceRoot: root, relativePath: "notes.txt" });
    expect(after.status).toBe("resolved");
    if (after.status !== "resolved") return;
    expect(after.identity?.ino).not.toBe(before.identity.ino);
  });
});

describe("node blob storage", () => {
  it("stores bytes by opaque id and removes idempotently", async () => {
    const rootDir = await makeTemp("plugin-file-ref-store-");
    const storage = createNodePluginFileReferenceStorage({ rootDir });
    const bytes = encoder.encode("stored bytes");

    const { blobId } = await storage.put({ referenceId: "ref-a", bytes });
    expect(blobId).toMatch(/^[A-Za-z0-9_-]+$/u);
    const stored = await storage.read(blobId);
    expect(stored).not.toBeNull();
    if (stored) expect(decoder.decode(stored)).toBe("stored bytes");
    await storage.remove(blobId);
    await expect(storage.read(blobId)).resolves.toBeNull();
    await expect(storage.remove(blobId)).resolves.toBeUndefined();
  });

  it("never joins a storage key that could escape the root", async () => {
    const rootDir = await makeTemp("plugin-file-ref-store-");
    const storage = createNodePluginFileReferenceStorage({ rootDir });

    await expect(storage.read("../escape")).resolves.toBeNull();
    await expect(storage.remove("..\\escape")).resolves.toBeUndefined();

    const unsafe = createNodePluginFileReferenceStorage({
      rootDir,
      createBlobId: () => "../escape",
    });
    await expect(
      unsafe.put({ referenceId: "ref-a", bytes: encoder.encode("x") }),
    ).rejects.toThrow();
  });
});
