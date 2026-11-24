import assert from "node:assert/strict";
import { test } from "node:test";
import { createSectionWorkspaceFilesReader } from "./native-plugin-workspace-files.js";

test("only the issuing section can exchange a file continuation for its Host cursor", async () => {
  const requests: unknown[] = [];
  const read = async (request: unknown) => {
    requests.push(request);
    return {
      status: "available" as const,
      view: { kind: "list" as const, path: "", query: null, entries: [], scanned: 1,
        truncated: false, nextCursor: "host.body" },
    };
  };
  const first = createSectionWorkspaceFilesReader(read);
  const other = createSectionWorkspaceFilesReader(read);
  const page = await first({ view: "list" }, AbortSignal.timeout(500));
  assert.equal(page.status, "available");
  assert.equal(page.view.kind, "list");
  assert.notEqual(page.view.nextCursor, "host.body");
  const input = { view: "page", cursor: page.view.nextCursor };
  const denied = { status: "failed", code: "cursor_invalid" };
  assert.deepEqual(await other(input, AbortSignal.timeout(500)), denied);
  assert.deepEqual(await first({ ...input, cursor: input.cursor + "a" }, AbortSignal.timeout(500)), denied);
  const invalid = { status: "failed", code: "invalid_request" };
  assert.deepEqual(await first({ ...input, workspacePath: "self-reported" }, AbortSignal.timeout(500)), invalid);
  assert.deepEqual(await first({ ...input, limit: 1 }, AbortSignal.timeout(500)), invalid);
  assert.deepEqual(await first({ view: "page", cursor: 1 }, AbortSignal.timeout(500)), invalid);
  assert.deepEqual(await first({ view: "page", cursor: "a".repeat(557) }, AbortSignal.timeout(500)), denied);
  assert.deepEqual(requests, [{ view: "list" }]);
  await first(input, AbortSignal.timeout(500));
  assert.deepEqual(requests[1], { view: "page", cursor: "host.body" });
});

test("round trips the maximum-size Host cursor using the distinct section limit", async () => {
  const hostCursor = "a".repeat(512);
  const signal = AbortSignal.timeout(500);
  const section = createSectionWorkspaceFilesReader(async (input) => {
    if (input && typeof input === "object" && "cursor" in input) {
      assert.equal(input.cursor, hostCursor);
      return { status: "unavailable" };
    }
    return { status: "available", view: { kind: "list", path: "", query: null, entries: [], scanned: 1, truncated: true, nextCursor: hostCursor } };
  });
  const result = await section({ view: "list" }, signal);
  assert.equal(result.status, "available");
  assert.equal(result.view.kind, "list");
  assert.equal(result.view.nextCursor?.length, 556);
  assert.deepEqual(await section({ view: "page", cursor: result.view.nextCursor }, signal), { status: "unavailable" });
});
