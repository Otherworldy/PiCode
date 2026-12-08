import assert from "node:assert/strict";
import test from "node:test";
import { mergeSubagentToolOptions, subagentToolLabel } from "./subagentToolLabels.js";

test("runtime catalog wins, then role defaults and current selection keep stale names visible", () => {
  assert.deepEqual(
    mergeSubagentToolOptions(
      ["read", "one_search", "custom_lookup"],
      ["read", "write", "one_search"],
      ["removed_tool"],
      ["read"],
    ),
    ["read", "one_search", "custom_lookup", "write", "removed_tool"],
  );
});

test("empty and whitespace entries are dropped", () => {
  assert.deepEqual(mergeSubagentToolOptions(["", "  "], ["read"], undefined), ["read"]);
});

test("extension tools keep their exact Pi registration names", () => {
  assert.equal(subagentToolLabel("one_search"), "one_search");
  assert.equal(subagentToolLabel("web_fetch"), "web_fetch");
  assert.equal(subagentToolLabel("get_search_content"), "get_search_content");
  assert.equal(subagentToolLabel("source_check"), "source_check");
  assert.equal(subagentToolLabel("custom_lookup"), "custom_lookup");
});
