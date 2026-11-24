import type { PluginUiContribution } from "../contract.js";
import { PLUGIN_UI_KIND, type PluginUiRendererKind } from "./catalog.js";
import type { PluginUiRendererDeclaration } from "./wire.js";

/** 宿主侧协商输入：版本与渲染器都由宿主声明，不由清单自报。 */
export interface PluginUiHostSupport {
  /** 宿主支持的 `kind: "ui"` 版本。 */
  kindVersion: number;
  /** 宿主当前实际实现的渲染器。task 2.x 之前应为空数组。 */
  renderers: readonly PluginUiRendererKind[];
}

export type PluginUiResolutionReason =
  | "unsupported_version"
  | "unsupported_renderer"
  | "missing_fallback";

/**
 * 语义：优先主声明；版本或渲染器没有交集时只用插件显式声明的降级项；
 * 两者都不满足时返回 `unsupported`，不自行猜一个界面。
 */
export type PluginUiResolution =
  | { status: "ready"; declaration: PluginUiRendererDeclaration }
  | {
      status: "fallback";
      declaration: PluginUiRendererDeclaration;
      reason: "unsupported_version" | "unsupported_renderer";
    }
  | { status: "unsupported"; reason: PluginUiResolutionReason; message: string };

export function resolvePluginUiContribution(input: {
  contribution: PluginUiContribution;
  host: PluginUiHostSupport;
}): PluginUiResolution {
  const { contribution, host } = input;
  const versionSupported = contribution.version <= host.kindVersion;
  const primary = contribution.primary;
  const primarySupported =
    versionSupported && primary !== undefined && host.renderers.includes(primary.renderer);
  if (primarySupported) return { declaration: primary, status: "ready" };

  const fallback = contribution.fallback;
  if (fallback && host.renderers.includes(fallback.renderer)) {
    return {
      declaration: fallback,
      reason: versionSupported ? "unsupported_renderer" : "unsupported_version",
      status: "fallback",
    };
  }

  // 有降级项但双方渲染器仍无交集：区别「没声明降级」和「降级也跑不了」。
  const reason: PluginUiResolutionReason = fallback
    ? "missing_fallback"
    : versionSupported
      ? primary === undefined
        ? "unsupported_version"
        : "unsupported_renderer"
      : "unsupported_version";
  return {
    message: unsupportedMessage({ contribution, host, reason }),
    reason,
    status: "unsupported",
  };
}

function unsupportedMessage(input: {
  contribution: PluginUiContribution;
  host: PluginUiHostSupport;
  reason: PluginUiResolutionReason;
}): string {
  const head = `${PLUGIN_UI_KIND} "${input.contribution.id}" in slot "${input.contribution.slot}"`;
  switch (input.reason) {
    case "unsupported_version":
      return `${head} needs version ${input.contribution.version}; host supports up to ${input.host.kindVersion} and no explicit fallback is usable`;
    case "unsupported_renderer":
      return `${head} needs renderer ${input.contribution.primary?.renderer ?? "unknown"}; host supports [${input.host.renderers.join(", ")}] and no explicit fallback is usable`;
    case "missing_fallback":
      return `${head} has no usable fallback for host renderers [${input.host.renderers.join(", ")}]`;
  }
}
