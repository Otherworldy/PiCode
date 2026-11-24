import { z } from "zod";

/**
 * 私有 stdio 帧 `nativePlugin/readWorkspaceFiles`（OpenSpec `add-native-plugin-platform` 4.3）。
 *
 * 帧只承载两件事：CLI 绑定当前工作区的 identity/path，以及原样的插件载荷。工作区字段只用于与
 * Host 已连接客户端的工作区比对——读取目标始终取 Host 侧的托管工作区，插件既不能指定也不能
 * 覆盖；载荷里没有工作区、命令或写操作字段（白名单在宿主适配器的 `parseReadRequest`）。
 *
 * 结果只有三种：`unavailable`（没读到）、`failed`（稳定错误码）、或一次**有界**视图（页 / 文本
 * 范围）。视图里没有绝对路径、没有工作区 key、没有文件系统错误原文。
 */

/**
 * 与宿主适配器 `PLUGIN_WORKSPACE_FILES_READ_LIMITS` 同口径的 wire 上限。
 *
 * 数值权威仍在上限常量（宿主交付前用适配器复核并截断）；这里只是同一组数字的帧边界镜像，
 * `packages/services/src/picode-agent/nativePluginWorkspaceFiles.test.ts` 守住两边一致。
 */
export const NATIVE_PLUGIN_WORKSPACE_FILES_LIMITS = {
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
} as const;

/** 适配器交付过的全部失败码；帧上只回码，不回文案。 */
export const NATIVE_PLUGIN_WORKSPACE_FILES_ERROR_CODES = [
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
] as const;

export const zcodeNativePluginWorkspaceFilesErrorCodeSchema = z.enum(
  NATIVE_PLUGIN_WORKSPACE_FILES_ERROR_CODES,
);

export type ZCodeNativePluginWorkspaceFilesErrorCode = z.infer<
  typeof zcodeNativePluginWorkspaceFilesErrorCodeSchema
>;

/** 控制字符按码位判断：与适配器的 `containsControlCharacters` 同一口径。 */
function containsControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/**
 * 工作区相对 POSIX 路径：与适配器的 `parseWorkspaceRelativePath` 同口径。
 * 根（`""`）只在列举页的 `path` 出现；条目与范围路径必须非空。
 */
function isWorkspaceRelativePath(value: string, allowRoot: boolean): boolean {
  if (value === "") return allowRoot;
  if (value.length > NATIVE_PLUGIN_WORKSPACE_FILES_LIMITS.maxPathChars) return false;
  if (value.trim() !== value) return false;
  if (value.includes("\\") || value.includes(":")) return false;
  if (containsControlCharacters(value)) return false;
  if (value.startsWith("/") || value.endsWith("/")) return false;
  const segments = value.split("/");
  if (segments.length > NATIVE_PLUGIN_WORKSPACE_FILES_LIMITS.maxDepth) return false;
  return segments.every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

function isPortableEntryName(value: string): boolean {
  if (value.length === 0 || value.length > NATIVE_PLUGIN_WORKSPACE_FILES_LIMITS.maxPathChars) {
    return false;
  }
  if (value === "." || value === "..") return false;
  if (value.trim() !== value) return false;
  if (value.includes("/") || value.includes("\\") || value.includes(":")) return false;
  return !containsControlCharacters(value);
}

const workspaceRelativePathSchema = z
  .string()
  .refine((value) => isWorkspaceRelativePath(value, false), {
    message: "must be a workspace-relative POSIX path",
  });

const workspaceRelativeDirectorySchema = z
  .string()
  .refine((value) => isWorkspaceRelativePath(value, true), {
    message: "must be a workspace-relative POSIX directory",
  });

const entryNameSchema = z
  .string()
  .refine((value) => isPortableEntryName(value), { message: "must be a portable entry name" });

/** 搜索查询串：非空、有界、无首尾空白与控制字符。 */
const searchQuerySchema = z
  .string()
  .min(1)
  .max(NATIVE_PLUGIN_WORKSPACE_FILES_LIMITS.maxQueryChars)
  .refine((value) => value.trim() === value && !containsControlCharacters(value), {
    message: "must be a bounded search query",
  });

const boundedCountSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const zcodeNativePluginWorkspaceFilesEntrySchema = z
  .strictObject({
    path: workspaceRelativePathSchema,
    name: entryNameSchema,
    type: z.enum(["file", "directory"]),
    sizeBytes: boundedCountSchema.nullable(),
  })
  // 目录没有大小语义：null 恰好对应目录，文件必须有大小。
  .refine(
    (entry) => (entry.type === "directory" ? entry.sizeBytes === null : entry.sizeBytes !== null),
    { message: "sizeBytes must be null exactly for directories", path: ["sizeBytes"] },
  );

export type ZCodeNativePluginWorkspaceFilesEntry = z.infer<
  typeof zcodeNativePluginWorkspaceFilesEntrySchema
>;

export const zcodeNativePluginWorkspaceFilesPageSchema = z
  .strictObject({
    kind: z.enum(["list", "search"]),
    /** 列举页是被列举目录（根为 ""）；搜索页为 null。 */
    path: workspaceRelativeDirectorySchema.nullable(),
    /** 搜索页回显查询串；列举页为 null。 */
    query: searchQuerySchema.nullable(),
    entries: z
      .array(zcodeNativePluginWorkspaceFilesEntrySchema)
      .max(NATIVE_PLUGIN_WORKSPACE_FILES_LIMITS.maxListEntries),
    scanned: z.number().int().min(0).max(NATIVE_PLUGIN_WORKSPACE_FILES_LIMITS.maxScanEntries),
    truncated: z.boolean(),
    nextCursor: z
      .string()
      .min(1)
      .max(NATIVE_PLUGIN_WORKSPACE_FILES_LIMITS.maxCursorChars)
      .nullable(),
  })
  .superRefine((page, context) => {
    const maxEntries =
      page.kind === "list"
        ? NATIVE_PLUGIN_WORKSPACE_FILES_LIMITS.maxListEntries
        : NATIVE_PLUGIN_WORKSPACE_FILES_LIMITS.maxSearchResults;
    if (page.entries.length > maxEntries) {
      context.addIssue({ code: "custom", message: "too many entries", path: ["entries"] });
    }
    if (page.kind === "list") {
      if (page.path === null) {
        context.addIssue({
          code: "custom",
          message: "list pages need a directory",
          path: ["path"],
        });
        return;
      }
      if (page.query !== null) {
        context.addIssue({ code: "custom", message: "list pages carry no query", path: ["query"] });
        return;
      }
      // 列举页的条目必须就在被列举目录下，否则这条路径无法被同一适配器再次读到。
      for (const entry of page.entries) {
        const expected = page.path === "" ? entry.name : `${page.path}/${entry.name}`;
        if (entry.path !== expected) {
          context.addIssue({
            code: "custom",
            message: "listed entries must live under the listed directory",
            path: ["entries"],
          });
          return;
        }
      }
      return;
    }
    if (page.path !== null) {
      context.addIssue({
        code: "custom",
        message: "search pages carry no directory",
        path: ["path"],
      });
    }
    if (page.query === null) {
      context.addIssue({ code: "custom", message: "search pages need a query", path: ["query"] });
    }
  });

export type ZCodeNativePluginWorkspaceFilesPage = z.infer<
  typeof zcodeNativePluginWorkspaceFilesPageSchema
>;

export const zcodeNativePluginWorkspaceFilesRangeSchema = z
  .strictObject({
    kind: z.literal("range"),
    path: workspaceRelativePathSchema,
    offset: boundedCountSchema,
    text: z.string(),
    bytes: z.number().int().min(0).max(NATIVE_PLUGIN_WORKSPACE_FILES_LIMITS.maxRangeBytes),
    totalBytes: boundedCountSchema,
    truncated: z.boolean(),
    nextOffset: boundedCountSchema.nullable(),
    binary: z.boolean(),
  })
  .superRefine((range, context) => {
    // binary 时正文不交付，但 bytes 仍是这次读到的字节数，所以只在文本交付时要求自洽。
    if (range.binary) {
      if (range.text !== "") {
        context.addIssue({
          code: "custom",
          message: "binary ranges must not deliver text",
          path: ["text"],
        });
      }
    } else if (new TextEncoder().encode(range.text).length !== range.bytes) {
      context.addIssue({
        code: "custom",
        message: "bytes must match the delivered text",
        path: ["bytes"],
      });
    }
    // 起点可以越过 EOF（空片段），但交付的字节永远不许落到文件末尾之外。
    if (range.bytes > 0 && range.offset + range.bytes > range.totalBytes) {
      context.addIssue({
        code: "custom",
        message: "range must not read past the end of the file",
        path: ["bytes"],
      });
    }
    // nextOffset 只指向本次交付之后；没有交付字节时不能编造继续点。
    const expectedNextOffset =
      range.truncated && range.bytes > 0 ? range.offset + range.bytes : null;
    if (range.nextOffset !== expectedNextOffset) {
      context.addIssue({
        code: "custom",
        message: "nextOffset must continue right after the delivered bytes",
        path: ["nextOffset"],
      });
    }
  });

export type ZCodeNativePluginWorkspaceFilesRange = z.infer<
  typeof zcodeNativePluginWorkspaceFilesRangeSchema
>;

/** 一次读取只交付一页或一段文本范围。 */
export const zcodeNativePluginWorkspaceFilesViewSchema = z.union([
  zcodeNativePluginWorkspaceFilesPageSchema,
  zcodeNativePluginWorkspaceFilesRangeSchema,
]);

export type ZCodeNativePluginWorkspaceFilesView = z.infer<
  typeof zcodeNativePluginWorkspaceFilesViewSchema
>;

/**
 * 请求帧：CLI 绑定工作区 + 原样插件载荷。`input` 是不透明载荷——字段白名单属于宿主适配器，
 * 这里不复制它的规则。工作区块只用于比对，Host 不拿它寻址。
 */
export const zcodeNativePluginWorkspaceFilesParamsSchema = z.strictObject({
  workspace: z.strictObject({
    workspacePath: z.string().trim().min(1),
    workspaceIdentity: z.string().trim().min(1).optional(),
  }),
  input: z.unknown(),
});

export type ZCodeNativePluginWorkspaceFilesParams = z.infer<
  typeof zcodeNativePluginWorkspaceFilesParamsSchema
>;

/** 响应帧：有界视图、稳定错误码或不可用；不回传校验细节、路径或异常文本。 */
export const zcodeNativePluginWorkspaceFilesResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("available"),
    view: zcodeNativePluginWorkspaceFilesViewSchema,
  }),
  z.strictObject({
    status: z.literal("failed"),
    code: zcodeNativePluginWorkspaceFilesErrorCodeSchema,
  }),
  z.strictObject({ status: z.literal("unavailable") }),
]);

export type ZCodeNativePluginWorkspaceFilesResult = z.infer<
  typeof zcodeNativePluginWorkspaceFilesResultSchema
>;
