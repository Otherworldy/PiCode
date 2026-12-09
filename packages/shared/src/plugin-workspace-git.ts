import { z } from "zod";

/**
 * 私有 stdio 帧 `nativePlugin/readWorkspaceGit`（OpenSpec `add-native-plugin-platform` 4.3）。
 *
 * 帧只承载两件事：CLI 绑定当前工作区的 identity/path，以及原样的 Git 选择器。工作区字段只用于
 * 与 Host 已连接客户端的工作区比对——读取目标始终取 Host 侧的托管工作区，插件既不能指定也不能
 * 覆盖；选择器里没有工作区、命令、ref/rev 字段（白名单在作者 SDK 的 `parsePluginGitReadRequest`）。
 *
 * 结果只有两种：`unavailable`，或一次**有界**投影。投影字段是公开 DTO，没有原始 git 输出、
 * 绝对路径、`repoRoot` 或整文件正文。
 */

/**
 * 与作者 SDK `PLUGIN_GIT_READ_LIMITS` 同口径的 wire 上限。
 *
 * 作者侧与 Host 侧仍以 SDK 常量为准（Host 交付前用 `boundPluginGitStatusSummary` /
 * `boundPluginGitDiffSummary` 复核并截断）；这里只是同一组数字的帧边界镜像，
 * `packages/services/src/picode-agent/nativePluginWorkspaceGit.test.ts` 守住两边一致。
 */
export const NATIVE_PLUGIN_WORKSPACE_GIT_LIMITS = {
  maxPathChars: 400,
  maxStatusChanges: 200,
  maxLabelChars: 200,
  maxCommitDistance: 1_000_000,
  maxPatchBytes: 65_536,
  maxDiffSummaryChars: 500,
} as const;

const CONTROL_CHARS_PATTERN = /[\u0000-\u001f\u007f-\u009f]/u;
const DRIVE_PREFIX_PATTERN = /^[A-Za-z]:/u;
/** ref/rev 与 reflog 形态在条目路径里可能合法，但作为选择器只有一种解释。 */
const REF_LIKE_SELECTOR_PATTERN = /(\.\.|[\^~]|@\{)/u;

const boundedCountSchema = z
  .number()
  .int()
  .min(0)
  .max(NATIVE_PLUGIN_WORKSPACE_GIT_LIMITS.maxCommitDistance);

/** 条目路径：只做包含性检查，合法文件名里的 `..`、`~`、`:` 字符保留。 */
const workspaceRelativePathSchema = z
  .string()
  .min(1)
  .max(NATIVE_PLUGIN_WORKSPACE_GIT_LIMITS.maxPathChars)
  .refine(
    (value) =>
      value.trim() === value &&
      !value.includes("\\") &&
      !CONTROL_CHARS_PATTERN.test(value) &&
      !DRIVE_PREFIX_PATTERN.test(value) &&
      !value.startsWith("/") &&
      !value.startsWith("-") &&
      !value.endsWith("/") &&
      value
        .split("/")
        .every((segment) => segment !== "" && segment !== "." && segment !== ".."),
    { message: "must be a workspace-relative POSIX path" },
  );

/** 选择器路径：在包含性之上再拒绝选项形态与 ref/rev 形态。 */
const selectorPathSchema = workspaceRelativePathSchema.refine(
  (value) => !value.startsWith(":") && !REF_LIKE_SELECTOR_PATTERN.test(value),
  { message: "must be a workspace-relative path selector" },
);

function isBoundedLabel(value: string, maxChars: number): boolean {
  return value.length > 0 && value.length <= maxChars && value.trim() === value &&
    !CONTROL_CHARS_PATTERN.test(value);
}

const branchLabelSchema = z
  .string()
  .refine((value) => isBoundedLabel(value, NATIVE_PLUGIN_WORKSPACE_GIT_LIMITS.maxLabelChars), {
    message: "must be a bounded non-empty label",
  })
  .nullable();

const diffSummaryTextSchema = z
  .string()
  .refine(
    (value) => isBoundedLabel(value, NATIVE_PLUGIN_WORKSPACE_GIT_LIMITS.maxDiffSummaryChars),
    { message: "must be a bounded non-empty text" },
  )
  .nullable();

const pluginGitChangeTotalsSchema = z.strictObject({
  changed: boundedCountSchema,
  staged: boundedCountSchema,
  unstaged: boundedCountSchema,
  untracked: boundedCountSchema,
  conflicted: boundedCountSchema,
});

const pluginGitChangeSummarySchema = z.strictObject({
  path: workspaceRelativePathSchema,
  kind: z.enum(["modified", "added", "deleted", "renamed"]),
  section: z.enum(["staged", "unstaged", "untracked", "conflicted"]),
  added: boundedCountSchema,
  removed: boundedCountSchema,
});

export const zcodeNativePluginWorkspaceGitStatusSummarySchema = z
  .strictObject({
    repository: z.enum(["available", "unavailable"]),
    headRefType: z.enum(["branch", "detached"]),
    branchName: branchLabelSchema,
    trackingBranchName: branchLabelSchema,
    ahead: boundedCountSchema,
    behind: boundedCountSchema,
    dirty: z.boolean(),
    totals: pluginGitChangeTotalsSchema,
    changes: z
      .array(pluginGitChangeSummarySchema)
      .max(NATIVE_PLUGIN_WORKSPACE_GIT_LIMITS.maxStatusChanges),
    truncated: z.boolean(),
  })
  // 截断只作用于 changes；totals 是完整计数，两者不自洽就是宿主映射 bug。
  .refine(
    (summary) =>
      summary.truncated
        ? summary.totals.changed >= summary.changes.length
        : summary.totals.changed === summary.changes.length,
    { message: "totals.changed must agree with the delivered changes", path: ["totals", "changed"] },
  );

export const zcodeNativePluginWorkspaceGitDiffSummarySchema = z
  .strictObject({
    path: selectorPathSchema,
    staged: z.boolean(),
    availability: z.enum(["patch", "binary", "truncated", "unavailable"]),
    patch: z.string().nullable(),
    patchBytes: boundedCountSchema,
    added: boundedCountSchema,
    removed: boundedCountSchema,
    summary: diffSummaryTextSchema,
  })
  .superRefine((diff, context) => {
    if (diff.patch === null) {
      if (diff.patchBytes !== 0) {
        context.addIssue({
          code: "custom",
          message: "patchBytes must be 0 when no patch is delivered",
          path: ["patchBytes"],
        });
      }
      if (diff.availability === "patch") {
        context.addIssue({
          code: "custom",
          message: "availability patch requires a patch",
          path: ["availability"],
        });
      }
      return;
    }
    // 补丁按字节有界：交付的永远是截断后的前缀，长度以实际字节数为准。
    const bytes = new TextEncoder().encode(diff.patch).length;
    if (bytes > NATIVE_PLUGIN_WORKSPACE_GIT_LIMITS.maxPatchBytes) {
      context.addIssue({
        code: "custom",
        message: "patch exceeds the byte budget",
        path: ["patch"],
      });
    }
    if (bytes !== diff.patchBytes) {
      context.addIssue({
        code: "custom",
        message: "patchBytes must match the delivered patch",
        path: ["patchBytes"],
      });
    }
    if (diff.availability === "binary" || diff.availability === "unavailable") {
      context.addIssue({
        code: "custom",
        message: "binary and unavailable diffs cannot carry a patch",
        path: ["availability"],
      });
    }
  });

export type ZCodeNativePluginWorkspaceGitStatusSummary = z.infer<
  typeof zcodeNativePluginWorkspaceGitStatusSummarySchema
>;
export type ZCodeNativePluginWorkspaceGitDiffSummary = z.infer<
  typeof zcodeNativePluginWorkspaceGitDiffSummarySchema
>;

/** 一次读取只交付一个视图：状态摘要或单文件差异，没有批量与跨分支比较。 */
const fullOid=z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u);
export const pluginGitHeadSchema=z.discriminatedUnion("state",[
 z.strictObject({view:z.literal("head"),state:z.literal("branch"),branch:branchLabelSchema.unwrap(),oid:fullOid}),
 z.strictObject({view:z.literal("head"),state:z.literal("detached"),oid:fullOid}),
 z.strictObject({view:z.literal("head"),state:z.literal("unborn"),branch:branchLabelSchema.unwrap()}),
 z.strictObject({view:z.literal("head"),state:z.literal("unavailable")}),
]);
export type PluginGitHead=z.infer<typeof pluginGitHeadSchema>;
export const zcodeNativePluginWorkspaceGitProjectionSchema = z.union([pluginGitHeadSchema,
  z.strictObject({
    view: z.literal("status"),
    summary: zcodeNativePluginWorkspaceGitStatusSummarySchema,
  }),
  z.strictObject({ view: z.literal("diff"), diff: zcodeNativePluginWorkspaceGitDiffSummarySchema }),
]);

export type ZCodeNativePluginWorkspaceGitProjection = z.infer<
  typeof zcodeNativePluginWorkspaceGitProjectionSchema
>;

/**
 * 请求帧：CLI 绑定工作区 + 原样选择器。`input` 是不透明载荷——字段白名单属于作者 SDK，
 * 宿主在读取前用同一个解析器复核，这里不复制它的规则。
 */
export const zcodeNativePluginWorkspaceGitParamsSchema = z.strictObject({
  workspace: z.strictObject({
    workspacePath: z.string().trim().min(1),
    workspaceIdentity: z.string().trim().min(1).optional(),
  }),
  input: z.unknown(),
});

export type ZCodeNativePluginWorkspaceGitParams = z.infer<
  typeof zcodeNativePluginWorkspaceGitParamsSchema
>;

/** 响应帧：只回答有界投影或不可用，不回传校验细节、异常文本或失败分类。 */
export const zcodeNativePluginWorkspaceGitResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("available"),
    result: zcodeNativePluginWorkspaceGitProjectionSchema,
  }),
  z.strictObject({ status: z.literal("unavailable") }),
]);

export type ZCodeNativePluginWorkspaceGitResult = z.infer<
  typeof zcodeNativePluginWorkspaceGitResultSchema
>;
/** Host-private evidence, exact workspace binding; no access to repository or task data. */
export const pluginDomainRoutesParams=z.strictObject({filesChanged:z.literal(true).optional(),workspace:zcodeNativePluginWorkspaceGitParamsSchema.shape.workspace});
export const pluginDomainRoutesResult=z.strictObject({head:z.boolean(),automation:z.boolean(),filesChanged:z.literal(true).optional()});
