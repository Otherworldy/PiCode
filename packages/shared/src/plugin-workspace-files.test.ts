import { describe, expect, it } from "vitest";
import {
  NATIVE_PLUGIN_WORKSPACE_FILES_ERROR_CODES,
  NATIVE_PLUGIN_WORKSPACE_FILES_LIMITS,
  zcodeNativePluginWorkspaceFilesParamsSchema,
  zcodeNativePluginWorkspaceFilesResultSchema,
  type ZCodeNativePluginWorkspaceFilesPage,
  type ZCodeNativePluginWorkspaceFilesRange,
} from "./plugin-workspace-files.js";

/**
 * 私有 stdio 帧 `nativePlugin/readWorkspaceFiles` 的 wire 契约。
 *
 * 帧只有两件事：CLI 绑定当前工作区的 identity/path，以及原样的插件载荷。结果要么是「不可用」、
 * 一个稳定错误码，要么是**有界**视图：多一个字段、越界的条目/游标/字节、与交付不自洽的范围
 * 都按协议错误拒绝，不能伪装成事实。
 */

const workspace = { workspacePath: "/workspace/project" };

const listPage: ZCodeNativePluginWorkspaceFilesPage = {
  kind: "list",
  path: "src",
  query: null,
  entries: [
    { path: "src/index.ts", name: "index.ts", type: "file", sizeBytes: 12 },
    { path: "src/nested", name: "nested", type: "directory", sizeBytes: null },
  ],
  scanned: 2,
  truncated: false,
  nextCursor: null,
};

const searchPage: ZCodeNativePluginWorkspaceFilesPage = {
  kind: "search",
  path: null,
  query: "index",
  entries: [{ path: "src/index.ts", name: "index.ts", type: "file", sizeBytes: 12 }],
  scanned: 1,
  truncated: true,
  nextCursor: "cursor-1",
};

const range: ZCodeNativePluginWorkspaceFilesRange = {
  kind: "range",
  path: "src/index.ts",
  offset: 4,
  text: "let me",
  bytes: 6,
  totalBytes: 20,
  truncated: true,
  nextOffset: 10,
  binary: false,
};

function result(view: unknown): unknown {
  return { status: "available", view };
}

describe("nativePlugin/readWorkspaceFiles frame", () => {
  it("carries the CLI workspace binding and the opaque plugin payload only", () => {
    expect(
      zcodeNativePluginWorkspaceFilesParamsSchema.parse({
        workspace: { ...workspace, workspaceIdentity: " local:project " },
        input: { view: "list" },
      }),
    ).toEqual({
      workspace: { workspacePath: "/workspace/project", workspaceIdentity: "local:project" },
      input: { view: "list" },
    });
    expect(
      zcodeNativePluginWorkspaceFilesParamsSchema.parse({
        workspace,
        input: { view: "range", path: "a.ts" },
      }),
    ).toEqual({ workspace, input: { view: "range", path: "a.ts" } });
  });

  it("rejects frames that try to address another workspace or drop the payload", () => {
    const invalid: unknown[] = [
      undefined,
      null,
      [],
      workspace,
      { workspace },
      { input: { view: "list" } },
      { workspace, input: { view: "list" }, extra: true },
      { workspace: { ...workspace, workspaceKey: "local:project" }, input: { view: "list" } },
      { workspace: { ...workspace, remoteSessionId: "remote-1" }, input: { view: "list" } },
      { workspace: { ...workspace, rootPath: "/" }, input: { view: "list" } },
      { workspace: { workspacePath: "" }, input: { view: "list" } },
      { workspace: { workspacePath: "   " }, input: { view: "list" } },
      { workspace: { workspacePath: 1 }, input: { view: "list" } },
      { workspace: { workspacePath: "/w", workspaceIdentity: "" }, input: { view: "list" } },
      { workspace: { workspacePath: "/w", workspaceIdentity: null }, input: { view: "list" } },
    ];
    for (const frame of invalid) {
      expect(zcodeNativePluginWorkspaceFilesParamsSchema.safeParse(frame).success).toBe(false);
    }
  });
});

describe("nativePlugin/readWorkspaceFiles response", () => {
  it("answers one bounded page, one text range, one stable code, or unavailable", () => {
    expect(zcodeNativePluginWorkspaceFilesResultSchema.parse(result(listPage))).toEqual(
      result(listPage),
    );
    expect(zcodeNativePluginWorkspaceFilesResultSchema.parse(result(searchPage))).toEqual(
      result(searchPage),
    );
    expect(zcodeNativePluginWorkspaceFilesResultSchema.parse(result(range))).toEqual(result(range));
    expect(
      zcodeNativePluginWorkspaceFilesResultSchema.parse({
        status: "failed",
        code: "cursor_invalid",
      }),
    ).toEqual({ status: "failed", code: "cursor_invalid" });
    expect(zcodeNativePluginWorkspaceFilesResultSchema.parse({ status: "unavailable" })).toEqual({
      status: "unavailable",
    });
  });

  it("rejects response envelopes outside the three published shapes", () => {
    const invalid: unknown[] = [
      undefined,
      {},
      { status: "ok" },
      { status: "available" },
      { status: "available", view: { kind: "page" } },
      { status: "available", view: listPage, extra: 1 },
      { status: "unavailable", view: listPage },
      { status: "failed" },
      { status: "failed", code: "exploded" },
      { status: "failed", code: "not_found", message: "ENOENT: /workspace/project/x" },
      { status: "failed", reason: "not_found" },
      // 失败码只发码：文案与绝对路径不能混进帧里。
      { status: "available", view: { ...range, message: "ENOENT" } },
    ];
    for (const response of invalid) {
      expect(zcodeNativePluginWorkspaceFilesResultSchema.safeParse(response).success).toBe(false);
    }
    for (const code of NATIVE_PLUGIN_WORKSPACE_FILES_ERROR_CODES) {
      expect(
        zcodeNativePluginWorkspaceFilesResultSchema.safeParse({ status: "failed", code }).success,
      ).toBe(true);
    }
  });

  it("keeps pages bounded and tied to what was listed", () => {
    const file = { path: "a.ts", name: "a.ts", type: "file", sizeBytes: 1 };
    const tooMany = Array.from(
      { length: NATIVE_PLUGIN_WORKSPACE_FILES_LIMITS.maxSearchResults + 1 },
      (_unused, index) => ({ ...file, path: `f${index}.ts`, name: `f${index}.ts` }),
    );
    const invalid: unknown[] = [
      { ...searchPage, entries: tooMany },
      { ...listPage, path: null },
      { ...listPage, query: "index" },
      { ...searchPage, path: "src" },
      { ...searchPage, query: null },
      { ...searchPage, query: "" },
      { ...searchPage, query: "x".repeat(NATIVE_PLUGIN_WORKSPACE_FILES_LIMITS.maxQueryChars + 1) },
      { ...listPage, scanned: NATIVE_PLUGIN_WORKSPACE_FILES_LIMITS.maxScanEntries + 1 },
      { ...listPage, scanned: -1 },
      { ...listPage, scanned: 1.5 },
      { ...listPage, nextCursor: "" },
      {
        ...listPage,
        nextCursor: "c".repeat(NATIVE_PLUGIN_WORKSPACE_FILES_LIMITS.maxCursorChars + 1),
      },
      { ...listPage, kind: "walk" },
      // 列举页的条目必须就在被列举目录下。
      { ...listPage, entries: [{ ...file, path: "vendor/a.ts" }] },
      { ...listPage, entries: [{ ...file, path: "src/../a.ts" }] },
      { ...listPage, entries: [{ ...file, path: "/src/a.ts" }] },
      { ...listPage, entries: [{ ...file, path: "C:/src/a.ts" }] },
      { ...listPage, entries: [{ ...file, name: "a/b.ts" }] },
      { ...listPage, entries: [{ ...file, sizeBytes: null }] },
      { ...listPage, entries: [{ ...file, type: "directory" }] },
      { ...listPage, entries: [{ ...file, mode: 0o644 }] },
      {
        ...listPage,
        entries: [
          { ...file, name: "x".repeat(NATIVE_PLUGIN_WORKSPACE_FILES_LIMITS.maxPathChars + 1) },
        ],
      },
    ];
    for (const page of invalid) {
      expect(zcodeNativePluginWorkspaceFilesResultSchema.safeParse(result(page)).success).toBe(
        false,
      );
    }
    // 根目录列举页的 path 是空串，条目就是一级名称。
    expect(
      zcodeNativePluginWorkspaceFilesResultSchema.safeParse(
        result({ ...listPage, path: "", entries: [{ ...file, path: "a.ts" }] }),
      ).success,
    ).toBe(true);
    expect(
      zcodeNativePluginWorkspaceFilesResultSchema.safeParse(
        result({ ...listPage, entries: [], truncated: true, nextCursor: "c1" }),
      ).success,
    ).toBe(true);
  });

  it("keeps ranges on complete delivered bytes and never past the end", () => {
    const oversized = "x".repeat(NATIVE_PLUGIN_WORKSPACE_FILES_LIMITS.maxRangeBytes + 1);
    const invalid: unknown[] = [
      { ...range, text: "let" },
      { ...range, bytes: range.bytes - 1 },
      { ...range, bytes: -1 },
      { ...range, offset: -1 },
      { ...range, totalBytes: -1 },
      { ...range, path: "../outside.ts" },
      { ...range, path: "/workspace/project/src/index.ts" },
      { ...range, path: "" },
      // binary 不交付正文，但 bytes 仍然可以大于 0。
      { ...range, binary: true },
      { ...range, text: oversized, bytes: NATIVE_PLUGIN_WORKSPACE_FILES_LIMITS.maxRangeBytes + 1 },
      // 交付字节不能落到 EOF 之外。
      { ...range, offset: 18, totalBytes: 20, nextOffset: 24 },
      // nextOffset 必须紧接着交付的字节，或者在没有交付时缺席。
      { ...range, nextOffset: 11 },
      { ...range, nextOffset: null },
      { ...range, truncated: false, nextOffset: 10 },
      { ...range, truncated: true, bytes: 0, text: "", nextOffset: 4 },
      { ...range, kind: "chunk" },
      { ...range, absolutePath: "/workspace/project/src/index.ts" },
      { ...range, mode: 0o644 },
    ];
    for (const candidate of invalid) {
      expect(zcodeNativePluginWorkspaceFilesResultSchema.safeParse(result(candidate)).success).toBe(
        false,
      );
    }
    expect(
      zcodeNativePluginWorkspaceFilesResultSchema.safeParse(
        result({ ...range, binary: true, text: "", bytes: 6 }),
      ).success,
    ).toBe(true);
    expect(
      zcodeNativePluginWorkspaceFilesResultSchema.safeParse(
        result({ ...range, offset: 40, text: "", bytes: 0, truncated: false, nextOffset: null }),
      ).success,
    ).toBe(true);
    expect(
      zcodeNativePluginWorkspaceFilesResultSchema.safeParse(
        result({ ...range, offset: 8, text: "world", bytes: 5, totalBytes: 20, nextOffset: 13 }),
      ).success,
    ).toBe(true);
  });

  it("keeps the wire bounds on the same numbers as the adapter", () => {
    expect(NATIVE_PLUGIN_WORKSPACE_FILES_LIMITS).toEqual({
      maxPathChars: 400,
      maxQueryChars: 200,
      maxListEntries: 200,
      maxSearchResults: 100,
      maxScanEntries: 1_000,
      maxSearchMatches: 1_000,
      maxDepth: 16,
      maxRangeBytes: 65_536,
      defaultRangeBytes: 4_096,
      minRangeBytes: 4,
      maxCursorChars: 512,
    });
    expect(NATIVE_PLUGIN_WORKSPACE_FILES_ERROR_CODES).toEqual([
      "invalid_request",
      "invalid_path",
      "cursor_invalid",
      "not_found",
      "not_directory",
      "symlink",
      "not_regular_file",
      "path_changed",
      "outside_workspace",
      "unreadable",
    ]);
  });
});
