import { createServer } from "node:net";
import type { Dir } from "node:fs";
import { lstat, mkdir, mkdtemp, open, opendir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { WorkspaceFilesFileSystem } from "./nativePluginWorkspaceFilesAccess.js";
import {
  PLUGIN_WORKSPACE_FILES_READ_CAPABILITY,
  PLUGIN_WORKSPACE_FILES_READ_CONTRACT_VERSION,
  PLUGIN_WORKSPACE_FILES_READ_LIMITS,
  type PluginWorkspaceFilesReadResult,
} from "./nativePluginWorkspaceFilesRead.js";
import { createWorkspaceFilesReadAdapter } from "./nativePluginWorkspaceFilesReadAdapter.js";

const workspaces: string[] = [];
const realFileSystem: WorkspaceFilesFileSystem = {
  lstat: (path) => lstat(path),
  open: (path, flags) => open(path, flags),
  opendir: (path) => opendir(path) as Promise<Dir>,
};

async function makeWorkspace(prefix = "workspace-files-"): Promise<string> {
  const workspace = await mkdtemp(join(tmpdir(), prefix));
  workspaces.push(workspace);
  return workspace;
}

async function makeAdapter(workspacePath: string, fileSystem?: WorkspaceFilesFileSystem) {
  return createWorkspaceFilesReadAdapter({ workspacePath, fileSystem });
}

function expectFailure(result: PluginWorkspaceFilesReadResult, code: string) {
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe(code);
}

function expectRange(result: PluginWorkspaceFilesReadResult) {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(`range read failed: ${result.error.code}`);
  expect(result.view.kind).toBe("range");
  if (result.view.kind !== "range") throw new Error("unexpected view");
  return result.view;
}

function expectPage(result: PluginWorkspaceFilesReadResult) {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(`page read failed: ${result.error.code}`);
  expect(result.view.kind).not.toBe("range");
  if (result.view.kind === "range") throw new Error("unexpected range view");
  return result.view;
}

async function trySymlink(
  target: string,
  path: string,
  type: "file" | "dir" | "junction",
): Promise<boolean> {
  try {
    await symlink(target, path, type);
    return true;
  } catch {
    return false;
  }
}

afterEach(async () => {
  const pending = workspaces.splice(0);
  await Promise.all(pending.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("payload", () => {
  it("does not issue a cursor it cannot accept for a long multibyte directory path", async () => {
    const workspace = await makeWorkspace();
    const directory = "字".repeat(145);
    await mkdir(join(workspace, directory));
    await Promise.all(["a.txt", "b.txt"].map((name) => writeFile(join(workspace, directory, name), "x")));
    const page = expectPage(await (await makeAdapter(workspace)).read({ view: "list", path: directory, limit: 1 }));
    expect(page.entries).toHaveLength(1);
    expect(page.truncated).toBe(true);
    expect(page.nextCursor).toBeNull();
  });
  it("发布能力 ID、契约版本与上限，且适配器只有读取入口", async () => {
    expect(PLUGIN_WORKSPACE_FILES_READ_CAPABILITY).toBe("workspace.files.read");
    expect(PLUGIN_WORKSPACE_FILES_READ_CONTRACT_VERSION).toBe(1);
    expect(PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxRangeBytes).toBeGreaterThan(
      PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxSearchResults,
    );
    const workspace = await makeWorkspace();
    const adapter = await makeAdapter(workspace);
    expect(Object.keys(adapter).sort()).toEqual(["read", "workspaceKey"]);
    expect(adapter.workspaceKey).toBe(workspace);
  });

  it("拒绝插件载荷里的工作区字段与写入/命令字段", async () => {
    const workspace = await makeWorkspace();
    await writeFile(join(workspace, "a.txt"), "a");
    const adapter = await makeAdapter(workspace, realFileSystem);
    const payloads: unknown[] = [
      { view: "list", path: "", workspacePath: workspace },
      { view: "list", path: "", workspaceIdentity: "other" },
      { view: "list", path: "", workspaceKey: "other" },
      { view: "list", path: "", rootPath: workspace },
      { view: "search", query: "a", rootPath: workspace },
      { view: "page", cursor: "x", workspacePath: workspace },
      { view: "range", path: "a.txt", workspacePath: workspace },
      { view: "range", path: "a.txt", absolutePath: "/etc/passwd" },
      { view: "list", path: "", command: "ls" },
      { view: "list", path: "", args: ["-la"] },
      { view: "range", path: "a.txt", shell: true },
      { view: "range", path: "a.txt", encoding: "latin1" },
    ];
    for (const payload of payloads) {
      const result = await adapter.read(payload);
      expectFailure(result, "invalid_request");
      if (result.ok) continue;
      expect(result.error.message).not.toContain(workspace);
    }
  });

  it("拒绝未知视图、非对象载荷与非法数值", async () => {
    const workspace = await makeWorkspace();
    await writeFile(join(workspace, "a.txt"), "a");
    const adapter = await makeAdapter(workspace, realFileSystem);
    const payloads: unknown[] = [
      null,
      "list",
      [],
      { view: "write", path: "a.txt" },
      { view: "list", path: "", limit: 0 },
      { view: "list", path: "", limit: 1.5 },
      { view: "list", path: "", limit: "10" },
      { view: "search" },
      { view: "search", query: "" },
      { view: "search", query: "a".repeat(PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxQueryChars + 1) },
      { view: "page" },
      { view: "page", cursor: 42 },
      { view: "range", path: "a.txt", offset: -1 },
      { view: "range", path: "a.txt", offset: 1.5 },
      { view: "range", path: "a.txt", length: 0 },
      { view: "range", path: "a.txt", length: Number.NaN },
    ];
    for (const payload of payloads) {
      expectFailure(await adapter.read(payload), "invalid_request");
    }
    expectFailure(await adapter.read({ view: "list", path: null }), "invalid_request");
    expectFailure(await adapter.read({ view: "range" }), "invalid_path");
  });

  it("成功载荷不回带工作区绝对路径", async () => {
    const workspace = await makeWorkspace();
    await mkdir(join(workspace, "nested"));
    await writeFile(join(workspace, "nested", "a.txt"), "hello");
    const adapter = await makeAdapter(workspace, realFileSystem);
    const results = [
      await adapter.read({ view: "list", path: "" }),
      await adapter.read({ view: "search", query: "a" }),
      await adapter.read({ view: "range", path: "nested/a.txt", length: 8 }),
    ];
    for (const result of results) {
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      const serialized = JSON.stringify(result.view);
      expect(serialized).not.toContain(workspace);
      expect(serialized).not.toContain(tmpdir());
      expect(Object.keys(result.view)).not.toContain("workspacePath");
    }
  });
});

describe("list", () => {
  it("列举根目录与子目录，返回工作区相对路径和有界元数据", async () => {
    const workspace = await makeWorkspace();
    await mkdir(join(workspace, "nested", "deep"), { recursive: true });
    await writeFile(join(workspace, "root.txt"), "0123456789");
    await writeFile(join(workspace, "nested", "a.txt"), "a");
    const adapter = await makeAdapter(workspace, realFileSystem);

    const root = expectPage(await adapter.read({ view: "list" }));
    expect(root.kind).toBe("list");
    expect(root.path).toBe("");
    expect(root.query).toBe(null);
    expect(root.truncated).toBe(false);
    expect(root.nextCursor).toBe(null);
    const byName = new Map(root.entries.map((entry) => [entry.name, entry]));
    expect(byName.get("root.txt")).toEqual({
      name: "root.txt",
      path: "root.txt",
      type: "file",
      sizeBytes: 10,
    });
    expect(byName.get("nested")).toEqual({
      name: "nested",
      path: "nested",
      type: "directory",
      sizeBytes: null,
    });

    const nested = expectPage(await adapter.read({ view: "list", path: "nested" }));
    expect(nested.path).toBe("nested");
    expect(nested.entries.map((entry) => entry.path).sort()).toEqual([
      "nested/a.txt",
      "nested/deep",
    ]);
  });

  it("空目录与文件作为目录分别返回空页与 not_directory", async () => {
    const workspace = await makeWorkspace();
    await mkdir(join(workspace, "empty"));
    await writeFile(join(workspace, "file.txt"), "x");
    const adapter = await makeAdapter(workspace, realFileSystem);

    const empty = expectPage(await adapter.read({ view: "list", path: "empty" }));
    expect(empty.entries).toEqual([]);
    expect(empty.truncated).toBe(false);
    expect(empty.nextCursor).toBe(null);

    expectFailure(await adapter.read({ view: "list", path: "file.txt" }), "not_directory");
    expectFailure(await adapter.read({ view: "list", path: "missing" }), "not_found");
  });

  it("按 limit 分页，游标续页不重复不丢条目", async () => {
    const workspace = await makeWorkspace();
    const names = ["a.txt", "b.txt", "c.txt", "d.txt", "e.txt"];
    for (const name of names) await writeFile(join(workspace, name), name);
    const adapter = await makeAdapter(workspace, realFileSystem);

    const collected: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    let firstPageTruncated = false;
    do {
      const page = expectPage(
        cursor === null
          ? await adapter.read({ view: "list", limit: 2 })
          : await adapter.read({ view: "page", cursor }),
      );
      if (pages === 0) firstPageTruncated = page.truncated;
      collected.push(...page.entries.map((entry) => entry.name));
      cursor = page.nextCursor;
      pages += 1;
      expect(pages).toBeLessThan(10);
      if (cursor)
        expect(cursor.length).toBeLessThanOrEqual(
          PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxCursorChars,
        );
    } while (cursor);
    expect(firstPageTruncated).toBe(true);
    expect(pages).toBe(3);
    expect(collected.sort()).toEqual([...names].sort());
    expect(new Set(collected).size).toBe(names.length);
  });

  it("拒绝伪造、跨工作区与超长游标", async () => {
    const workspace = await makeWorkspace();
    for (const name of ["a.txt", "b.txt", "c.txt"]) await writeFile(join(workspace, name), name);
    const other = await makeWorkspace();
    await writeFile(join(other, "a.txt"), "a");
    const adapter = await makeAdapter(workspace, realFileSystem);
    const otherAdapter = await makeAdapter(other, realFileSystem);

    const first = expectPage(await adapter.read({ view: "list", limit: 1 }));
    expect(first.nextCursor).not.toBe(null);
    const cursor = first.nextCursor ?? "";

    expectFailure(await adapter.read({ view: "page", cursor: `${cursor}x` }), "cursor_invalid");
    expectFailure(
      await adapter.read({ view: "page", cursor: cursor.slice(0, -2) + "AA" }),
      "cursor_invalid",
    );
    expectFailure(await otherAdapter.read({ view: "page", cursor }), "cursor_invalid");
    expectFailure(
      await adapter.read({
        view: "page",
        cursor: "a".repeat(PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxCursorChars + 1),
      }),
      "cursor_invalid",
    );
    expectFailure(await adapter.read({ view: "page", cursor: "not-a-cursor" }), "cursor_invalid");
  });

  it.each([
    ["绝对路径", "/etc"],
    ["上跳", ".."],
    ["嵌套上跳", "a/../../b"],
    ["尾随上跳", "a/.."],
    ["反斜杠", "a\\b"],
    ["盘符", "C:/windows"],
    ["盘符相对", "c:windows"],
    ["NUL", "a\u0000b"],
    ["控制字符", "a\u0001b"],
    ["尾随斜杠", "a/"],
    ["空段", "a//b"],
    ["点段", "a/./b"],
    ["当前目录", "."],
    ["首尾空白", " a.txt"],
    ["超长", "a".repeat(PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxPathChars + 1)],
    [
      "超深",
      Array.from({ length: PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxDepth + 1 }, () => "a").join("/"),
    ],
    ["数据流", "a.txt:stream"],
  ])("拒绝路径逃逸与不可移植名称：%s", async (_label, path) => {
    const workspace = await makeWorkspace();
    await writeFile(join(workspace, "a.txt"), "a");
    const adapter = await makeAdapter(workspace, realFileSystem);
    expectFailure(await adapter.read({ view: "list", path }), "invalid_path");
    expectFailure(await adapter.read({ view: "range", path, length: 4 }), "invalid_path");
  });

  it("符号链接条目不出现在列表里，符号链接目录不可列举", async () => {
    const workspace = await makeWorkspace();
    const outside = await makeWorkspace("workspace-files-outside-");
    await writeFile(join(outside, "secret.txt"), "secret");
    await writeFile(join(workspace, "real.txt"), "real");
    const linkedFile = await trySymlink(
      join(outside, "secret.txt"),
      join(workspace, "link.txt"),
      "file",
    );
    const linkedDir = await trySymlink(outside, join(workspace, "linkdir"), "junction");
    const adapter = await makeAdapter(workspace, realFileSystem);

    const page = expectPage(await adapter.read({ view: "list" }));
    const names = page.entries.map((entry) => entry.name);
    expect(names).toContain("real.txt");
    expect(names).not.toContain("secret.txt");
    if (linkedFile) expect(names).not.toContain("link.txt");
    if (linkedDir) {
      expect(names).not.toContain("linkdir");
      expectFailure(await adapter.read({ view: "list", path: "linkdir" }), "symlink");
      expectFailure(
        await adapter.read({ view: "range", path: "linkdir/secret.txt", length: 8 }),
        "symlink",
      );
    }
  });

  it("扫描预算限制单页可覆盖的条目数", async () => {
    const workspace = await makeWorkspace();
    const total = PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxScanEntries + 10;
    for (let index = 0; index < total; index += 1) {
      await writeFile(join(workspace, `f${String(index).padStart(5, "0")}.txt`), "");
    }
    const adapter = await makeAdapter(workspace, realFileSystem);

    let cursor: string | null = null;
    let delivered = 0;
    let lastTruncated = false;
    let pages = 0;
    do {
      const page = expectPage(
        cursor === null
          ? await adapter.read({ view: "list", limit: 200 })
          : await adapter.read({ view: "page", cursor }),
      );
      delivered += page.entries.length;
      lastTruncated = page.truncated;
      cursor = page.nextCursor;
      pages += 1;
      expect(pages).toBeLessThan(20);
    } while (cursor);
    expect(delivered).toBe(PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxScanEntries);
    expect(lastTruncated).toBe(true);
  });
});

describe("search", () => {
  it("按名称大小写无关匹配，返回工作区相对路径", async () => {
    const workspace = await makeWorkspace();
    await mkdir(join(workspace, "src", "deep"), { recursive: true });
    await writeFile(join(workspace, "README.md"), "x");
    await writeFile(join(workspace, "src", "deep", "ReadModel.ts"), "x");
    await writeFile(join(workspace, "src", "other.ts"), "x");
    const adapter = await makeAdapter(workspace, realFileSystem);

    const page = expectPage(await adapter.read({ view: "search", query: "read" }));
    expect(page.kind).toBe("search");
    expect(page.path).toBe(null);
    expect(page.query).toBe("read");
    expect(page.entries.map((entry) => entry.path).sort()).toEqual([
      "README.md",
      "src/deep/ReadModel.ts",
    ]);
    expect(page.entries.every((entry) => entry.type === "file")).toBe(true);
  });

  it("不进入 VCS/依赖目录，也不跟随符号链接目录", async () => {
    const workspace = await makeWorkspace();
    const outside = await makeWorkspace("workspace-files-outside-");
    await mkdir(join(workspace, ".git"), { recursive: true });
    await mkdir(join(workspace, "node_modules", "pkg"), { recursive: true });
    await writeFile(join(workspace, ".git", "config.txt"), "x");
    await writeFile(join(workspace, "node_modules", "pkg", "index.txt"), "x");
    await writeFile(join(workspace, "keep.txt"), "x");
    await writeFile(join(outside, "outside.txt"), "x");
    const linked = await trySymlink(outside, join(workspace, "linked"), "junction");
    const adapter = await makeAdapter(workspace, realFileSystem);

    const page = expectPage(await adapter.read({ view: "search", query: "index" }));
    expect(page.entries).toEqual([]);
    const git = expectPage(await adapter.read({ view: "search", query: "config" }));
    expect(git.entries).toEqual([]);
    const outsideHit = expectPage(await adapter.read({ view: "search", query: "outside" }));
    expect(outsideHit.entries).toEqual([]);
    if (linked) {
      const viaLink = expectPage(await adapter.read({ view: "search", query: "outside" }));
      expect(viaLink.entries).toEqual([]);
    }
    const keep = expectPage(await adapter.read({ view: "search", query: "keep" }));
    expect(keep.entries.map((entry) => entry.path)).toEqual(["keep.txt"]);
  });

  it("搜索分页游标续页", async () => {
    const workspace = await makeWorkspace();
    for (const name of ["hit-1.txt", "hit-2.txt", "hit-3.txt", "miss.txt"]) {
      await writeFile(join(workspace, name), "x");
    }
    const adapter = await makeAdapter(workspace, realFileSystem);

    const first = expectPage(await adapter.read({ view: "search", query: "hit", limit: 2 }));
    expect(first.entries).toHaveLength(2);
    expect(first.truncated).toBe(true);
    expect(first.nextCursor).not.toBe(null);
    const second = expectPage(await adapter.read({ view: "page", cursor: first.nextCursor ?? "" }));
    expect(second.kind).toBe("search");
    expect(second.query).toBe("hit");
    expect(second.entries).toHaveLength(1);
    expect(second.nextCursor).toBe(null);
    const collected = [...first.entries, ...second.entries].map((entry) => entry.path).sort();
    expect(collected).toEqual(["hit-1.txt", "hit-2.txt", "hit-3.txt"]);
  });

  it("扫描预算耗尽时标记 truncated 且不给无法续页的游标", async () => {
    const workspace = await makeWorkspace();
    const filler = PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxScanEntries;
    for (let index = 0; index < filler; index += 1) {
      await writeFile(join(workspace, `a${String(index).padStart(5, "0")}.txt`), "");
    }
    await mkdir(join(workspace, "zzz"));
    await writeFile(join(workspace, "zzz", "needle.txt"), "");
    const adapter = await makeAdapter(workspace, realFileSystem);

    const page = expectPage(await adapter.read({ view: "search", query: "needle" }));
    expect(page.entries).toEqual([]);
    expect(page.truncated).toBe(true);
    expect(page.nextCursor).toBe(null);
    expect(page.scanned).toBe(PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxScanEntries);
  });

  it("超过深度上限的目录不遍历并标记 truncated", async () => {
    const workspace = await makeWorkspace();
    let nested = workspace;
    for (let depth = 0; depth < PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxDepth + 3; depth += 1) {
      nested = join(nested, "d");
      await mkdir(nested);
    }
    await writeFile(join(nested, "deep-needle.txt"), "x");
    await writeFile(join(workspace, "shallow-needle.txt"), "x");
    const adapter = await makeAdapter(workspace, realFileSystem);

    const page = expectPage(await adapter.read({ view: "search", query: "needle" }));
    expect(page.entries.map((entry) => entry.path)).toEqual(["shallow-needle.txt"]);
    expect(page.truncated).toBe(true);
  });
});

describe("range", () => {
  it("读取 ASCII 片段并报告边界", async () => {
    const workspace = await makeWorkspace();
    await writeFile(join(workspace, "a.txt"), "0123456789");
    const adapter = await makeAdapter(workspace, realFileSystem);

    const first = expectRange(
      await adapter.read({ view: "range", path: "a.txt", offset: 0, length: 4 }),
    );
    expect(first).toMatchObject({
      path: "a.txt",
      offset: 0,
      text: "0123",
      bytes: 4,
      totalBytes: 10,
      truncated: true,
      nextOffset: 4,
      binary: false,
    });
    const second = expectRange(
      await adapter.read({ view: "range", path: "a.txt", offset: 4, length: 4 }),
    );
    expect(second.text).toBe("4567");
    const third = expectRange(
      await adapter.read({ view: "range", path: "a.txt", offset: 8, length: 4 }),
    );
    expect(third).toMatchObject({ text: "89", bytes: 2, truncated: false, nextOffset: null });
  });

  it("UTF-8 片段不切半个字符，页码可拼回原文", async () => {
    const workspace = await makeWorkspace();
    const content = "你好，世界\nemoji: 😀🙂\nend";
    await writeFile(join(workspace, "utf8.txt"), content, "utf8");
    const adapter = await makeAdapter(workspace, realFileSystem);

    const first = expectRange(await adapter.read({ view: "range", path: "utf8.txt", length: 4 }));
    expect(first.binary).toBe(false);
    expect(first.bytes).toBe(3);
    expect(first.text).toBe("你");
    expect(first.text).toHaveLength(1);
    expect(first.truncated).toBe(true);
    expect(first.nextOffset).toBe(3);

    let offset = 0;
    let collected = "";
    for (let page = 0; page < 40; page += 1) {
      const view = expectRange(
        await adapter.read({ view: "range", path: "utf8.txt", offset, length: 5 }),
      );
      expect(view.text).not.toContain("\uFFFD");
      collected += view.text;
      if (view.nextOffset === null) break;
      expect(view.nextOffset).toBeGreaterThan(offset);
      offset = view.nextOffset;
    }
    expect(collected).toBe(content);
  });

  it("请求起点落在字符中间时向后对齐", async () => {
    const workspace = await makeWorkspace();
    await writeFile(join(workspace, "utf8.txt"), "你好", "utf8");
    const adapter = await makeAdapter(workspace, realFileSystem);

    const inside = expectRange(
      await adapter.read({ view: "range", path: "utf8.txt", offset: 1, length: 8 }),
    );
    expect(inside.offset).toBe(3);
    expect(inside.text).toBe("好");
    expect(inside.bytes).toBe(3);

    const second = expectRange(
      await adapter.read({ view: "range", path: "utf8.txt", offset: 2, length: 8 }),
    );
    expect(second.offset).toBe(3);
    expect(second.text).toBe("好");
  });

  it("长度按上限钳制，过小长度仍保证前进", async () => {
    const workspace = await makeWorkspace();
    const content = "x".repeat(PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxRangeBytes + 32);
    await writeFile(join(workspace, "big.txt"), content);
    await writeFile(join(workspace, "emoji.txt"), "😀😀", "utf8");
    const adapter = await makeAdapter(workspace, realFileSystem);

    const clamped = expectRange(
      await adapter.read({
        view: "range",
        path: "big.txt",
        length: PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxRangeBytes * 4,
      }),
    );
    expect(clamped.text.length).toBe(PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxRangeBytes);
    expect(clamped.truncated).toBe(true);

    const tiny = expectRange(await adapter.read({ view: "range", path: "emoji.txt", length: 1 }));
    expect(tiny.bytes).toBe(4);
    expect(tiny.text).toBe("😀");
    expect(tiny.nextOffset).toBe(4);
  });

  it("起点越过 EOF 返回空片段", async () => {
    const workspace = await makeWorkspace();
    await writeFile(join(workspace, "a.txt"), "abc");
    const adapter = await makeAdapter(workspace, realFileSystem);

    const past = expectRange(await adapter.read({ view: "range", path: "a.txt", offset: 99 }));
    expect(past).toMatchObject({
      text: "",
      bytes: 0,
      truncated: false,
      nextOffset: null,
      binary: false,
    });
    const eof = expectRange(await adapter.read({ view: "range", path: "a.txt", offset: 3 }));
    expect(eof.text).toBe("");
    expect(eof.truncated).toBe(false);
  });

  it("非 UTF-8 与含 NUL 的内容标记 binary 且不交付正文", async () => {
    const workspace = await makeWorkspace();
    await writeFile(join(workspace, "latin1.bin"), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
    await writeFile(join(workspace, "nul.bin"), Buffer.from([0x61, 0x00, 0x62]));
    await writeFile(join(workspace, "stray.bin"), Buffer.from([0x80, 0x80, 0x61]));
    const adapter = await makeAdapter(workspace, realFileSystem);

    const latin1 = expectRange(
      await adapter.read({ view: "range", path: "latin1.bin", length: 8 }),
    );
    expect(latin1.binary).toBe(true);
    expect(latin1.text).toBe("");
    const nul = expectRange(await adapter.read({ view: "range", path: "nul.bin", length: 8 }));
    expect(nul.binary).toBe(true);
    expect(nul.text).toBe("");
    const stray = expectRange(await adapter.read({ view: "range", path: "stray.bin", length: 8 }));
    expect(stray.binary).toBe(true);
    expect(stray.text).toBe("");
  });

  it("起点对齐到字符末尾且后面没有内容时返回空片段", async () => {
    const workspace = await makeWorkspace();
    await writeFile(join(workspace, "emoji.txt"), "\u{1F600}", "utf8");
    const adapter = await makeAdapter(workspace, realFileSystem);

    const view = expectRange(
      await adapter.read({ view: "range", path: "emoji.txt", offset: 2, length: 8 }),
    );
    expect(view).toMatchObject({
      offset: 4,
      text: "",
      bytes: 0,
      truncated: false,
      nextOffset: null,
      binary: false,
    });
  });

  it("拒绝非普通文件、缺失文件与符号链接文件", async () => {
    const workspace = await makeWorkspace();
    const outside = await makeWorkspace("workspace-files-outside-");
    await writeFile(join(outside, "secret.txt"), "outside-secret");
    await mkdir(join(workspace, "dir"));
    const linked = await trySymlink(
      join(outside, "secret.txt"),
      join(workspace, "link.txt"),
      "file",
    );
    const adapter = await makeAdapter(workspace, realFileSystem);

    expectFailure(
      await adapter.read({ view: "range", path: "dir", length: 8 }),
      "not_regular_file",
    );
    expectFailure(
      await adapter.read({ view: "range", path: "missing.txt", length: 8 }),
      "not_found",
    );
    if (linked) {
      expectFailure(await adapter.read({ view: "range", path: "link.txt", length: 8 }), "symlink");
    }

    if (process.platform !== "win32") {
      const socketPath = join(workspace, "socket.sock");
      const server = createServer();
      const listening = await new Promise<boolean>((resolve) => {
        server.once("error", () => resolve(false));
        server.listen(socketPath, () => resolve(true));
      });
      try {
        if (listening) {
          expectFailure(
            await adapter.read({ view: "range", path: "socket.sock", length: 8 }),
            "not_regular_file",
          );
        }
      } finally {
        if (listening) await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }
  });

  it("工作区根是符号链接时按真实根锚定", async () => {
    const workspace = await makeWorkspace();
    await writeFile(join(workspace, "a.txt"), "hello");
    const linkedRoot = join(workspace, "root-link");
    const linked = await trySymlink(workspace, linkedRoot, "junction");
    if (!linked) return;
    const adapter = await createWorkspaceFilesReadAdapter({
      workspacePath: linkedRoot,
      fileSystem: realFileSystem,
    });

    const view = expectRange(await adapter.read({ view: "range", path: "a.txt", length: 8 }));
    expect(view.text).toBe("hello");
    expectFailure(
      await adapter.read({ view: "range", path: "../a.txt", length: 8 }),
      "invalid_path",
    );
  });
});

describe("race", () => {
  it("验证与 open 之间目标被替换时报错且不交付替换后的内容", async () => {
    const workspace = await makeWorkspace();
    const target = join(workspace, "inside.txt");
    await writeFile(target, "inside");
    const inode = await lstat(target);
    const adapter = await makeAdapter(workspace, {
      lstat: async (path) => {
        const stats = await lstat(path);
        if (path.endsWith("inside.txt")) {
          await rm(target, { force: true });
          await writeFile(target, "swapped-content");
        }
        return stats;
      },
      open: (path, flags) => open(path, flags),
      opendir: (path) => opendir(path) as Promise<Dir>,
    });

    const result = await adapter.read({ view: "range", path: "inside.txt", length: 32 });
    if (inode.ino === 0) return;
    expectFailure(result, "path_changed");
  });

  it("符号链接替换在竞态窗口内被拒绝", async () => {
    const workspace = await makeWorkspace();
    const outside = await makeWorkspace("workspace-files-outside-");
    const outsideFile = join(outside, "secret.txt");
    await writeFile(outsideFile, "outside-secret");
    const target = join(workspace, "inside.txt");
    await writeFile(target, "inside");
    const canLink = await trySymlink(outsideFile, join(workspace, "probe.txt"), "file");
    if (!canLink) return;
    await rm(join(workspace, "probe.txt"), { force: true });

    const adapter = await makeAdapter(workspace, {
      lstat: async (path) => {
        const stats = await lstat(path);
        if (path.endsWith("inside.txt")) {
          await rm(target, { force: true });
          await symlink(outsideFile, target, "file");
        }
        return stats;
      },
      open: (path, flags) => open(path, flags),
      opendir: (path) => opendir(path) as Promise<Dir>,
    });

    const result = await adapter.read({ view: "range", path: "inside.txt", length: 32 });
    if (!result.ok) {
      expect(["path_changed", "symlink"]).toContain(result.error.code);
      return;
    }
    expect(result.view.kind === "range" ? result.view.text : "").not.toContain("outside-secret");
  });

  it("并发替换目标文件时读取不返回工作区外内容", async () => {
    const workspace = await makeWorkspace();
    const outside = await makeWorkspace("workspace-files-outside-");
    const outsideFile = join(outside, "secret.txt");
    await writeFile(outsideFile, "outside-secret");
    const target = join(workspace, "inside.txt");
    await writeFile(target, "inside");
    const canLink = await trySymlink(outsideFile, join(workspace, "probe.txt"), "file");
    if (!canLink) return;
    await rm(join(workspace, "probe.txt"), { force: true });

    const adapter = await makeAdapter(workspace, realFileSystem);
    let stop = false;
    const toggler = (async () => {
      while (!stop) {
        try {
          await rm(target, { force: true });
          await symlink(outsideFile, target, "file");
          await rm(target, { force: true });
          await writeFile(target, "inside");
        } catch {
          // 竞态窗口内的删除/创建失败不影响断言目标：任何失败都必须表现为读取错误。
        }
      }
    })();
    const outcomes: string[] = [];
    try {
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const result = await adapter.read({ view: "range", path: "inside.txt", length: 32 });
        if (!result.ok) {
          outcomes.push(result.error.code);
          continue;
        }
        const text = result.view.kind === "range" ? result.view.text : "";
        expect(text).not.toContain("outside-secret");
        outcomes.push("ok");
      }
    } finally {
      stop = true;
      await toggler;
    }
    expect(outcomes).toHaveLength(40);
    for (const outcome of outcomes) {
      expect([
        "ok",
        "not_found",
        "symlink",
        "path_changed",
        "not_regular_file",
        "unreadable",
      ]).toContain(outcome);
    }
  });
});
