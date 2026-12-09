import assert from "node:assert/strict";
import { createWriteStream } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import yazl from "yazl";
import {
  computePluginInstallDigest, grantPluginCapabilities, installLocalPlugin, resolvePluginInstallIdentity,
} from "@picode/adapters/plugins";
import { ZCODE_OFFICIAL_PLUGIN_MARKETPLACE } from "@picode/contracts";

export async function stageObservationZip(root: string, workspacePath: string, storageRoot: string) {
    const archive = join(root, "observer.zip"),
      zip = new yazl.ZipFile();
    const saved = pipeline(zip.outputStream, createWriteStream(archive));
    const fixture = new URL("./fixtures/session-history-sidebar/", import.meta.url);
    for (const entry of [".picode-plugin/plugin.json", "ui/index.html", "runner.mjs"]) {
      zip.addFile(fileURLToPath(new URL(entry, fixture)), entry);
    }
    zip.end();
    await saved;
    const {
      installed: [record],
    } = await installLocalPlugin({ path: archive, storageRoot });
    assert.ok(record);
    const pluginId = record.id;
    await writeFile(
      join(workspacePath, ".PiCode", "config.json"),
      JSON.stringify({ plugins: { enabledPlugins: { [pluginId]: true } } }),
    );
    await grantPluginCapabilities({
      storageRoot,
      target: {
        record,
        rootPath: record.installPath,
        officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
      },
      ui: {
        workspaceKey: workspacePath,
        capabilities: [{ id: "session.read", scope: "session", version: 1 }, { id: "session.status.read", scope: "session", version: 1 }],
        expectedInstallDigest: computePluginInstallDigest(record.installPath),
        expectedInstallIdentity: resolvePluginInstallIdentity(record),
      },
    });
  return pluginId;
}
