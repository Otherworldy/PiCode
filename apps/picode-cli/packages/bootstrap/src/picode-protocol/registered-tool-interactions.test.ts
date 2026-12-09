import assert from "node:assert/strict";
import test from "node:test";
import type { NativePluginAuthorityDescriptor } from "@picode/pi-host";
import { registeredToolInteractionTargets } from "./registered-tool-interactions.js";

test("installed package retains its own tool when respond is denied; each asking call pins its grant epoch", () => {
  const descriptor: NativePluginAuthorityDescriptor = {
    pluginId: "pkg",
    assemblyId: "a1",
    viewId: "v1",
    installDigest: "digest",
    installIdentity: "install",
    epoch: 1,
    granted: false,
    denial: "not_granted",
  };
  const reads: string[] = [];
  const [target] = registeredToolInteractionTargets({
    contributions: [
      {
        kind: "toolInteraction",
        id: "evidence",
        version: 1,
        registeredTool: "inspect",
        surfaceId: "answer",
      },
    ],
    pluginId: "pkg",
    workspaceKey: "workspace-a",
    viewId: "v1",
    generation: "a1",
    current: () => true,
    read: (q) => {
      reads.push(
        [q.pluginId, q.workspaceKey, q.target.family === "capability" ? q.target.id : ""].join("/"),
      );
      return { ...descriptor };
    },
  });
  assert.equal(target?.toolName, "inspect");
  assert.deepEqual(reads, []);
  const access = target!.captureAccess();
  assert.deepEqual(reads, []);
  assert.equal(access(), "not_granted");
  Object.assign(descriptor, { granted: true, denial: undefined, epoch: 2 });
  assert.equal(access(), "available");
  Object.assign(descriptor, { granted: false, denial: "revoked", epoch: 3 });
  assert.equal(access(), "not_granted");
  Object.assign(descriptor, { granted: true, denial: undefined, epoch: 4 });
  assert.equal(access(), "stale_binding");
  const fresh = target!.captureAccess();
  assert.equal(fresh(), "available");
  descriptor.assemblyId = "a2";
  assert.equal(fresh(), "stale_binding");
  assert.ok(reads.every((r) => r === "pkg/workspace-a/session.toolInteraction.respond"));
});
