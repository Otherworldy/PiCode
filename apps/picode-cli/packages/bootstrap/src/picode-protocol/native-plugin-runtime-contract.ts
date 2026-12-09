import { createConfig, resolvePath } from "@picode/adapters/config";
import { normalizePluginAssetPath } from "@picode/adapters/plugins";
import {
  getPluginUiSlot,
  isPluginUiContribution,
  PLUGIN_UI_KIND_VERSION,
  resolvePluginUiContribution,
  type PluginContribution,
} from "@picode/contracts";
import type { PluginInstallView } from "@picode/adapters/plugins";
import type { NativePluginBinding, NativePluginScope } from "@picode/pi-host";
import { getCliStorageRoot, getPluginStorageRoot } from "../app/paths.js";

/**
 * 运行时授权装配的入参、错误码与「声明的面板作用域」纯函数。
 *
 * 这里只有类型与纯计算：不读盘、不持有状态。资源路径的最终裁决在
 * `native-plugin-runtime-authority.ts`（视图快照）与安装视图自身（sha256）之间分工：
 * 本文件只回答「这个相对路径是否落在声明的面板入口作用域内」。
 */

export type NativePluginRuntimeErrorCode =
  | "plugin_runtime_unavailable"
  | "plugin_runtime_surface_unknown"
  | "plugin_runtime_asset_out_of_surface"
  | "plugin_runtime_stale_attachment";

export type NativePluginRuntimeError = Error & { code: NativePluginRuntimeErrorCode };

export interface NativePluginRuntimeAuthorityOptions {
  workspacePrepared?:(workspace:{workspaceKey:string;workspacePath:string})=>void;
  /** Host 插件存储根：授权库存、安装记录与私有安装视图都在这份根下。 */
  storageRoot: string;
  env?: NodeJS.ProcessEnv;
  logger?: import("@picode/contracts").Logger;
}

export interface NativePluginRuntimeSessionInput {
  sessionId: string;
  /** `workspaceIdentity?.trim() || workspacePath`，由 Host 派生。 */
  workspaceKey: string;
  workspacePath: string;
  /** `open` 是首次打开，`reload` 是同一会话的资源重载（换代租约）。 */
  reason: "open" | "reload";
}

export interface NativePluginRuntimeAssetRequest {
  /** Host 装配阶段签发的绑定；没有绑定就没有资源读取。 */
  binding: NativePluginBinding;
  /** 清单里声明的 `kind: "ui"` 条目 id。 */
  contributionId: string;
  /** 包内相对路径：必须等于声明的页面入口或落在该入口所在目录内。 */
  relativePath: string;
  /** 请求作用域，给了就必须逐字段等于绑定作用域。 */
  scope?: NativePluginScope;
  signal?: AbortSignal;
  /** Host 解析器可收紧单次读取预算；不来自插件请求。 */
  maxBytes?: number;
}

export interface NativePluginRuntimeGeneration {
  copyId: string;
  installDigest: string;
  installIdentity: string;
  viewId: string;
}

export interface NativePluginRuntimeGenerationLease extends NativePluginRuntimeGeneration {
  contributions: PluginContribution[];
  view: PluginInstallView;
}

export function runtimeError(
  code: NativePluginRuntimeErrorCode,
  message: string,
): NativePluginRuntimeError {
  return Object.assign(new Error(message), { code });
}

/** 目标 Host 的插件存储根：与 `plugins.ts` 命令处理器同一推导，避免两份布局漂移。 */
export function resolveHostPluginStorageRoot(input: {
  env?: NodeJS.ProcessEnv;
  workingDirectory?: string;
}): string {
  const configResult = createConfig({
    env: input.env,
    workingDirectory: input.workingDirectory ?? process.cwd(),
  });
  return getPluginStorageRoot(getCliStorageRoot(resolvePath(configResult.config.storage.dir)));
}

/**
 * 声明的页面入口：`primary` 优先，版本/渲染器不受支持时用显式 `fallback`。
 * 返回的路径是清单声明的相对路径，不参与任何读盘。
 */
export function resolveSurfaceEntry(
  contributions: readonly PluginContribution[],
  contributionId: string,
): string | undefined {
  const contribution = contributions.find(
    (item) => item.id === contributionId && isPluginUiContribution(item),
  );
  if (!contribution || !isPluginUiContribution(contribution)) return undefined;
  const slot = getPluginUiSlot(contribution.slot);
  if (!slot) return undefined;
  const resolution = resolvePluginUiContribution({
    contribution,
    host: { kindVersion: PLUGIN_UI_KIND_VERSION, renderers: slot.renderers },
  });
  if (resolution.status === "unsupported" || resolution.declaration.renderer !== "page") {
    return undefined;
  }
  return resolution.declaration.page.entry;
}

/**
 * 资源必须落在声明的面板作用域内：等于页面入口，或在该入口所在目录下。
 * 入口在包根（`index.html`）时整个包都是它的作用域，其余路径仍受安装视图快照约束。
 */
export function isInsideSurface(entry: string, relativePath: string): boolean {
  if (relativePath === entry) return true;
  const slash = entry.lastIndexOf("/");
  const directory = slash > 0 ? entry.slice(0, slash) : "";
  return directory.length > 0 ? relativePath.startsWith(`${directory}/`) : true;
}

/**
 * 页面资源的唯一读取路径判定：归一成包内相对路径，再收敛到声明的面板入口。
 * 未声明的面板与越界路径都不读盘，直接给受控错误码。
 */
export function resolveSurfaceAssetPath(input: {
  contributions: readonly PluginContribution[];
  contributionId: string;
  relativePath: string;
}): string {
  const entry = resolveSurfaceEntry(input.contributions, input.contributionId);
  if (!entry) {
    throw runtimeError(
      "plugin_runtime_surface_unknown",
      `Plugin surface is not declared: ${input.contributionId}`,
    );
  }
  const normalized = normalizePluginAssetPath(input.relativePath);
  if (!normalized || !isInsideSurface(entry, normalized)) {
    throw runtimeError(
      "plugin_runtime_asset_out_of_surface",
      `Plugin asset is outside its declared surface: ${input.relativePath}`,
    );
  }
  return normalized;
}
