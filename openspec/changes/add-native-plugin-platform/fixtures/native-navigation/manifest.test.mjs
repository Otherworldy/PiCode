import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { validatePluginManifestContributions } from "../../../../../apps/picode-cli/packages/plugin-sdk/src/index.ts";

const archivePath = "D:/tmp/picode-native-acceptance/navigation/native-navigation-probe-1.0.0.zip";

test("the no-MCP ZIP declares two navigation entries bound to its authorized page", () => {
  const inspectZip = `
import sys
from zipfile import ZipFile

with ZipFile(sys.argv[1]) as archive:
    assert archive.namelist() == [".picode-plugin/plugin.json", "ui/index.html", "ui/page.js"]
    assert archive.testzip() is None
    sys.stdout.buffer.write(archive.read(".picode-plugin/plugin.json"))
`;
  const manifest = JSON.parse(
    execFileSync("python", ["-c", inspectZip, archivePath], { encoding: "utf8", timeout: 10_000 }),
  );
  assert.equal(Object.hasOwn(manifest, "mcpServers"), false);

  const { contributions, issues } = validatePluginManifestContributions(manifest);
  assert.deepEqual(issues, []);
  assert.deepEqual(
    contributions.map(({ id, slot, scope, pageContributionId, capabilities }) => [
      id,
      slot,
      scope,
      pageContributionId,
      capabilities,
    ]),
    [
      ["app-entry", "app.navigation", "app", "target-page", []],
      ["workspace-entry", "workspace.navigation", "workspace", "target-page", []],
      ["target-page", "app.page", "app", undefined, ["app.client.read"]],
    ],
  );
  assert.equal(contributions[2].primary.renderer, "page");
  assert.equal(contributions[2].primary.page.entry, "ui/index.html");
});
