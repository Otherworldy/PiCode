import type { ZCodeNativePluginPageControlResult } from "@picode/shared";
import {
  NATIVE_PLUGIN_PAGE_CHANNEL_TOKEN_PATTERN,
  NATIVE_PLUGIN_PAGE_MAX_ASSET_PATH_CHARS,
  type NativePluginPageFrameSource,
} from "../contract.js";
import { assertNativePluginPageCsp, buildNativePluginPageCsp } from "./csp.js";
import { parseBareOrigin } from "./origin.js";

/** 宿主 `open` 回执里的页面实例句柄；只由宿主签发，客户端不拼造字段。 */
export type NativePluginPageOpenedInstance = Extract<
  ZCodeNativePluginPageControlResult,
  { status: "opened" }
>["instance"];

/** 桌面私有 scheme：由 Main 按窗口 `webContents.id` 指派，客户端只接受。 */
export const NATIVE_PLUGIN_PAGE_DESKTOP_SCHEME = "picode-native-page";

/** 允许的帧 scheme：配对手机走 http(s)，桌面走窗口私有 scheme。 */
export const NATIVE_PLUGIN_PAGE_ALLOWED_FRAME_SCHEMES: readonly string[] = Object.freeze([
  "https",
  "http",
  NATIVE_PLUGIN_PAGE_DESKTOP_SCHEME,
]);

/** 打包 Electron 的窗口文档是 `file:`：这是唯一允许的 opaque 应用祖先。 */
export const NATIVE_PLUGIN_PAGE_PACKAGED_APP_ANCESTOR = "file:";

/** 宿主应用自己的位置；`origin` 在不透明上下文里是 `"null"`。 */
export interface NativePluginPageAppLocation {
  protocol: string;
  origin: string;
}

const MAX_GENERATION = 999_999_999;

/**
 * 宿主应用 origin 作为 `frame-ancestors` 的取值。
 *
 * `http:`/`https:` 取精确 origin；只有打包 Electron（`location.protocol === "file:"`）取 `file:`。
 * 其它不透明应用位置（`"null"`、`about:`、扩展页等）一律返回 `null`：宁可判为不可用，
 * 也不用通配或猜测的 origin 放宽嵌入边界。
 */
export function resolveNativePluginPageAppAncestor(
  location: NativePluginPageAppLocation | null | undefined,
): string | null {
  if (!location || typeof location.protocol !== "string") return null;
  if (location.protocol.toLowerCase() === NATIVE_PLUGIN_PAGE_PACKAGED_APP_ANCESTOR) {
    return NATIVE_PLUGIN_PAGE_PACKAGED_APP_ANCESTOR;
  }
  return parseBareOrigin(location.origin)?.origin ?? null;
}

/** 当前窗口的应用位置；服务端渲染时没有窗口，返回 `null`。 */
export function readNativePluginPageAppLocation(): NativePluginPageAppLocation | null {
  if (typeof window === "undefined" || !window.location) return null;
  return { origin: window.location.origin, protocol: window.location.protocol };
}

/**
 * 隔离实例文档 URL：`<origin>/page/<generation>/<instanceId>/<token>/<entry>`。
 *
 * 每一段单独 `encodeURIComponent`，`entry` 只保留 `/` 分隔；空段、`.`、`..`、反斜杠、NUL 与控制字符
 * 一律判为无可用 URL，不修补也不归一。`origin` 必须是纯 origin（不带路径、查询、片段或凭据）。
 */
export function buildNativePluginPageDocumentUrl(input: {
  origin: string;
  instance: NativePluginPageOpenedInstance;
}): string | null {
  const origin = parseBareOrigin(input.origin)?.origin;
  if (!origin) return null;
  const { entry, generation, instanceId, token } = input.instance;
  if (!Number.isInteger(generation) || generation < 1 || generation > MAX_GENERATION) return null;
  if (!NATIVE_PLUGIN_PAGE_CHANNEL_TOKEN_PATTERN.test(token)) return null;
  const instanceSegment = encodeSegment(instanceId);
  const entryPath = encodeEntryPath(entry);
  if (!instanceSegment || !entryPath) return null;
  return `${origin}/page/${generation}/${instanceSegment}/${token}/${entryPath}`;
}

export function resolveNativePluginPreviewScope(pageOrigin: string): string | null {
  const parsed = parseBareOrigin(pageOrigin);
  if (!parsed) return null;
  if (parsed.scheme === NATIVE_PLUGIN_PAGE_DESKTOP_SCHEME) {
    try {
      const host = new URL(parsed.origin).hostname;
      return /^window-[1-9]\d{0,8}$/.test(host) ? host : null;
    } catch {
      return null;
    }
  }
  if (parsed.scheme === "http" || parsed.scheme === "https") return "mobile";
  return null;
}

export function buildNativePluginPreviewUrl(input: {
  previewOrigin: string;
  pageOrigin: string;
  generation: number;
  instanceId: string;
  token: string;
  asset: "doc" | "bridge";
}): string | null {
  const preview = parseBareOrigin(input.previewOrigin);
  if (!preview || (preview.scheme !== "http" && preview.scheme !== "https")) return null;
  const scope = resolveNativePluginPreviewScope(input.pageOrigin);
  if (!scope) return null;
  if (!Number.isInteger(input.generation) || input.generation < 1 || input.generation > MAX_GENERATION) {
    return null;
  }
  if (!NATIVE_PLUGIN_PAGE_CHANNEL_TOKEN_PATTERN.test(input.token)) return null;
  const instanceSegment = encodeSegment(input.instanceId);
  if (!instanceSegment) return null;
  const tail = input.asset === "bridge" ? "bridge.js" : "doc";
  return `${preview.origin}/preview/${scope}/${input.generation}/${instanceSegment}/${input.token}/${tail}`;
}

/**
 * 客户端期望宿主随文档响应发送的隔离帧来源。CSP 由本模块的严格生成器产出，生成后再自校验一次：
 * 不满足就返回 `null`，不把放宽的策略交给 iframe。
 */
export function createNativePluginPageFrameSource(input: {
  origin: string;
  instance: NativePluginPageOpenedInstance;
  /** `resolveNativePluginPageAppAncestor` 的结果；`null` 表示没有可用应用位置。 */
  appAncestor: string | null | undefined;
  /** 可选独立第三 HTTP 预览 origin；仅当实例具备 `untrusted-html-preview` intent 时应用。 */
  previewOrigin?: string;
}): NativePluginPageFrameSource | null {
  const url = buildNativePluginPageDocumentUrl({ instance: input.instance, origin: input.origin });
  const parsed = parseBareOrigin(input.origin);
  const origin = parsed?.origin;
  const appAncestor = input.appAncestor;
  if (!url || !origin || !parsed || !appAncestor) return null;
  // 与挂载时的 `allowedSchemes` 双重校验：这里先拒掉未审阅的 scheme，不把这类 URL 交给 iframe。
  if (!NATIVE_PLUGIN_PAGE_ALLOWED_FRAME_SCHEMES.includes(parsed.scheme)) return null;
  const previewAuthorized =
    input.instance.scopedPlatformIntents?.includes("untrusted-html-preview") === true;
  const parsedPreview = previewAuthorized ? parseBareOrigin(input.previewOrigin) : null;
  const previewOrigin =
    parsedPreview &&
    (parsedPreview.scheme === "http" || parsedPreview.scheme === "https") &&
    parsedPreview.origin !== origin &&
    parsedPreview.origin !== appAncestor
      ? parsedPreview.origin
      : undefined;
  let csp: string;
  try {
    csp = buildNativePluginPageCsp({
      appOrigins: [appAncestor],
      frameOrigin: origin,
      ...(previewOrigin ? { previewOrigin } : {}),
    });
  } catch {
    return null;
  }
  if (
    assertNativePluginPageCsp(csp, {
      appOrigins: [appAncestor],
      frameOrigin: origin,
      ...(previewOrigin ? { previewOrigin } : {}),
    }).length
  ) {
    return null;
  }
  return { csp, origin, url };
}

const UNSAFE_SEGMENT = /[\\\u0000-\u001f\u007f]/u;

function encodeSegment(value: string): string | null {
  if (!value || value === "." || value === "..") return null;
  if (UNSAFE_SEGMENT.test(value)) return null;
  return encodeURIComponent(value);
}

function encodeEntryPath(entry: string): string | null {
  if (!entry || entry.length > NATIVE_PLUGIN_PAGE_MAX_ASSET_PATH_CHARS) return null;
  const segments: string[] = [];
  for (const segment of entry.split("/")) {
    const encoded = encodeSegment(segment);
    if (!encoded) return null;
    segments.push(encoded);
  }
  return segments.join("/");
}