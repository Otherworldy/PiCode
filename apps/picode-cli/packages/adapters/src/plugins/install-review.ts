import { readFile } from "node:fs/promises";
import {
  contributionKinds,
  parsePluginContributions,
  PLUGIN_CONTRIBUTION_HOST_READY,
  type PluginContributionKind,
} from "@picode/contracts";
import { findPluginManifestPath, isRecord } from "./helpers.js";
import { computePluginInstallDigestAsync } from "./install-digest.js";

/**
 * 安装权限确认的预览摘要：宿主在提交安装前按候选安装树算出的身份。
 * 提交时只核对 `pluginId` 与 `installDigest`；能力列表只用于展示与后续授权。
 */
export interface PluginInstallReview {
  pluginId: string;
  /** 规范化安装树 sha256（小写十六进制）。 */
  installDigest: string;
  capabilities: PluginContributionKind[];
  unsupportedCapabilities?: PluginContributionKind[];
  /** 来源是否允许申请宿主能力；不可授权时仍可「仅安装」。 */
  canAuthorize: boolean;
}

export const PLUGIN_INSTALL_REVIEW_MISMATCH_CODE = "plugin_install_review_mismatch";

/** 预览内容与用户确认的不再一致（包内容变化或依赖闭包变化），必须重新审阅。 */
export class PluginInstallReviewMismatchError extends Error {
  readonly code = PLUGIN_INSTALL_REVIEW_MISMATCH_CODE;

  constructor(message: string) {
    super(message);
    this.name = "PluginInstallReviewMismatchError";
  }
}

/**
 * 按候选安装树生成预览：只读清单与目录内容，不写入安装记录、启用状态或授权。
 * 能力声明复用运行时同一份 `contributions` 解析器，避免预览与装配口径分叉。
 */
export async function reviewPluginInstallTree(input: {
  canAuthorize: boolean;
  pluginId: string;
  rootPath: string;
}): Promise<PluginInstallReview> {
  const installDigest = await computePluginInstallDigestAsync(input.rootPath);
  const capabilities = await readDeclaredCapabilityKinds(input.rootPath);
  const unsupportedCapabilities = capabilities.filter(
    (kind) => !PLUGIN_CONTRIBUTION_HOST_READY.has(kind),
  );
  return {
    pluginId: input.pluginId,
    installDigest,
    capabilities,
    ...(unsupportedCapabilities.length ? { unsupportedCapabilities } : {}),
    canAuthorize: input.canAuthorize,
  };
}

async function readDeclaredCapabilityKinds(rootPath: string): Promise<PluginContributionKind[]> {
  const manifestPath = findPluginManifestPath(rootPath);
  if (!manifestPath) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(manifestPath, "utf8")) as unknown;
  } catch {
    // 预览不承担清单校验失败的报告职责：读不出来就按没有能力声明处理。
    return [];
  }
  if (!isRecord(parsed)) return [];
  return contributionKinds(parsePluginContributions({ raw: parsed.contributions }).contributions);
}

/** 提交前的依赖闭包核对：成员集合必须与预览一致，缺失/新增都算漂移。 */
export function assertPluginInstallReviewClosure(input: {
  expected: readonly PluginInstallReview[];
  pluginIds: readonly string[];
}): void {
  const expectedIds = new Set(input.expected.map((review) => review.pluginId));
  const actualIds = new Set(input.pluginIds);
  if (expectedIds.size !== input.expected.length) {
    throw new PluginInstallReviewMismatchError("Install review lists a plugin more than once");
  }
  if (expectedIds.size !== actualIds.size) {
    throw new PluginInstallReviewMismatchError(
      `Install closure changed since review: expected [${[...expectedIds].join(", ")}], received [${[...actualIds].join(", ")}]`,
    );
  }
  for (const pluginId of actualIds) {
    if (!expectedIds.has(pluginId)) {
      throw new PluginInstallReviewMismatchError(
        `Install closure changed since review: unexpected plugin ${pluginId}`,
      );
    }
  }
}

/** 提交前的逐包摘要核对：内容变化时拒绝旧确认，由用户重新审阅。 */
export function assertPluginInstallReviewDigest(input: {
  expected: readonly PluginInstallReview[];
  installDigest: string;
  pluginId: string;
}): void {
  const reviewed = input.expected.find((review) => review.pluginId === input.pluginId);
  if (!reviewed) {
    throw new PluginInstallReviewMismatchError(
      `Install review is missing plugin ${input.pluginId}`,
    );
  }
  if (reviewed.installDigest !== input.installDigest) {
    throw new PluginInstallReviewMismatchError(
      `Plugin content changed since review: ${input.pluginId}`,
    );
  }
}

/** 闭包与逐包摘要一起核对（用于先预览再提交的路径，例如内置插件恢复）。 */
export function assertPluginInstallReviewsMatch(input: {
  actual: readonly Pick<PluginInstallReview, "installDigest" | "pluginId">[];
  expected: readonly PluginInstallReview[];
}): void {
  assertPluginInstallReviewClosure({
    expected: input.expected,
    pluginIds: input.actual.map((review) => review.pluginId),
  });
  for (const review of input.actual) {
    assertPluginInstallReviewDigest({
      expected: input.expected,
      installDigest: review.installDigest,
      pluginId: review.pluginId,
    });
  }
}
