import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import {
  ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
  type PluginUiCapabilityGrantRequest,
} from "@picode/contracts";
import {
  grantPluginCapabilities,
  readPluginCapabilityGrants,
  resolvePluginInstallIdentity,
  resolvePluginUiCapabilityStates,
  revokePluginCapabilities,
  writePluginCapabilityGrants,
} from "./capability-grants.js";
import { computePluginInstallDigest } from "./install-digest.js";
import {
  INSTALLED_PLUGINS_FILE,
  listInstalledPluginRecords,
  upsertInstalledPluginRecord,
  type InstalledPluginRecord,
} from "./marketplace.js";

const roots: string[] = [];
after(async () => {
  for (const root of roots) await rm(root, { force: true, recursive: true });
});

async function tempDir(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

async function makeInstallTree(root: string, files: Record<string, string>): Promise<void> {
  for (const [relPath, content] of Object.entries(files)) {
    const full = join(root, relPath);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, content);
  }
}

const PLUGIN_ID = "sample@remote";

function zipRecord(overrides: Partial<InstalledPluginRecord> = {}): InstalledPluginRecord {
  return {
    id: PLUGIN_ID,
    installedAt: "2026-01-01T00:00:00.000Z",
    installPath: "/tmp/sample",
    marketplace: "remote",
    name: "sample",
    scope: "user",
    source: {
      sha256: "a".repeat(64),
      source: "url",
      type: "zip",
      url: "https://example.test/sample.zip",
    },
    updatedAt: "2026-01-01T00:00:00.000Z",
    version: "1.0.0",
    ...overrides,
  };
}

const READ = { id: "session.read", scope: "session", version: 1 } as const;
const INPUT = { id: "session.input", scope: "session", version: 1 } as const;

/** 成形状授权必须同时带上审阅时的摘要与安装实例身份；测试统一从同一条记录推导。 */
function uiGrantInput(
  record: InstalledPluginRecord,
  installRoot: string,
  capabilities: readonly PluginUiCapabilityGrantRequest[],
  workspaceKey: string,
) {
  return {
    capabilities,
    expectedInstallDigest: computePluginInstallDigest(installRoot),
    expectedInstallIdentity: resolvePluginInstallIdentity(record),
    workspaceKey,
  };
}

const declaration = (input: {
  id: string;
  required?: boolean;
  scope: "app" | "session" | "resource" | "workspace";
  version?: number;
  available?: boolean;
}) => ({
  access: "read" as const,
  available: input.available ?? false,
  contributionIds: ["panel"],
  id: input.id,
  required: input.required ?? false,
  scope: input.scope,
  version: input.version ?? 1,
});

describe("plugin install identity", () => {
  it("identifies the install instance and changes when the instance is replaced", () => {
    const record = zipRecord();
    const identity = resolvePluginInstallIdentity(record);
    assert.match(identity, /^[a-f0-9]{64}$/u);
    assert.equal(resolvePluginInstallIdentity({ ...record }), identity);
    // 同内容重装会换掉安装实例：身份必须变，否则旧确认会被当成新安装。
    assert.notEqual(
      resolvePluginInstallIdentity({ ...record, updatedAt: "2026-01-02T00:00:00.000Z" }),
      identity,
    );
    assert.notEqual(resolvePluginInstallIdentity({ ...record, version: "2.0.0" }), identity);
    assert.notEqual(
      resolvePluginInstallIdentity({ ...record, installPath: "/tmp/other" }),
      identity,
    );
  });

  it("changes the install instance on every written record even at the same millisecond", async () => {
    const storageRoot = await tempDir("picode-install-generation-");
    const installRoot = await tempDir("picode-install-generation-install-");
    await makeInstallTree(installRoot, { "plugin.json": '{"name":"sample"}' });
    // 同一份记录（时间戳逐字相同）连续写两次：只能靠持久安装代次区分两次安装。
    const record = zipRecord({ installPath: installRoot });
    await upsertInstalledPluginRecord({ record, storageRoot });
    const first = listInstalledPluginRecords(storageRoot)[0];
    await upsertInstalledPluginRecord({ record, storageRoot });
    const second = listInstalledPluginRecords(storageRoot)[0];
    assert.ok(first?.installGeneration);
    assert.ok(second?.installGeneration);
    assert.notEqual(first.installGeneration, second.installGeneration);
    assert.notEqual(resolvePluginInstallIdentity(first), resolvePluginInstallIdentity(second));
    // 返回给调用方的记录就是落盘的那一代：授权不会绑到一个磁盘上不存在的实例。
    const persisted = await upsertInstalledPluginRecord({ record, storageRoot });
    assert.equal(
      persisted.installGeneration,
      listInstalledPluginRecords(storageRoot)[0]?.installGeneration,
    );
  });

  it("rejects a shaped grant bound to the generation returned by install after a same-content reinstall", async () => {
    const storageRoot = await tempDir("picode-install-generation-race-");
    const installRoot = await tempDir("picode-install-generation-race-install-");
    await makeInstallTree(installRoot, { "plugin.json": '{"name":"sample"}' });
    const base = zipRecord({ installPath: installRoot });
    // 安装回执返回的那一代。
    const returned = await upsertInstalledPluginRecord({ record: base, storageRoot });
    const returnedIdentity = resolvePluginInstallIdentity(returned);
    // 回执之后、授权之前，同一内容又被写了一次：落盘的是另一代。
    await upsertInstalledPluginRecord({ record: base, storageRoot });
    const authoritative = listInstalledPluginRecords(storageRoot)[0];
    assert.ok(authoritative);
    assert.notEqual(resolvePluginInstallIdentity(authoritative), returnedIdentity);

    // 摘要相同，只有安装代次不同：旧回执不能被当成有效确认。
    await assert.rejects(
      grantPluginCapabilities({
        storageRoot,
        target: {
          officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
          record: authoritative,
          rootPath: installRoot,
        },
        ui: {
          capabilities: [READ],
          expectedInstallDigest: computePluginInstallDigest(installRoot),
          expectedInstallIdentity: returnedIdentity,
          workspaceKey: "/workspace-a",
        },
      }),
      /Installed plugin instance changed/u,
    );
    assert.deepEqual(readPluginCapabilityGrants(storageRoot).plugins, {});

    // 只有当前代次的身份才能授权。
    const granted = await grantPluginCapabilities({
      storageRoot,
      target: {
        officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
        record: authoritative,
        rootPath: installRoot,
      },
      ui: {
        capabilities: [READ],
        expectedInstallDigest: computePluginInstallDigest(installRoot),
        expectedInstallIdentity: resolvePluginInstallIdentity(authoritative),
        workspaceKey: "/workspace-a",
      },
    });
    assert.equal(granted.record.ui?.installIdentity, resolvePluginInstallIdentity(authoritative));
  });

  it("keeps a legacy install row stable and does not write it on reads", async () => {
    const storageRoot = await tempDir("picode-install-legacy-");
    const legacyFile = join(storageRoot, INSTALLED_PLUGINS_FILE);
    await mkdir(storageRoot, { recursive: true });
    await writeFile(
      legacyFile,
      JSON.stringify({
        plugins: [zipRecord()],
        version: 1,
      }),
    );
    const before = await readFile(legacyFile, "utf8");
    const [first] = listInstalledPluginRecords(storageRoot);
    const [second] = listInstalledPluginRecords(storageRoot);
    assert.ok(first && second);
    // 旧记录没有代次：读取不写盘，也不凭时间等字段生成新身份。
    assert.equal(first.installGeneration, undefined);
    assert.equal(resolvePluginInstallIdentity(first), resolvePluginInstallIdentity(second));
    assert.equal(await readFile(legacyFile, "utf8"), before);
    // 未被重写的记录就是同一个安装实例，身份不因读取次数变化。
    assert.equal(resolvePluginInstallIdentity(first), resolvePluginInstallIdentity(zipRecord()));
  });
});

describe("plugin ui capability grants", () => {
  it("stores shaped grants bound to install identity, digest, version, scope and workspace", async () => {
    const storageRoot = await tempDir("picode-ui-grants-");
    const installRoot = await tempDir("picode-ui-grants-install-");
    await makeInstallTree(installRoot, { "plugin.json": '{"name":"sample"}' });
    const record = zipRecord({ installPath: installRoot });
    const identity = resolvePluginInstallIdentity(record);

    const result = await grantPluginCapabilities({
      storageRoot,
      target: {
        officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
        record,
        rootPath: installRoot,
      },
      ui: uiGrantInput(record, installRoot, [READ], "/workspace-a"),
    });

    const grant = result.record.ui;
    assert.ok(grant);
    assert.equal(grant.installIdentity, identity);
    assert.equal(grant.installDigest, computePluginInstallDigest(installRoot));
    assert.equal(grant.sourceKind, "zip");
    assert.deepEqual(
      grant.capabilities.map(({ id, scope, version, workspaceKey }) => ({
        id,
        scope,
        version,
        workspaceKey,
      })),
      [{ id: "session.read", scope: "session", version: 1, workspaceKey: "" }],
    );
    assert.equal(result.record.epoch, 0);
    // 只写 shaped 不推进 kind 级 epoch；成形状授权用自己的代次。
    assert.equal(grant.epoch, 1);
    // 原生 UI 能力不写进旧的 kind 授权集合。
    assert.deepEqual(result.record.capabilities, []);
    assert.equal(
      readPluginCapabilityGrants(storageRoot).plugins[PLUGIN_ID]?.ui?.installIdentity,
      identity,
    );
  });

  it("keeps legacy kind grants and shaped ui grants independent", async () => {
    const storageRoot = await tempDir("picode-ui-grants-independent-");
    const installRoot = await tempDir("picode-ui-grants-independent-install-");
    await makeInstallTree(installRoot, { "plugin.json": '{"name":"sample"}' });
    const record = zipRecord({ installPath: installRoot });
    const target = {
      officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
      record,
      rootPath: installRoot,
    };

    const legacyOnly = await grantPluginCapabilities({
      capabilities: ["ask"],
      storageRoot,
      target,
    });
    assert.equal(legacyOnly.record.ui, undefined);

    const both = await grantPluginCapabilities({
      storageRoot,
      target,
      ui: uiGrantInput(record, installRoot, [READ], "/workspace-a"),
    });
    assert.deepEqual(both.record.capabilities, ["ask"]);
    assert.deepEqual(
      both.record.ui?.capabilities.map((item) => item.id),
      ["session.read"],
    );
    // 只写 shaped 不推进 kind 级 epoch：已装配的 `ask` 会话绑定继续有效。
    assert.equal(both.record.epoch, 1);
    assert.equal(both.record.ui?.epoch, 1);
  });

  it("drops shaped grants when the installed content changes", async () => {
    const storageRoot = await tempDir("picode-ui-grants-digest-");
    const installRoot = await tempDir("picode-ui-grants-digest-install-");
    await makeInstallTree(installRoot, { "plugin.json": '{"name":"sample"}' });
    const record = zipRecord({ installPath: installRoot });
    const target = {
      officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
      record,
      rootPath: installRoot,
    };
    await grantPluginCapabilities({
      storageRoot,
      target,
      ui: uiGrantInput(record, installRoot, [READ], "/workspace-a"),
    });

    await writeFile(join(installRoot, "plugin.json"), '{"name":"sample","version":"2.0.0"}');
    const regranted = await grantPluginCapabilities({
      storageRoot,
      target: {
        ...target,
        record: zipRecord({ installPath: installRoot, version: "2.0.0" }),
      },
      ui: uiGrantInput(
        zipRecord({ installPath: installRoot, version: "2.0.0" }),
        installRoot,
        [INPUT],
        "/workspace-a",
      ),
    });
    // 旧内容授权不继承：只留下本次显式申请的 ID。
    assert.deepEqual(
      regranted.record.ui?.capabilities.map((item) => item.id),
      ["session.input"],
    );
    assert.equal(regranted.record.epoch, 0);
    assert.equal(regranted.record.ui?.epoch, 2);
  });

  it("drops shaped grants when the install instance is replaced with identical content", async () => {
    const storageRoot = await tempDir("picode-ui-grants-instance-");
    const installRoot = await tempDir("picode-ui-grants-instance-install-");
    await makeInstallTree(installRoot, { "plugin.json": '{"name":"sample"}' });
    const record = zipRecord({ installPath: installRoot });
    const target = {
      officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
      record,
      rootPath: installRoot,
    };
    await grantPluginCapabilities({
      storageRoot,
      target,
      ui: uiGrantInput(record, installRoot, [READ], "/workspace-a"),
    });

    const reinstalled = zipRecord({
      installPath: installRoot,
      installedAt: "2026-02-01T00:00:00.000Z",
      updatedAt: "2026-02-01T00:00:00.000Z",
    });
    assert.equal(
      computePluginInstallDigest(installRoot),
      readPluginCapabilityGrants(storageRoot).plugins[PLUGIN_ID]?.ui?.installDigest,
    );
    const regranted = await grantPluginCapabilities({
      storageRoot,
      target: { ...target, record: reinstalled },
      ui: uiGrantInput(reinstalled, installRoot, [INPUT], "/workspace-a"),
    });
    assert.equal(regranted.record.ui?.installIdentity, resolvePluginInstallIdentity(reinstalled));
    assert.deepEqual(
      regranted.record.ui?.capabilities.map((item) => item.id),
      ["session.input"],
    );
  });

  it("persists shaped grants host-wide across workspaces and revokes globally", async () => {
    const storageRoot = await tempDir("picode-ui-grants-workspace-");
    const installRoot = await tempDir("picode-ui-grants-workspace-install-");
    await makeInstallTree(installRoot, { "plugin.json": '{"name":"sample"}' });
    const record = zipRecord({ installPath: installRoot });
    const target = {
      officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
      record,
      rootPath: installRoot,
    };
    await grantPluginCapabilities({
      storageRoot,
      target,
      ui: uiGrantInput(record, installRoot, [READ], "/workspace-a"),
    });
    const second = await grantPluginCapabilities({
      storageRoot,
      target,
      ui: uiGrantInput(record, installRoot, [READ, INPUT], "/workspace-b"),
    });
    // 所有在插件设置页授出的 UI 能力均按 Host 全局保存（""），同一能力不留多条工作区重复项。
    assert.deepEqual(
      second.record.ui?.capabilities.map((item) => [item.id, item.workspaceKey]),
      [
        ["session.read", ""],
        ["session.input", ""],
      ],
    );
    assert.equal(second.record.epoch, 0);
    assert.equal(second.record.ui?.epoch, 2);

    const declared = [
      declaration({ id: READ.id, scope: "session" }),
      declaration({ id: INPUT.id, scope: "session" }),
    ];
    const stateIn = (workspaceKey: string) =>
      resolvePluginUiCapabilityStates({
        declarations: declared,
        eligible: true,
        grant: second.record.ui,
        installDigest: second.record.installDigest,
        installIdentity: second.record.ui?.installIdentity ?? "",
        workspaceKey,
      }).map(({ declaration: item, state }) => [item.id, state]);
    assert.deepEqual(stateIn("/workspace-a"), [
      ["session.read", "granted"],
      ["session.input", "granted"],
    ]);
    assert.deepEqual(stateIn("/workspace-b"), [
      ["session.read", "granted"],
      ["session.input", "granted"],
    ]);
    assert.deepEqual(stateIn("/workspace-c"), [
      ["session.read", "granted"],
      ["session.input", "granted"],
    ]);

    // 撤销在所有工作区同步生效，防止另一工作区保留旧授权。
    const revoked = await revokePluginCapabilities({
      pluginId: PLUGIN_ID,
      storageRoot,
      uiCapabilityIds: [READ.id, INPUT.id],
      workspaceKey: "/workspace-b",
    });
    const afterRevoke = (workspaceKey: string) =>
      resolvePluginUiCapabilityStates({
        declarations: declared,
        eligible: true,
        ...(revoked.record?.ui ? { grant: revoked.record.ui } : {}),
        installDigest: revoked.record?.installDigest ?? "",
        installIdentity: revoked.record?.ui?.installIdentity ?? "",
        workspaceKey,
      }).map(({ declaration: item, state }) => [item.id, state]);
    assert.deepEqual(afterRevoke("/workspace-a"), [
      ["session.read", "revoked"],
      ["session.input", "revoked"],
    ]);
    assert.deepEqual(afterRevoke("/workspace-b"), [
      ["session.read", "revoked"],
      ["session.input", "revoked"],
    ]);
  });

  it("treats legacy per-workspace grant records as globally granted and converges on next write", async () => {
    const storageRoot = await tempDir("picode-ui-grants-legacy-global-");
    const installRoot = await tempDir("picode-ui-grants-legacy-global-install-");
    await makeInstallTree(installRoot, { "plugin.json": '{"name":"sample"}' });
    const record = zipRecord({ installPath: installRoot });
    const digest = computePluginInstallDigest(installRoot);
    const identity = resolvePluginInstallIdentity(record);
    await writePluginCapabilityGrants(storageRoot, {
      version: 1,
      plugins: {
        [PLUGIN_ID]: {
          capabilities: [],
          epoch: 0,
          grantedAt: "2026-01-01T00:00:00.000Z",
          installDigest: digest,
          marketplace: "remote",
          name: "sample",
          pluginId: PLUGIN_ID,
          scope: "user",
          sourceKind: "zip",
          ui: {
            capabilities: [
              {
                grantedAt: "2026-01-01T00:00:00.000Z",
                id: READ.id,
                scope: READ.scope,
                version: READ.version,
                workspaceKey: "/workspace-a",
              },
              {
                grantedAt: "2026-01-01T00:00:00.000Z",
                id: READ.id,
                scope: READ.scope,
                version: READ.version,
                workspaceKey: "/workspace-b",
              },
            ],
            epoch: 2,
            grantedAt: "2026-01-01T00:00:00.000Z",
            installDigest: digest,
            installIdentity: identity,
            revoked: [],
            sourceKind: "zip",
            version: 1,
          },
        },
      },
    });
    const loaded = readPluginCapabilityGrants(storageRoot).plugins[PLUGIN_ID]?.ui;
    assert.ok(loaded);
    const declared = [declaration({ id: READ.id, scope: "session" })];
    // 在尚未有任何授权记录的工作区 C，同样继承历史同实例已批准的能力。
    assert.equal(
      resolvePluginUiCapabilityStates({
        declarations: declared,
        eligible: true,
        grant: loaded,
        installDigest: digest,
        installIdentity: identity,
        workspaceKey: "/workspace-c",
      })[0]?.state,
      "granted",
    );
    // 重新授予或撤销后，旧的多工作区残留条目收敛成单条 Host 全局记录。
    const regranted = await grantPluginCapabilities({
      storageRoot,
      target: {
        officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
        record,
        rootPath: installRoot,
      },
      ui: uiGrantInput(record, installRoot, [READ], "/workspace-c"),
    });
    assert.deepEqual(
      regranted.record.ui?.capabilities.map((item) => [item.id, item.workspaceKey]),
      [[READ.id, ""]],
    );
  });

  it("treats app-scoped capabilities as host-wide and keeps them out of one workspace", async () => {
    const storageRoot = await tempDir("picode-ui-grants-app-");
    const installRoot = await tempDir("picode-ui-grants-app-install-");
    await makeInstallTree(installRoot, { "plugin.json": '{"name":"sample"}' });
    const record = zipRecord({ installPath: installRoot });
    const appCapability = { id: "app.client.read", scope: "app", version: 1 } as const;
    const granted = await grantPluginCapabilities({
      storageRoot,
      target: {
        officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
        record,
        rootPath: installRoot,
      },
      ui: uiGrantInput(record, installRoot, [appCapability], "/workspace-a"),
    });
    // Host 级授权记为空工作区 key，不再绑定到批准时所在的目录。
    assert.deepEqual(
      granted.record.ui?.capabilities.map((item) => [item.id, item.workspaceKey]),
      [["app.client.read", ""]],
    );
    const declared = [declaration({ id: appCapability.id, scope: "app" })];
    const stateIn = (workspaceKey: string) =>
      resolvePluginUiCapabilityStates({
        declarations: declared,
        eligible: true,
        ...(granted.record.ui ? { grant: granted.record.ui } : {}),
        installDigest: granted.record.installDigest,
        installIdentity: granted.record.ui?.installIdentity ?? "",
        workspaceKey,
      })[0]?.state;
    assert.equal(stateIn("/workspace-a"), "granted");
    // app 作用域的能力对整个 Host 生效：另一个工作区不需要重新批准。
    assert.equal(stateIn("/workspace-b"), "granted");

    // 从任一工作区撤销 Host 级能力，对所有工作区同时生效。
    const revoked = await revokePluginCapabilities({
      pluginId: PLUGIN_ID,
      storageRoot,
      uiCapabilityIds: [appCapability.id],
      workspaceKey: "/workspace-b",
    });
    assert.deepEqual(revoked.record?.ui?.capabilities, []);
    for (const workspaceKey of ["/workspace-a", "/workspace-b"]) {
      assert.equal(
        resolvePluginUiCapabilityStates({
          declarations: declared,
          eligible: true,
          ...(revoked.record?.ui ? { grant: revoked.record.ui } : {}),
          installDigest: revoked.record?.installDigest ?? "",
          installIdentity: revoked.record?.ui?.installIdentity ?? "",
          workspaceKey,
        })[0]?.state,
        "revoked",
      );
    }
  });

  it("refuses a confirmation taken against another install instance or content", async () => {
    const storageRoot = await tempDir("picode-ui-grants-stale-");
    const installRoot = await tempDir("picode-ui-grants-stale-install-");
    await makeInstallTree(installRoot, { "plugin.json": '{"name":"sample"}' });
    const record = zipRecord({ installPath: installRoot });
    const target = {
      officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
      record,
      rootPath: installRoot,
    };

    await assert.rejects(
      grantPluginCapabilities({
        storageRoot,
        target,
        ui: {
          capabilities: [READ],
          expectedInstallDigest: computePluginInstallDigest(installRoot),
          expectedInstallIdentity: "f".repeat(64),
          workspaceKey: "/workspace-a",
        },
      }),
      /Installed plugin instance changed/u,
    );
    await assert.rejects(
      grantPluginCapabilities({
        expectedInstallDigest: "e".repeat(64),
        storageRoot,
        target,
        ui: uiGrantInput(record, installRoot, [READ], "/workspace-a"),
      }),
      /changed since it was reviewed/u,
    );
    assert.deepEqual(readPluginCapabilityGrants(storageRoot).plugins, {});
  });

  it("refuses shaped grants from sources that may not request host capabilities", async () => {
    const storageRoot = await tempDir("picode-ui-grants-source-");
    const installRoot = await tempDir("picode-ui-grants-source-install-");
    await makeInstallTree(installRoot, { "plugin.json": '{"name":"sample"}' });
    await assert.rejects(
      grantPluginCapabilities({
        storageRoot,
        target: {
          officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
          record: zipRecord({ source: { path: installRoot, source: "directory" } }),
          rootPath: installRoot,
        },
        ui: uiGrantInput(
          zipRecord({ source: { path: installRoot, source: "directory" } }),
          installRoot,
          [READ],
          "/workspace-a",
        ),
      }),
      /not eligible/u,
    );
  });

  it("records an explicit revoke per capability and clears everything on a full revoke", async () => {
    const storageRoot = await tempDir("picode-ui-grants-revoke-");
    const installRoot = await tempDir("picode-ui-grants-revoke-install-");
    await makeInstallTree(installRoot, { "plugin.json": '{"name":"sample"}' });
    const record = zipRecord({ installPath: installRoot });
    await grantPluginCapabilities({
      capabilities: ["ask"],
      storageRoot,
      target: {
        officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
        record,
        rootPath: installRoot,
      },
      ui: uiGrantInput(record, installRoot, [READ, INPUT], "/workspace-a"),
    });

    const partial = await revokePluginCapabilities({
      pluginId: PLUGIN_ID,
      storageRoot,
      uiCapabilityIds: ["session.input"],
    });
    assert.deepEqual(
      partial.record?.ui?.capabilities.map((item) => item.id),
      ["session.read"],
    );
    assert.deepEqual(partial.record?.ui?.revoked, [
      { id: "session.input", workspaceKey: "" },
    ]);
    assert.deepEqual(partial.record?.capabilities, ["ask"]);
    // 只撤 shaped 不推进 kind 级 epoch；shaped 自己的代次前进一代。
    assert.equal(partial.record?.epoch, 1);
    assert.equal(partial.record?.ui?.epoch, 2);

    // v1 缺省撤销只撤 kind：成形状授权必须原样保留。
    const clearedLegacy = await revokePluginCapabilities({ pluginId: PLUGIN_ID, storageRoot });
    assert.deepEqual(clearedLegacy.record?.capabilities, []);
    assert.deepEqual(
      clearedLegacy.record?.ui?.capabilities.map((item) => item.id),
      ["session.read"],
    );
    assert.equal(clearedLegacy.record?.epoch, 2);
    assert.equal(clearedLegacy.record?.ui?.epoch, 2);

    // 显式空数组（v2）清空该目标的全部 shaped 授权，kind 级 epoch 不变。
    const cleared = await revokePluginCapabilities({
      pluginId: PLUGIN_ID,
      storageRoot,
      uiCapabilityIds: [],
    });
    assert.deepEqual(cleared.record?.capabilities, []);
    assert.deepEqual(cleared.record?.ui?.capabilities, []);
    assert.deepEqual(cleared.record?.ui?.revoked, [
      { id: "session.input", workspaceKey: "" },
      { id: "session.read", workspaceKey: "" },
    ]);
    assert.equal(cleared.record?.epoch, 2);
    assert.equal(cleared.record?.ui?.epoch, 3);

    // 撤销后重新申请要清掉撤销标记，不能把「已授权」读成「已撤销」。
    const regranted = await grantPluginCapabilities({
      storageRoot,
      target: {
        officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
        record,
        rootPath: installRoot,
      },
      ui: uiGrantInput(record, installRoot, [INPUT], "/workspace-a"),
    });
    assert.deepEqual(regranted.record.ui?.revoked, [
      { id: "session.read", workspaceKey: "" },
    ]);
    assert.deepEqual(
      regranted.record.ui?.capabilities.map((item) => item.id),
      ["session.input"],
    );
  });

  it("keeps legacy no-op revoke semantics without touching shaped records", async () => {
    const storageRoot = await tempDir("picode-ui-grants-noop-");
    const installRoot = await tempDir("picode-ui-grants-noop-install-");
    await makeInstallTree(installRoot, { "plugin.json": '{"name":"sample"}' });
    const record = zipRecord({ installPath: installRoot });
    await grantPluginCapabilities({
      capabilities: ["ask"],
      storageRoot,
      target: {
        officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
        record,
        rootPath: installRoot,
      },
      ui: uiGrantInput(record, installRoot, [READ], "/workspace-a"),
    });

    // 撤销未授予的 kind：集合不变但仍推进 kind 代次（旧语义），shaped 侧不受影响。
    const noop = await revokePluginCapabilities({
      capabilities: ["status"],
      pluginId: PLUGIN_ID,
      storageRoot,
    });
    assert.deepEqual(noop.record?.capabilities, ["ask"]);
    assert.equal(noop.record?.epoch, 2);
    assert.deepEqual(
      noop.record?.ui?.capabilities.map((item) => item.id),
      ["session.read"],
    );
    assert.equal(noop.record?.ui?.epoch, 1);
  });

  it("drops a shaped grant that was bound to stale content when legacy kinds are granted", async () => {
    const storageRoot = await tempDir("picode-ui-grants-legacy-write-");
    const installRoot = await tempDir("picode-ui-grants-legacy-write-install-");
    await makeInstallTree(installRoot, { "plugin.json": '{"name":"sample"}' });
    const record = zipRecord({ installPath: installRoot });
    await grantPluginCapabilities({
      storageRoot,
      target: {
        officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
        record,
        rootPath: installRoot,
      },
      ui: uiGrantInput(record, installRoot, [READ], "/workspace-a"),
    });

    // 内容变了之后只授予旧 kind：旧的成形状授权不能被挂到新内容上。
    await writeFile(join(installRoot, "plugin.json"), '{"name":"sample","version":"2.0.0"}');
    const legacy = await grantPluginCapabilities({
      capabilities: ["ask"],
      storageRoot,
      target: {
        officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
        record: zipRecord({ installPath: installRoot, version: "2.0.0" }),
        rootPath: installRoot,
      },
    });
    assert.deepEqual(legacy.record.capabilities, ["ask"]);
    assert.equal(legacy.record.ui, undefined);
  });

  it("reads a legacy grants file that never carried shaped grants", async () => {
    const storageRoot = await tempDir("picode-ui-grants-legacy-");
    const installRoot = await tempDir("picode-ui-grants-legacy-install-");
    await makeInstallTree(installRoot, { "plugin.json": '{"name":"sample"}' });
    await writePluginCapabilityGrants(storageRoot, {
      plugins: {
        [PLUGIN_ID]: {
          artifactDigest: "a".repeat(64),
          capabilities: ["ask"],
          epoch: 4,
          grantedAt: "2026-01-01T00:00:00.000Z",
          installDigest: computePluginInstallDigest(installRoot),
          marketplace: "remote",
          name: "sample",
          pluginId: PLUGIN_ID,
          scope: "user",
          sourceKind: "zip",
        },
      },
      version: 1,
    });
    const grants = readPluginCapabilityGrants(storageRoot);
    assert.equal(grants.plugins[PLUGIN_ID]?.ui, undefined);
    assert.deepEqual(grants.plugins[PLUGIN_ID]?.capabilities, ["ask"]);
  });

  it("migrates the single-workspace shaped record when reading it back", async () => {
    const storageRoot = await tempDir("picode-ui-grants-legacy-ui-");
    const installRoot = await tempDir("picode-ui-grants-legacy-ui-install-");
    await makeInstallTree(installRoot, { "plugin.json": '{"name":"sample"}' });
    const record = zipRecord({ installPath: installRoot });
    const identity = resolvePluginInstallIdentity(record);
    // 旧形状：工作区存在记录级 `workspaceKey`，撤销标记是能力 ID 字符串数组。
    await writeFile(
      join(storageRoot, "plugin_capability_grants.json"),
      JSON.stringify({
        plugins: {
          [PLUGIN_ID]: {
            capabilities: ["ask"],
            epoch: 3,
            grantedAt: "2026-01-01T00:00:00.000Z",
            installDigest: computePluginInstallDigest(installRoot),
            marketplace: "remote",
            name: "sample",
            pluginId: PLUGIN_ID,
            scope: "user",
            sourceKind: "zip",
            ui: {
              capabilities: [
                {
                  grantedAt: "2026-01-01T00:00:00.000Z",
                  id: READ.id,
                  scope: READ.scope,
                  version: READ.version,
                  workspaceKey: "/workspace-a",
                },
              ],
              grantedAt: "2026-01-01T00:00:00.000Z",
              installDigest: computePluginInstallDigest(installRoot),
              installIdentity: identity,
              revoked: [INPUT.id],
              sourceKind: "zip",
              version: 1,
              workspaceKey: "/workspace-a",
            },
          },
        },
        version: 1,
      }),
    );
    const ui = readPluginCapabilityGrants(storageRoot).plugins[PLUGIN_ID]?.ui;
    assert.ok(ui);
    assert.deepEqual(
      ui.capabilities.map((item) => [item.id, item.workspaceKey]),
      [[READ.id, "/workspace-a"]],
    );
    // 旧字符串标记按记录级工作区迁移，不会变成「全 Host 已撤销」。
    assert.deepEqual(ui.revoked, [{ id: INPUT.id, workspaceKey: "/workspace-a" }]);
  });
});

describe("ui capability state resolution", () => {
  const declared = [
    declaration({ id: READ.id, scope: "session" }),
    declaration({ id: "projects.read", scope: "workspace" }),
  ];

  it("reports pending, revoked and granted per declared capability", async () => {
    const storageRoot = await tempDir("picode-ui-state-");
    const installRoot = await tempDir("picode-ui-state-install-");
    await makeInstallTree(installRoot, { "plugin.json": '{"name":"sample"}' });
    const record = zipRecord({ installPath: installRoot });
    const target = {
      officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
      record,
      rootPath: installRoot,
    };
    const base = {
      declarations: declared,
      eligible: true,
      installDigest: computePluginInstallDigest(installRoot),
      installIdentity: resolvePluginInstallIdentity(record),
      workspaceKey: "/workspace-a",
    };

    assert.deepEqual(
      resolvePluginUiCapabilityStates(base).map(({ declaration: item, state }) => [item.id, state]),
      [
        ["session.read", "pending"],
        ["projects.read", "pending"],
      ],
    );

    const granted = await grantPluginCapabilities({
      storageRoot,
      target,
      ui: uiGrantInput(record, installRoot, [READ], "/workspace-a"),
    });
    assert.deepEqual(
      resolvePluginUiCapabilityStates({ ...base, grant: granted.record.ui }).map(
        ({ declaration: item, state }) => [item.id, state],
      ),
      [
        ["session.read", "granted"],
        ["projects.read", "pending"],
      ],
    );

    const revoked = await revokePluginCapabilities({
      pluginId: PLUGIN_ID,
      storageRoot,
      uiCapabilityIds: ["session.read"],
    });
    assert.deepEqual(
      resolvePluginUiCapabilityStates({ ...base, grant: revoked.record?.ui }).map(
        ({ declaration: item, state }) => [item.id, state],
      ),
      [
        ["session.read", "revoked"],
        ["projects.read", "pending"],
      ],
    );
  });

  it("requires review again after a version change or a replaced install instance", async () => {
    const storageRoot = await tempDir("picode-ui-state-review-");
    const installRoot = await tempDir("picode-ui-state-review-install-");
    await makeInstallTree(installRoot, { "plugin.json": '{"name":"sample"}' });
    const record = zipRecord({ installPath: installRoot });
    const granted = await grantPluginCapabilities({
      storageRoot,
      target: {
        officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
        record,
        rootPath: installRoot,
      },
      ui: uiGrantInput(record, installRoot, [READ], "/workspace-a"),
    });
    const grant = granted.record.ui;
    assert.ok(grant);

    const base = {
      declarations: declared,
      eligible: true,
      grant,
      installDigest: grant.installDigest,
      installIdentity: grant.installIdentity,
      workspaceKey: "/workspace-a",
    };
    assert.equal(resolvePluginUiCapabilityStates(base)[0]?.state, "granted");
    // 能力目录升版：旧批准只适用于旧契约。
    assert.equal(
      resolvePluginUiCapabilityStates({
        ...base,
        declarations: [declaration({ id: READ.id, scope: "session", version: 2 })],
      })[0]?.state,
      "review_required",
    );
    // 安装实例被替换：即使内容摘要一致也要重新确认。
    assert.equal(
      resolvePluginUiCapabilityStates({
        ...base,
        installIdentity: resolvePluginInstallIdentity(
          zipRecord({ installPath: installRoot, updatedAt: "2026-03-01T00:00:00.000Z" }),
        ),
      })[0]?.state,
      "review_required",
    );
    // 同一插件在另一个工作区查看时同样享有 Host 级全局授权。
    assert.equal(
      resolvePluginUiCapabilityStates({ ...base, workspaceKey: "/workspace-b" })[0]?.state,
      "granted",
    );
    // 来源不合格或目录不认识的 ID 分别给出明确状态。
    assert.equal(
      resolvePluginUiCapabilityStates({ ...base, eligible: false })[0]?.state,
      "untrusted_source",
    );
    assert.equal(
      resolvePluginUiCapabilityStates({
        ...base,
        declarations: [
          declaration({ id: "session.noSuchCapability", scope: "session" }),
          ...declared,
        ],
      })[0]?.state,
      "unsupported",
    );
  });

  it("persists pathPrefixes on grants and invalidates when prefixes expand or change", async () => {
    const storageRoot = await tempDir("picode-ui-prefix-grants-");
    const installRoot = await tempDir("picode-ui-prefix-install-");
    await makeInstallTree(installRoot, { "plugin.json": '{"name":"sample"}' });
    const record = zipRecord({ installPath: installRoot });
    const writeGrantReq: PluginUiCapabilityGrantRequest = {
      id: "workspace.files.write",
      pathPrefixes: [".pi/memory/", "./.pi/memory"],
      scope: "workspace",
      version: 1,
    };
    const granted = await grantPluginCapabilities({
      storageRoot,
      target: {
        officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
        record,
        rootPath: installRoot,
      },
      ui: uiGrantInput(record, installRoot, [writeGrantReq], "/workspace-a"),
    });
    const grant = granted.record.ui;
    assert.ok(grant);
    assert.deepEqual(grant.capabilities[0]?.pathPrefixes, [".pi/memory"]);

    // Reloaded from disk preserves pathPrefixes
    const persisted = readPluginCapabilityGrants(storageRoot).plugins[PLUGIN_ID]?.ui;
    assert.deepEqual(persisted?.capabilities[0]?.pathPrefixes, [".pi/memory"]);

    const base = {
      eligible: true,
      grant: persisted,
      installDigest: grant.installDigest,
      installIdentity: grant.installIdentity,
      workspaceKey: "/workspace-a",
    };

    assert.equal(
      resolvePluginUiCapabilityStates({
        ...base,
        declarations: [
          {
            access: "write",
            available: true,
            contributionIds: ["pane"],
            id: "workspace.files.write",
            pathPrefixes: [".pi/memory"],
            required: true,
            scope: "workspace",
            version: 1,
          },
        ],
      })[0]?.state,
      "granted",
    );

    // Expanding pathPrefixes invalidates existing grant -> review_required
    assert.equal(
      resolvePluginUiCapabilityStates({
        ...base,
        declarations: [
          {
            access: "write",
            available: true,
            contributionIds: ["pane"],
            id: "workspace.files.write",
            pathPrefixes: [".pi/memory", "docs"],
            required: true,
            scope: "workspace",
            version: 1,
          },
        ],
      })[0]?.state,
      "review_required",
    );

    // Rejects grant without pathPrefixes for workspace.files.write
    await assert.rejects(
      grantPluginCapabilities({
        storageRoot,
        target: {
          officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
          record,
          rootPath: installRoot,
        },
        ui: uiGrantInput(
          record,
          installRoot,
          [{ id: "workspace.files.write", scope: "workspace", version: 1 }],
          "/workspace-a",
        ),
      }),
      /pathPrefixes/u,
    );
  });
});
