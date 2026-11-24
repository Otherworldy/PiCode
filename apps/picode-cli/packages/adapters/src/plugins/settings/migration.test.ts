import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PluginOptionValues } from "@picode/contracts";
import {
  PLUGIN_SETTINGS_DEFAULT_MIGRATIONS,
  migratePluginSettingsLayer,
  splitLegacySensitiveValues,
  type PluginSettingsMigrationStep,
} from "./migration.js";
import {
  inspectStoredPluginSettings,
  pluginSettingsCredentialKey,
  pluginSettingsSchemaFromManifest,
  pluginSettingsWorkspaceNamespace,
} from "./schema.js";
import { PLUGIN_SETTINGS_VERSION_KEY, type PluginSettingsSchema } from "./contract.js";

const schema: PluginSettingsSchema = pluginSettingsSchemaFromManifest({
  pluginId: "demo@market",
  userConfig: {
    apiKey: { type: "string", sensitive: true },
    region: { type: "string", default: "global" },
    retries: { type: "number" },
  },
});

function layer(values: PluginOptionValues, version?: number) {
  return version === undefined ? { values } : { values, version };
}

describe("plugin settings migration", () => {
  it("treats unversioned values as v0 and upgrades them when no plaintext secret is present", async () => {
    const result = await migratePluginSettingsLayer({
      layer: layer({ region: "eu" }),
      pluginId: "demo@market",
      schema,
      scope: "user",
    });
    assert.equal(result.status, "migrated");
    assert.equal(result.version, 1);
    assert.deepEqual(result.values, { region: "eu" });
    assert.deepEqual(result.clear, []);
  });

  it("splits legacy plaintext secrets out of the usable values without touching the stored data", async () => {
    const stored = { apiKey: "sk-legacy", region: "eu" };
    const result = await migratePluginSettingsLayer({
      layer: layer(stored),
      pluginId: "demo@market",
      schema,
      scope: "user",
    });
    assert.equal(result.status, "migrated");
    assert.equal(result.version, 1);
    // 明文不留在可用值里，只作为待迁移秘密交给授权提交写凭据。
    assert.deepEqual(result.values, { region: "eu" });
    assert.deepEqual(result.clear, ["apiKey"]);
    assert.deepEqual(result.set, {});
    assert.deepEqual(result.legacySecrets, [{ key: "apiKey", value: "sk-legacy" }]);
    // 迁移是纯计算：调用方持有的原数据不变。
    assert.deepEqual(stored, { apiKey: "sk-legacy", region: "eu" });
  });

  it("also moves plaintext secrets left in a layer that already has the current version", async () => {
    const result = await migratePluginSettingsLayer({
      layer: layer({ [PLUGIN_SETTINGS_VERSION_KEY]: 1, apiKey: "sk-leftover", region: "eu" }),
      pluginId: "demo@market",
      schema,
      scope: "workspace",
    });
    assert.equal(result.status, "migrated");
    assert.equal(result.version, 1);
    assert.deepEqual(result.values, { region: "eu" });
    assert.deepEqual(result.clear, ["apiKey"]);
    assert.deepEqual(result.legacySecrets, [{ key: "apiKey", value: "sk-leftover" }]);
  });

  it("treats an empty sensitive value as unset: cleared without a credential write", () => {
    const split = splitLegacySensitiveValues(schema, { apiKey: "", region: "eu" });
    assert.deepEqual(split.values, { region: "eu" });
    assert.deepEqual(split.cleared, ["apiKey"]);
    assert.deepEqual(split.secrets, []);
  });

  it("leaves a non-string sensitive value in place instead of inventing a credential value", () => {
    const split = splitLegacySensitiveValues(schema, {
      apiKey: 42 as unknown as string,
      region: "eu",
    });
    assert.deepEqual(split.values, { apiKey: 42, region: "eu" });
    assert.deepEqual(split.cleared, []);
    assert.deepEqual(split.secrets, []);
  });

  it("keeps migration steps pure so no credential IO can hide in them", async () => {
    const step = PLUGIN_SETTINGS_DEFAULT_MIGRATIONS[0];
    assert.ok(step);
    const typed: PluginSettingsMigrationStep = step;
    assert.equal(typed.from, 0);
    assert.equal(typed.to, 1);
    assert.equal(typed.migrate.length, 1);
    assert.deepEqual(
      Object.keys(await typed.migrate({ pluginId: "p", scope: "user", schema, values: {} })),
      [],
    );
  });

  it("rejects a stored version newer than the schema instead of downgrading it", async () => {
    const result = await migratePluginSettingsLayer({
      layer: layer({ region: "eu" }, 7),
      pluginId: "demo@market",
      schema,
      scope: "user",
    });
    assert.equal(result.status, "failed");
    assert.equal(result.version, 7);
    assert.deepEqual(result.values, {});
  });

  it("fails when a version has no registered step", async () => {
    const result = await migratePluginSettingsLayer({
      layer: layer({ region: "eu" }, 1),
      pluginId: "demo@market",
      schema: { ...schema, version: 3 },
      scope: "user",
      steps: [],
    });
    assert.equal(result.status, "failed");
    assert.match(result.diagnostics[0]?.message ?? "", /migration from version 1/);
  });

  it("fails a step chain that overshoots the host schema version", async () => {
    // 形如 schema=1，唯一一步 0→5：中间值不能当可用值，也不能把 5 写进信封
    // （写进去之后每次读取都会因为「已存版本比宿主 schema 新」而失败）。
    const result = await migratePluginSettingsLayer({
      layer: layer({ region: "eu" }),
      pluginId: "demo@market",
      schema,
      scope: "user",
      steps: [{ from: 0, to: 5, migrate: ({ values }) => values }],
    });
    assert.equal(result.status, "failed");
    assert.equal(result.version, 0);
    assert.deepEqual(result.values, {});
    assert.deepEqual(result.set, {});
    assert.deepEqual(result.clear, []);
    assert.equal(result.diagnostics[0]?.code, "plugin_settings_migration_failed");
  });

  it("keeps a pure step's output and reports cleared keys", async () => {
    const steps: PluginSettingsMigrationStep[] = [
      {
        from: 0,
        to: 1,
        migrate: ({ values }) => {
          const { deprecated, ...rest } = values;
          assert.equal(deprecated, "old");
          return rest;
        },
      },
    ];
    const result = await migratePluginSettingsLayer({
      layer: layer({ deprecated: "old", region: "us" }),
      pluginId: "demo@market",
      schema,
      scope: "workspace",
      steps,
    });
    assert.equal(result.status, "migrated");
    assert.deepEqual(result.values, { region: "us" });
    assert.deepEqual(result.clear, ["deprecated"]);
  });

  it("reports a throwing step as failed without leaking partial values", async () => {
    const steps: PluginSettingsMigrationStep[] = [
      {
        from: 0,
        to: 1,
        migrate: () => {
          throw new Error("cannot map region");
        },
      },
    ];
    const result = await migratePluginSettingsLayer({
      layer: layer({ region: "apac" }),
      pluginId: "demo@market",
      schema,
      scope: "user",
      steps,
    });
    assert.equal(result.status, "failed");
    assert.deepEqual(result.values, {});
    assert.match(result.diagnostics[0]?.message ?? "", /cannot map region/);
  });
});

describe("plugin settings stored scalar validation", () => {
  it("accepts finite scalars and a non-negative integer version marker", () => {
    const inspection = inspectStoredPluginSettings({
      values: { [PLUGIN_SETTINGS_VERSION_KEY]: 1, region: "eu", retries: 3, enabled: true },
    });
    assert.equal(inspection.status, "ok");
    assert.equal(inspection.version, 1);
    assert.deepEqual(inspection.values, { enabled: true, region: "eu", retries: 3 });
  });

  it("rejects non-integer, negative, and non-numeric version markers", () => {
    for (const marker of ["1", 1.5, -1, Number.NaN, Number.POSITIVE_INFINITY, true]) {
      const inspection = inspectStoredPluginSettings({
        values: { [PLUGIN_SETTINGS_VERSION_KEY]: marker },
      });
      assert.equal(inspection.status, "invalid", `marker ${String(marker)}`);
      assert.equal(inspection.version, 0);
      assert.deepEqual(inspection.values, {});
      assert.equal(inspection.diagnostics[0]?.key, PLUGIN_SETTINGS_VERSION_KEY);
    }
  });

  it("rejects non-scalar values and withholds the whole layer", () => {
    const inspection = inspectStoredPluginSettings({
      values: { region: { nested: true } as unknown as string, retries: Number.NaN },
    });
    assert.equal(inspection.status, "invalid");
    assert.deepEqual(inspection.values, {});
    assert.deepEqual(
      inspection.diagnostics.map((diagnostic) => diagnostic.key),
      ["region", "retries"],
    );
  });

  it("keeps own keys such as __proto__ instead of dropping them", () => {
    // 键名是数据：`__proto__` 是 JSON 里的自有属性，既不能丢，也不能当作原型写入。
    const stored = JSON.parse(`{"__proto__":"x","region":"eu"}`) as PluginOptionValues;
    const inspection = inspectStoredPluginSettings({ values: stored });
    assert.equal(inspection.status, "ok");
    assert.deepEqual(Object.keys(inspection.values).sort(), ["__proto__", "region"]);
    assert.equal(
      Object.getOwnPropertyDescriptor(inspection.values, "__proto__")?.value,
      "x",
    );
  });

  it("rejects an explicit layer version that disagrees with the marker", () => {
    const inspection = inspectStoredPluginSettings({
      values: { [PLUGIN_SETTINGS_VERSION_KEY]: 1 },
      version: 2,
    });
    assert.equal(inspection.status, "invalid");
    assert.match(inspection.diagnostics[0]?.message ?? "", /inconsistent/);
  });
});

describe("plugin settings credential namespace", () => {
  it("namespaces workspace credentials by the trusted workspace key", () => {
    const a = pluginSettingsCredentialKey({
      key: "apiKey",
      pluginId: "demo@market",
      scope: "workspace",
      workspaceKey: "/work/a",
    });
    const b = pluginSettingsCredentialKey({
      key: "apiKey",
      pluginId: "demo@market",
      scope: "workspace",
      workspaceKey: "/work/b",
    });
    assert.notEqual(a, b);
    assert.ok(a.includes(pluginSettingsWorkspaceNamespace("/work/a")));
    assert.ok(!a.includes("/work/a"));
  });

  it("keeps the user key stable and refuses a workspace key without an identity", () => {
    assert.equal(
      pluginSettingsCredentialKey({ key: "apiKey", pluginId: "demo@market", scope: "user" }),
      "plugin-settings:demo@market:user:apiKey",
    );
    assert.throws(
      () =>
        pluginSettingsCredentialKey({
          key: "apiKey",
          pluginId: "demo@market",
          scope: "workspace",
          workspaceKey: "   ",
        }),
      /trusted workspace key/,
    );
  });
});
