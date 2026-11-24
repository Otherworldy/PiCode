import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { after, beforeEach, describe, it } from "node:test";
import { execFileSync } from "node:child_process";
import { computePluginInstallDigest } from "./install-digest.js";
import {
  getPluginInstallView,
  invalidatePluginInstallView,
  normalizePluginAssetPath,
  resetPluginInstallViews,
  type PluginInstallView,
  type PluginInstallViewError,
} from "./install-view.js";
import { sanitizePluginId } from "./helpers.js";
import { resolvePluginInstallIdentity } from "./capability-grants.js";
import { listInstalledPluginRecords, INSTALLED_PLUGINS_FILE } from "./marketplace.js";
import { withPluginStorageLock } from "./plugin-storage-lock.js";

const roots: string[] = [];
const PLUGIN_ID = "sample@fixture-market";
const VIEWS_ROOT = ["plugin-runtime", "install-views"] as const;
const TREE = {
  ".picode-plugin/plugin.json": '{"name":"sample"}',
  "ask.mjs": "export const asked = true;\n",
  "ui/index.html": "<html></html>",
};

after(async () => {
  for (const root of roots) await rm(root, { force: true, recursive: true });
});

beforeEach(async () => {
  await resetPluginInstallViews();
});

async function tempDir(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

async function writeTick(root: string, files: Record<string, string>): Promise<void> {
  for (const [relPath, content] of Object.entries(files)) {
    const full = join(root, relPath);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, content, "utf8");
  }
}

/**
 * 写安装记录。`installGeneration` 是持久安装代次：每次真实写入安装记录都会换一个，
 * 视图的 `installIdentity` 就来自它。`localDigest` 模拟本机重导入：代次不变，
 * 只有来源标记里的摘要能区分同身份新内容。
 */
async function writeRecord(input: {
  generation: string;
  installPath: string;
  localDigest?: string;
  marketplace?: string;
  storageRoot: string;
}): Promise<void> {
  await mkdir(input.storageRoot, { recursive: true });
  const marketplace = input.marketplace ?? "fixture-market";
  await writeFile(
    join(input.storageRoot, INSTALLED_PLUGINS_FILE),
    JSON.stringify({
      version: 1,
      plugins: [
        {
          id: PLUGIN_ID,
          installGeneration: input.generation,
          installPath: input.installPath,
          installedAt: "2024-01-01T00:00:00.000Z",
          marketplace,
          name: "sample",
          scope: "user",
          ...(input.localDigest
            ? { source: { installDigest: input.localDigest, kind: "directory", source: "local" } }
            : {}),
          version: "1.0.0",
        },
      ],
    }),
    "utf8",
  );
}

async function fixture(input?: { files?: Record<string, string>; generation?: string }) {
  const storageRoot = await tempDir("picode-view-store-");
  const installPath = await tempDir("picode-view-install-");
  await writeTick(installPath, { ...TREE, ...input?.files });
  await writeRecord({
    generation: input?.generation ?? "generation-1",
    installPath,
    storageRoot,
  });
  return { installPath, storageRoot };
}

function viewsRoot(storageRoot: string): string {
  return join(storageRoot, ...VIEWS_ROOT, sanitizePluginId(PLUGIN_ID));
}

function codeOf(error: unknown): string | undefined {
  return (error as PluginInstallViewError | undefined)?.code;
}

/**
 * 让出事件循环后再观察 promise 是否已经结束，用来证明某个捕获确实在等锁，
 * 而不是用墙钟超时猜它「大概还没完成」。
 */
async function hasSettled(promise: Promise<unknown>): Promise<boolean> {
  let settled = false;
  void promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  for (let turn = 0; turn < 200; turn += 1) {
    await new Promise<void>((resolveTurn) => setImmediate(resolveTurn));
  }
  return settled;
}

/** 当前安装记录推导出的安装实例身份：视图只能与这条记录成对出现。 */
function committedIdentity(storageRoot: string): string {
  const record = listInstalledPluginRecords(storageRoot).find((item) => item.id === PLUGIN_ID);
  assert.ok(record, `installed record is missing: ${PLUGIN_ID}`);
  return resolvePluginInstallIdentity(record);
}

function text(content: Uint8Array): string {
  return new TextDecoder().decode(content);
}

async function listFiles(root: string): Promise<string[]> {
  try {
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile())
      .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"))
      .sort();
  } catch {
    return [];
  }
}

describe("plugin install execution view", () => {
  it("materializes a host-private verified copy of the whole package with a unique id", async () => {
    const { installPath, storageRoot } = await fixture();
    const lease = await getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot });

    // 摘要沿用既有算法：授权、审查和视图必须对同一份内容给出一致的摘要。
    assert.equal(lease.installDigest, computePluginInstallDigest(installPath));
    assert.equal(lease.viewId, `${lease.installIdentity}:${lease.installDigest}`);
    assert.equal(lease.copyId.length, 36);
    // 副本在 Host 存储根内、按插件 ID 隔离，且不是原安装路径。
    assert.ok(lease.rootPath.startsWith(`${viewsRoot(storageRoot)}${sep}`));
    assert.equal(relative(lease.rootPath, installPath).startsWith(".."), true);

    // 包内全部文件（含清单与页面资源）都能按原相对路径读取。
    for (const [relPath, content] of Object.entries(TREE)) {
      assert.equal(text(await lease.readAsset(relPath)), content);
    }
    assert.deepEqual(await listFiles(lease.rootPath), Object.keys(TREE).sort());

    // 入口解析返回副本内路径；相对依赖由 Node 相对该入口解析，仍落在同一代副本。
    const entryPath = await lease.resolveEntry("ask.mjs");
    assert.equal(entryPath, join(lease.rootPath, "ask.mjs"));
    assert.equal(existsSync(entryPath), true);

    // 副本是独立文件：与源安装树不共享 inode（Windows 无 inode 时跳过）。
    const sourceStat = await lstat(join(installPath, "ask.mjs"));
    const copyStat = await lstat(entryPath);
    assert.equal(copyStat.isFile(), true);
    if (sourceStat.ino !== 0) assert.notEqual(copyStat.ino, sourceStat.ino);

    // 原安装路径被就地改写不影响已取得副本：这正是执行资源与可变安装树分离的目的。
    await writeFile(join(installPath, "ask.mjs"), "export const asked = 'mutated';\n", "utf8");
    assert.equal(text(await lease.readAsset("ask.mjs")), TREE["ask.mjs"]);
    lease.assertCurrent();

    // 相对路径归一：`./` 与 `\` 视为同一资源，`..` 与绝对路径一律不认。
    assert.equal(normalizePluginAssetPath("./ui/index.html"), "ui/index.html");
    assert.equal(normalizePluginAssetPath("ui\\index.html"), "ui/index.html");
    assert.equal(normalizePluginAssetPath("../outside.txt"), undefined);
    assert.equal(normalizePluginAssetPath("/etc/passwd"), undefined);
    assert.equal(normalizePluginAssetPath("C:/windows/system32/drivers/etc/hosts"), undefined);
    // 视图不是任意文件读取入口：未知路径不读盘，入口必须是快照内的 `.mjs`。
    await assert.rejects(lease.readAsset("../outside.txt"), (error) => {
      assert.equal(codeOf(error), "plugin_install_unknown_asset");
      return true;
    });
    await assert.rejects(lease.resolveEntry("ui/index.html"), (error) => {
      assert.equal(codeOf(error), "plugin_install_unsafe_entry");
      return true;
    });
    await assert.rejects(lease.resolveEntry("extra.mjs"), (error) => {
      assert.equal(codeOf(error), "plugin_install_unknown_asset");
      return true;
    });
    await lease.release();
  });

  it("keeps the resolved entry and its relative dependencies stable across a same-version reinstall", async () => {
    const entrySource =
      'import { value } from "./lib/rel.mjs";\nexport const read = () => value;\n';
    const { installPath, storageRoot } = await fixture({
      files: {
        "entry.mjs": entrySource,
        "lib/rel.mjs": 'export const value = "generation-one";\n',
      },
    });
    const lease = await getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot });
    const entryPath = await lease.resolveEntry("entry.mjs");
    assert.ok(entryPath.startsWith(`${lease.rootPath}${sep}`));

    // 另一进程提交同版本重装：内容先落盘，安装记录随后换代（真实激活顺序）。
    await writeTick(installPath, {
      "entry.mjs": entrySource,
      "lib/rel.mjs": 'export const value = "generation-two";\n',
    });
    await writeRecord({ generation: "generation-2", installPath, storageRoot });

    // 已取得的入口在重装之后才真正被 import：入口与其相对依赖仍读旧副本。
    const imported = await import(`${pathToFileURL(entryPath).href}?case=${randomUUID()}`);
    assert.equal(imported.read(), "generation-one");

    // 旧绑定的新动作与资源交付被拒绝，但旧副本要等在途加载释放后才清理。
    assert.throws(
      () => lease.assertCurrent(),
      (error) => {
        assert.equal(codeOf(error), "plugin_install_stale");
        return true;
      },
    );
    await assert.rejects(lease.readAsset("entry.mjs"), (error) => {
      assert.equal(codeOf(error), "plugin_install_stale");
      return true;
    });
    assert.equal(existsSync(entryPath), true);
    await lease.release();
    assert.equal(existsSync(entryPath), false);

    // 新一代视图按当前安装内容重建，不会复用旧副本。
    const next = await getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot });
    assert.notEqual(next.installIdentity, lease.installIdentity);
    assert.notEqual(next.installDigest, lease.installDigest);
    assert.notEqual(next.copyId, lease.copyId);
    assert.equal(
      text(await next.readAsset("lib/rel.mjs")),
      'export const value = "generation-two";\n',
    );
    await next.release();
  });

  it("shares one copy between concurrent leases and retires it only after the last release", async () => {
    const { storageRoot } = await fixture();
    const [first, second] = await Promise.all([
      getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot }),
      getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot }),
    ]);
    assert.notEqual(first, second);
    assert.equal(first.copyId, second.copyId);
    assert.equal(first.rootPath, second.rootPath);

    await first.release();
    assert.equal(existsSync(second.rootPath), true);
    await second.release();
    // 当前代次副本保留给下一次取得复用，不因租约归零就删除。
    assert.equal(existsSync(second.rootPath), true);

    const third = await getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot });
    assert.equal(third.copyId, first.copyId);

    // 失效后拒绝新租约：旧副本在最后一个租约释放前保留，之后立即清理。
    await invalidatePluginInstallView(storageRoot, PLUGIN_ID);
    assert.equal(existsSync(third.rootPath), true);
    assert.throws(
      () => third.assertCurrent(),
      (error) => {
        assert.equal(codeOf(error), "plugin_install_stale");
        return true;
      },
    );
    await third.release();
    assert.equal(existsSync(third.rootPath), false);

    const rebuilt = await getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot });
    assert.notEqual(rebuilt.copyId, third.copyId);
    assert.equal(rebuilt.installDigest, third.installDigest);
    await rebuilt.release();
  });

  it("revalidates the persisted identity around the copy and rejects a same-identity local reinstall", async () => {
    const storageRoot = await tempDir("picode-view-store-");
    const installPath = await tempDir("picode-view-install-");
    await writeTick(installPath, TREE);
    await writeRecord({
      generation: "generation-1",
      installPath,
      localDigest: computePluginInstallDigest(installPath),
      marketplace: "picode-local",
      storageRoot,
    });
    const lease = await getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot });

    // 同代次、同路径、就地替换内容，只更新来源摘要：安装身份没变。
    await writeTick(installPath, { "ask.mjs": "export const asked = 'v2';\n" });
    const nextDigest = computePluginInstallDigest(installPath);
    await writeRecord({
      generation: "generation-1",
      installPath,
      localDigest: nextDigest,
      marketplace: "picode-local",
      storageRoot,
    });

    assert.throws(
      () => lease.assertCurrent(),
      (error) => {
        assert.equal(codeOf(error), "plugin_install_stale");
        return true;
      },
    );
    assert.equal(existsSync(lease.rootPath), true);
    await lease.release();
    assert.equal(existsSync(lease.rootPath), false);

    const next = await getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot });
    assert.equal(next.installIdentity, lease.installIdentity);
    assert.equal(next.installDigest, nextDigest);
    assert.notEqual(next.copyId, lease.copyId);
    assert.equal(text(await next.readAsset("ask.mjs")), "export const asked = 'v2';\n");
    await next.release();
  });

  it("keeps two hosts on the same install path separate", async () => {
    const installPath = await tempDir("picode-view-shared-");
    await writeTick(installPath, TREE);
    const firstStorage = await tempDir("picode-view-host-a-");
    const secondStorage = await tempDir("picode-view-host-b-");
    await writeRecord({ generation: "generation-a", installPath, storageRoot: firstStorage });
    await writeRecord({ generation: "generation-b", installPath, storageRoot: secondStorage });

    const first = await getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot: firstStorage });
    const second = await getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot: secondStorage });
    assert.ok(first.rootPath.startsWith(`${viewsRoot(firstStorage)}${sep}`));
    assert.ok(second.rootPath.startsWith(`${viewsRoot(secondStorage)}${sep}`));
    assert.notEqual(first.rootPath, second.rootPath);
    assert.notEqual(first.installIdentity, second.installIdentity);
    assert.notEqual(first.viewId, second.viewId);

    // 一个 Host 失效不波及另一个 Host 的视图与副本。
    await invalidatePluginInstallView(firstStorage, PLUGIN_ID);
    assert.throws(
      () => first.assertCurrent(),
      (error) => {
        assert.equal(codeOf(error), "plugin_install_stale");
        return true;
      },
    );
    second.assertCurrent();
    assert.equal(text(await second.readAsset("ask.mjs")), TREE["ask.mjs"]);
    await first.release();
    await second.release();
  });

  it("rejects a per-request limit before reading and keeps the install view healthy", async () => {
    const { storageRoot } = await fixture();
    const view = await getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot });
    try {
      await assert.rejects(view.readAsset("ui/index.html", { maxBytes: 4 }), {
        code: "plugin_install_limit_exceeded",
      });
      assert.equal(Buffer.from(await view.readAsset("ui/index.html", { maxBytes: 13 })).toString(), TREE["ui/index.html"]);
    } finally {
      await view.release();
    }
  });

  it("preserves a shared copy when one in-flight bounded read is cancelled", async () => {
    const { storageRoot } = await fixture();
    const input = { pluginId: PLUGIN_ID, storageRoot };
    const view = await getPluginInstallView(input);
    const sibling = await getPluginInstallView(input);
    const controller = new AbortController();
    try {
      const pending = view.readAsset("ui/index.html", { maxBytes: 13, signal: controller.signal });
      controller.abort();
      await assert.rejects(pending, { name: "AbortError" });
      assert.equal(text(await sibling.readAsset("ui/index.html")), TREE["ui/index.html"]);
    } finally {
      await view.release();
      await sibling.release();
    }
  });

  it("enforces tighter limits on hot copies without retiring healthy leases", async () => {
    const { storageRoot } = await fixture();
    const input = { pluginId: PLUGIN_ID, storageRoot };
    const cached = await getPluginInstallView(input);
    try {
      for (const limits of [{ maxEntries: 3 }, { maxTotalBytes: 4 }, { maxEntryBytes: 1 }]) {
        await assert.rejects(getPluginInstallView({ ...input, limits }), {
          code: "plugin_install_limit_exceeded",
        });
      }
      const next = await getPluginInstallView({ ...input, limits: { maxEntries: 10 } });
      try {
        assert.equal(next.copyId, cached.copyId);
        cached.assertCurrent();
      } finally {
        await next.release();
      }
    } finally {
      await cached.release();
    }
  });

  it("enforces bounds before copying and removes failed or canceled views", async () => {
    const { storageRoot } = await fixture();
    const expectCode = (code: string) => (error: unknown) => {
      assert.equal(codeOf(error), code);
      return true;
    };
    await assert.rejects(
      getPluginInstallView({ limits: { maxEntries: 2 }, pluginId: PLUGIN_ID, storageRoot }),
      expectCode("plugin_install_limit_exceeded"),
    );
    await assert.rejects(
      getPluginInstallView({ limits: { maxTotalBytes: 4 }, pluginId: PLUGIN_ID, storageRoot }),
      expectCode("plugin_install_limit_exceeded"),
    );
    await assert.rejects(
      getPluginInstallView({ limits: { maxEntryBytes: 1 }, pluginId: PLUGIN_ID, storageRoot }),
      expectCode("plugin_install_limit_exceeded"),
    );
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      getPluginInstallView({ pluginId: PLUGIN_ID, signal: controller.signal, storageRoot }),
      (error) => (error as { name?: string }).name === "AbortError",
    );
    assert.deepEqual(await listFiles(viewsRoot(storageRoot)), []);

    // 失败不留缓存：解除限制后同一个 Host 仍能建立视图。
    const lease = await getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot });
    assert.equal(text(await lease.readAsset("ask.mjs")), TREE["ask.mjs"]);
    await lease.release();
  });

  it("rejects an installed root that is itself a directory link", async () => {
    const { installPath, storageRoot } = await fixture();
    const dir = await tempDir("picode-view-root-link-");
    const linkedRoot = join(dir, "linked-root");
    await symlink(installPath, linkedRoot, process.platform === "win32" ? "junction" : "dir");
    await writeRecord({ generation: "generation-link", installPath: linkedRoot, storageRoot });
    await assert.rejects(
      getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot }),
      (error) => codeOf(error) === "plugin_install_unsafe_entry",
    );
  });

  it("rejects symbolic links and special files instead of copying them", async () => {
    const { installPath, storageRoot } = await fixture();
    const outside = await tempDir("picode-view-outside-");
    await writeFile(join(outside, "secret.txt"), "secret", "utf8");
    let linked = false;
    try {
      await symlink(join(outside, "secret.txt"), join(installPath, "linked.txt"));
      linked = true;
    } catch {
      // Windows 无权限建链接时跳过：契约本身已由采集分支拒绝。
    }
    if (linked) {
      await assert.rejects(getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot }), (error) => {
        assert.equal(codeOf(error), "plugin_install_unsafe_entry");
        return true;
      });
      await rm(join(installPath, "linked.txt"), { force: true });
    }
    if (process.platform === "win32") return;
    // Windows 无法在用户态创建 FIFO；链接分支在上面已覆盖。
    execFileSync("mkfifo", [join(installPath, "pipe")]);
    await assert.rejects(getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot }), (error) => {
      assert.equal(codeOf(error), "plugin_install_unsafe_entry");
      return true;
    });
  });

  it("stops delivering from a copy that was rewritten after acquisition", async () => {
    const { storageRoot } = await fixture();
    const lease = await getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot });
    await writeFile(join(lease.rootPath, "ask.mjs"), "export const asked = 'tampered';\n", "utf8");

    await assert.rejects(lease.readAsset("ask.mjs"), (error) => {
      assert.equal(codeOf(error), "plugin_install_unavailable");
      return true;
    });
    assert.throws(
      () => lease.assertCurrent(),
      (error) => {
        assert.equal(codeOf(error), "plugin_install_stale");
        return true;
      },
    );

    // 被改写的副本已退休：下一次取得按安装树重建新副本。
    const fresh = await getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot });
    assert.notEqual(fresh.copyId, lease.copyId);
    assert.equal(text(await fresh.readAsset("ask.mjs")), TREE["ask.mjs"]);
    await lease.release();
    await fresh.release();
  });

  it("drops the view after uninstall", async () => {
    const { storageRoot } = await fixture();
    const lease = await getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot });
    assert.equal(resolve(lease.rootPath).startsWith(resolve(storageRoot)), true);

    await rm(join(storageRoot, INSTALLED_PLUGINS_FILE), { force: true });
    assert.throws(
      () => lease.assertCurrent(),
      (error) => {
        assert.equal(codeOf(error), "plugin_install_stale");
        return true;
      },
    );
    await assert.rejects(getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot }), (error) => {
      assert.equal(codeOf(error), "plugin_install_unavailable");
      return true;
    });
    await lease.release();
  });

  it("waits for the install transaction that replaces the install tree before capturing a fresh copy", async () => {
    const v1 = 'export const marker = "v1";\n';
    const v2 = 'export const marker = "v2";\n';
    const { installPath, storageRoot } = await fixture({ files: { "ask.mjs": v1 } });

    // 市场安装的真实顺序：先激活同路径缓存（旧内容被新内容替换），再写安装记录。
    // 两步都在同一把已安装插件事务锁里；市场记录没有来源摘要标记，只有安装代次能区分
    // 「同一路径上的另一份内容」，所以捕获必须与这条事务串行，不能读一半。
    let queued!: Promise<PluginInstallView>;
    let capturedBeforeCommit = false;
    await withPluginStorageLock(storageRoot, async () => {
      await writeTick(installPath, { "ask.mjs": v2 });
      queued = getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot });
      capturedBeforeCommit = await hasSettled(queued);
      await writeRecord({ generation: "generation-2", installPath, storageRoot });
    });

    // 提交前不得建立副本：否则新内容会被标成旧记录的安装身份。
    assert.equal(capturedBeforeCommit, false);
    const lease = await queued;
    assert.equal(lease.installIdentity, committedIdentity(storageRoot));
    assert.equal(lease.installDigest, computePluginInstallDigest(installPath));
    assert.equal(text(await lease.readAsset("ask.mjs")), v2);
    await lease.release();
  });

  it("pairs a view's bytes with the identity of the same generation in both acquisition orders", async () => {
    const v1 = 'export const marker = "v1";\n';
    const v2 = 'export const marker = "v2";\n';
    const { installPath, storageRoot } = await fixture({ files: { "ask.mjs": v1 } });

    // 顺序一：捕获先完成 —— 旧代次只交付旧字节，同路径替换提交后立即失效。
    const before = await getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot });
    assert.equal(text(await before.readAsset("ask.mjs")), v1);
    await withPluginStorageLock(storageRoot, async () => {
      await writeTick(installPath, { "ask.mjs": v2 });
      await writeRecord({ generation: "generation-2", installPath, storageRoot });
    });
    assert.throws(
      () => before.assertCurrent(),
      (error) => {
        assert.equal(codeOf(error), "plugin_install_stale");
        return true;
      },
    );
    await before.release();

    // 顺序二：写入先完成 —— 新捕获只看到新代次与新字节。
    const after = await getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot });
    assert.equal(after.installIdentity, committedIdentity(storageRoot));
    assert.equal(after.installDigest, computePluginInstallDigest(installPath));
    assert.equal(text(await after.readAsset("ask.mjs")), v2);
    await after.release();
  });

  it("retires the warm copy instead of reusing it across a serialized replacement", async () => {
    const v1 = 'export const marker = "v1";\n';
    const v2 = 'export const marker = "v2";\n';
    const { installPath, storageRoot } = await fixture({ files: { "ask.mjs": v1 } });
    const warm = await getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot });
    await warm.release();

    let queued!: Promise<PluginInstallView>;
    await withPluginStorageLock(storageRoot, async () => {
      await writeTick(installPath, { "ask.mjs": v2 });
      queued = getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot });
      assert.equal(await hasSettled(queued), false);
      await writeRecord({ generation: "generation-2", installPath, storageRoot });
    });

    // 锁内不变的内容没有被观察：新捕获按换代后的记录重建副本，不复用热副本。
    const next = await queued;
    assert.notEqual(next.copyId, warm.copyId);
    assert.equal(next.installIdentity, committedIdentity(storageRoot));
    assert.equal(text(await next.readAsset("ask.mjs")), v2);
    assert.equal(existsSync(warm.rootPath), false);
    await next.release();
  });

  it("keeps capture and invalidation free of lock-order deadlock", async () => {
    const { installPath, storageRoot } = await fixture();
    const held = await getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot });

    // 失效只改视图缓存与副本，不读安装记录，所以不得再抢事务锁；
    // 否则「持有事务锁 → 失效」与「失效后重新捕获 → 等事务锁」会互相等待。
    await withPluginStorageLock(storageRoot, async () => {
      await invalidatePluginInstallView(storageRoot, PLUGIN_ID);
      assert.throws(
        () => held.assertCurrent(),
        (error) => {
          assert.equal(codeOf(error), "plugin_install_stale");
          return true;
        },
      );
    });
    await held.release();

    // 同一事务期间排队的多次捕获在事务结束后全部完成，共享同一份副本，不重复建立。
    let queued: Array<Promise<PluginInstallView>> = [];
    await withPluginStorageLock(storageRoot, async () => {
      queued = [
        getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot }),
        getPluginInstallView({ pluginId: PLUGIN_ID, storageRoot }),
      ];
      assert.equal(await hasSettled(Promise.all(queued)), false);
      await writeTick(installPath, { "ui/index.html": "<html lang=\"zh\"></html>" });
      await writeRecord({ generation: "generation-2", installPath, storageRoot });
    });
    const [first, second] = await Promise.all(queued);
    assert.equal(first.copyId, second.copyId);
    assert.equal(text(await first.readAsset("ui/index.html")), '<html lang="zh"></html>');
    await first.release();
    await second.release();
  });
});
