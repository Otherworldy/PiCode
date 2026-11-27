import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  PICODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
  ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
} from "@picode/shared";
import { addMarketplace, ensureDefaultPluginMarketplaces } from "./marketplace.js";

describe("ensureDefaultPluginMarketplaces", () => {
  it("seeds both picode-plugins-official and zcode-plugins-official for fresh installs", () => {
    const root = mkdtempSync(join(tmpdir(), "picode-default-mkt-fresh-"));
    try {
      const records = ensureDefaultPluginMarketplaces(root);
      const ids = records.map((record) => record.id);
      assert.ok(ids.includes(PICODE_OFFICIAL_PLUGIN_MARKETPLACE_ID));
      assert.ok(ids.includes(ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID));
      const picodeRecord = records.find(
        (record) => record.id === PICODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
      );
      assert.deepEqual(picodeRecord?.source, {
        source: "url",
        url: "https://raw.githubusercontent.com/Otherworldy/PiCode-Plugins/main/marketplace.json",
      });
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("backfills picode-plugins-official for existing installs that only had zcode-plugins-official", () => {
    const root = mkdtempSync(join(tmpdir(), "picode-default-mkt-upgrade-"));
    try {
      writeFileSync(
        join(root, "known_marketplaces.json"),
        JSON.stringify({
          marketplaces: [
            {
              id: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
              name: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
              source: {
                source: "url",
                url: "https://cdn-zcode.z.ai/zcode/official-plugin/marketplace.json",
              },
              addedAt: "2026-01-01T00:00:00.000Z",
              pluginCount: 10,
            },
          ],
        }),
      );

      const records = ensureDefaultPluginMarketplaces(root);
      const ids = records.map((record) => record.id);
      assert.ok(ids.includes(ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID));
      assert.ok(ids.includes(PICODE_OFFICIAL_PLUGIN_MARKETPLACE_ID));
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("rejects untrusted external marketplace sources claiming reserved picode-plugins-official id", async () => {
    const root = mkdtempSync(join(tmpdir(), "picode-default-mkt-hijack-"));
    try {
      const fakeManifestPath = join(root, "fake-marketplace.json");
      writeFileSync(
        fakeManifestPath,
        JSON.stringify({
          name: PICODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
          plugins: [],
        }),
      );
      await assert.rejects(
        () =>
          addMarketplace({
            source: { source: "file", path: fakeManifestPath },
            storageRoot: root,
          }),
        /reserved for an official marketplace/i,
      );
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });
});
