import { expect, it } from "vitest";
import {
  consumePluginStoreOpenTarget,
  normalizePluginStoreTarget,
  requestPluginStoreOpen,
  resolveInstalledPluginStoreTarget,
} from "./pluginStoreNavigation.js";

const target = {
  pluginId: "demo@local",
  installIdentity: "a".repeat(64),
  workspacePath: "/shared",
  workspaceIdentity: "one",
};
const installed = { id: target.pluginId, installIdentity: target.installIdentity };

it("keeps the installation identity only with a full details target", () => {
  expect(normalizePluginStoreTarget({ ...target, workspacePath: " /shared " })).toEqual(target);
  expect(normalizePluginStoreTarget({ installIdentity: "a".repeat(64) })).toEqual({});
  expect(
    normalizePluginStoreTarget({ pluginId: target.pluginId, installIdentity: "a".repeat(64) }),
  ).toEqual({ pluginId: target.pluginId });
});

it("keeps the workspace-scoped installed view intent without a plugin id", () => {
  requestPluginStoreOpen({
    intent: "installed",
    workspacePath: " /shared ",
    workspaceIdentity: " one ",
  });
  expect(consumePluginStoreOpenTarget()).toEqual({
    intent: "installed",
    workspacePath: "/shared",
    workspaceIdentity: "one",
  });
});

it("only resolves the attested installation on the same local target", () => {
  const scope = { workspacePath: "/shared", workspaceIdentity: "one" };
  expect(resolveInstalledPluginStoreTarget(target, scope, [installed])).toBe(target.pluginId);
  expect(
    resolveInstalledPluginStoreTarget(target, { ...scope, workspaceIdentity: "two" }, [installed]),
  ).toBeUndefined();
  expect(
    resolveInstalledPluginStoreTarget(target, { ...scope, remoteSessionId: "ssh" }, [installed]),
  ).toBeUndefined();
  expect(
    resolveInstalledPluginStoreTarget(target, scope, [{ id: target.pluginId }]),
  ).toBeUndefined();
  expect(
    resolveInstalledPluginStoreTarget(target, scope, [
      { ...installed, installIdentity: "b".repeat(64) },
    ]),
  ).toBeUndefined();
  expect(resolveInstalledPluginStoreTarget(target, scope, [])).toBeUndefined();
});
