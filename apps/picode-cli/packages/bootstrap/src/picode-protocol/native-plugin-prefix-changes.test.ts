import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { NativePluginBinding } from "@picode/pi-host";
import type { PrefixChangesFrame, PrefixChangesReply } from "@picode/shared";
import { createBoundFileChanges } from "./native-plugin-prefix-changes.js";

const binding = {
  bindingId: "fixture-reader",
  scope: { kind: "workspace", workspaceKey: "local:fixture" },
} as NativePluginBinding;
const workspace = { workspaceIdentity: "local:fixture", workspacePath: "/fixture" };

test("revoking a reader while the owner prepares a batch discards its paths and releases the lease", async () => {
  const reply = Promise.withResolvers<PrefixChangesReply>();
  const frames: PrefixChangesFrame[] = [];
  let granted = true;
  const reader = createBoundFileChanges({
    binding, workspace, prefixes: ["docs"],
    verify() { if (!granted) throw new Error("revoked"); },
    async request(frame) {
      frames.push(frame);
      return frame.op === "release" ? { kind: "closed" } : reply.promise;
    },
  });
  assert.ok(reader);
  const batch = reader.read({ op: "changes", prefixes: ["docs", "other"] }, AbortSignal.timeout(2_000));
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0]?.prefixes, ["docs"]);
  granted = false;
  reply.resolve({ kind: "batch", cursor: randomUUID(), reset: false, changes: [{ kind: "added", path: "docs/late" }] });
  assert.deepEqual(await batch, { kind: "unavailable" });
  await reader.close();
  assert.deepEqual(frames.map(f => f.op), ["read", "release"]);
  assert.equal(reader.available(), false);
});
