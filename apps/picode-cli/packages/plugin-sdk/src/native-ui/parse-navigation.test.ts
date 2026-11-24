import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePluginContributions } from "../contributions/parse.js";

const page = {
  id: "overview",
  kind: "ui",
  version: 1,
  slot: "app.page",
  scope: "app",
  renderer: "page",
  page: { entry: "ui/index.html" },
};

const entry = {
  id: "app-entry",
  kind: "ui",
  version: 1,
  slot: "app.navigation",
  scope: "app",
  renderer: "native",
  title: "Open overview",
  view: { type: "text", text: "Open overview" },
  pageContributionId: "overview",
};
const workspaceEntry = { ...entry, id: "workspace-entry", slot: "workspace.navigation", scope: "workspace" };
const parse = (...entries: unknown[]) => parsePluginContributions({ raw: { schemaVersion: 1, entries } });

test("both navigation scopes bind to a page declared later in the same manifest", () => {
  const { contributions, issues } = parse(entry, workspaceEntry, page);
  assert.deepEqual(issues, []);
  assert.deepEqual(contributions.map((item) => item.id), ["app-entry", "workspace-entry", "overview"]);
  assert.equal(contributions[0]?.kind === "ui" && contributions[0].pageContributionId, "overview");
  assert.equal(contributions[1]?.kind === "ui" && contributions[1].pageContributionId, "overview");
});

test("an invalid or missing binding drops only its navigation entry", () => {
  for (const value of [undefined, null, 5, "other-plugin/overview", "missing", "app-entry", "workspace-entry"]) {
    const { contributions, issues } = parse({ ...entry, pageContributionId: value }, page, workspaceEntry);
    assert.deepEqual(contributions.map((item) => item.id), ["overview", "workspace-entry"]);
    assert.equal(issues.length, 1);
    assert.equal(issues[0]?.index, 0);
    assert.equal(issues[0]?.severity, "error");
    assert.match(issues[0]?.message ?? "", /pageContributionId/);
  }
});

test("pageContributionId is reserved for the two navigation slots", () => {
  const { contributions, issues } = parse(
    { ...page, id: "wrong-slot", pageContributionId: "overview" },
    { id: "wrong-kind", kind: "review", version: 1, title: "Review", pageContributionId: "overview" },
    page,
  );
  assert.deepEqual(contributions.map((item) => item.id), ["overview"]);
  assert.deepEqual(issues.map((issue) => issue.index), [0, 1]);
  assert.ok(issues.every((issue) => issue.message.includes("pageContributionId")));
});

test("a raw target that fails its own validation cannot satisfy the binding", () => {
  const { contributions, issues } = parse(entry, { ...page, page: { entry: "invalid.txt" } });
  assert.deepEqual(contributions, []);
  assert.deepEqual(issues.map((issue) => issue.index), [1, 0]);
  assert.match(issues[1]?.message ?? "", /pageContributionId/);
});
