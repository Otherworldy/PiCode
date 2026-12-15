import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPiCapabilityPorts } from "./picode-protocol/pi-capabilities.js";
import type { ZCodeProtocolAgentServerContext } from "./picode-protocol/server-types.js";
import { BUILT_IN_SUBAGENT_NAMES, createAgentStateId } from "@picode/shared";
import { loadZCodeAgentProfiles } from "./subagents.js";

test("disabled IDs filter only their own source in the runtime catalog", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "subagent-catalog-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const storageRoot = join(root, "storage");
  await mkdir(join(storageRoot, "v2"), { recursive: true });
  await mkdir(join(storageRoot, "agents"));
  await writeFile(
    join(storageRoot, "agents", "custom.md"),
    "---\nname: custom\ndescription: custom role\n---\nHelp.",
  );
  const ports = createPiCapabilityPorts(() =>
    ({ deps: { env: { ZCODE_STORAGE_DIR: storageRoot } } }) as ZCodeProtocolAgentServerContext,
  );
  const catalog = async (disabledAgentIds: string[]) => {
    await writeFile(
      join(storageRoot, "v2", "agents-state.json"),
      JSON.stringify({ disabledAgentIds }),
    );
    return (await ports.listSubagents(root)).map((profile) => profile.name);
  };
  const builtIns = BUILT_IN_SUBAGENT_NAMES.map((name) =>
    createAgentStateId({ name, scope: "built-in", source: "built-in" }),
  );
  assert.deepEqual(await catalog(builtIns), ["custom"]);
  const custom = createAgentStateId({ name: "custom", scope: "user", source: "user" });
  assert.deepEqual(await catalog([...builtIns, custom]), []);
  const restored = await catalog([]);
  assert.ok(restored.includes("scout"));
  assert.ok(restored.includes("custom"));

  await writeFile(join(storageRoot, "v2", "agents-state.json"), '{"disabledAgentIds":[');
  const broken = await loadZCodeAgentProfiles({ storageRoot, workingDirectory: root });
  assert.deepEqual(broken.disabledBuiltInNames, BUILT_IN_SUBAGENT_NAMES);
});
