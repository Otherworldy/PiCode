import assert from "node:assert/strict";
import { test } from "node:test";
import type { NativePluginRuntimeAuthority } from "./native-plugin-runtime-authority.js";
import { WorkspacePluginActivation } from "./native-plugin-workspace-activation.js";

test("remote pairing cannot open an owner and even a ready desktop does not start an undeclared plugin", () => {
  const workspace = { workspacePath: "/fixture", workspaceIdentity: "local:fixture" };
  const prepared: string[] = [];
  let listings = 0;
  const runtime = {
    onClose() {},
    authority: { readAttachment: (id: string) => ({
      kind: id === "primary" ? "desktop" : "web", workspaceKey: workspace.workspaceIdentity,
    }) },
    async prepare(input: { workspaceKey: string }) { prepared.push(input.workspaceKey); },
    listAssembledContributions() {
      listings++;
      return [{ pluginId: "ordinary", contributions: [{ kind: "ui", scope: "workspace", runner: "ordinary.mjs" }] }];
    },
    assemblyId() { assert.fail("an ordinary plugin must not acquire an activation generation"); },
  } as unknown as NativePluginRuntimeAuthority;
  const lifecycle = new WorkspacePluginActivation(runtime, {});
  const ready = () => lifecycle.ready({ workspaceKey: workspace.workspaceIdentity, workspacePath: workspace.workspacePath });
  lifecycle.opened(workspace, "paired");
  ready();
  assert.deepEqual(prepared, []);
  assert.equal(listings, 0);
  lifecycle.opened(workspace, "primary");
  lifecycle.opened(workspace, "primary");
  ready();
  ready();
  assert.deepEqual(prepared, [workspace.workspaceIdentity]);
  assert.equal(listings, 2);
});
