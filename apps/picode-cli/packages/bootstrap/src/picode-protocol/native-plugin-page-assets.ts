import { normalizePluginAssetPath } from "@picode/adapters/plugins";
import type { NativePluginAuthority, NativePluginBinding } from "@picode/pi-host";
import { NATIVE_PLUGIN_PAGE_MAX_BYTES, NATIVE_PLUGIN_PAGE_MAX_PATH_CHARS } from "@picode/shared";
import type {
  NativePluginRuntimeAssetRequest,
  NativePluginRuntimeGeneration,
} from "./native-plugin-runtime-contract.js";

/**
 * 原生插件页面资源解析器（task 2.3 Host 资源切片）。
 *
 * 这里只回答「当前绑定能不能交付这一份有界页面资源」：路径与内容类型先做纯计算，
 * 字节只经 `NativePluginRuntimeAuthority.readAsset` 从绑定时捕获的不可变安装副本读取，
 * 读取后再次复核绑定、附件代次与当前装配代次。传输层（桌面专用 scheme、配对端口）
 * 不自行拼路径、不自行读盘，也不把底层错误码暴露给页面。
 *
 * 拒绝是统一的：除调用方主动取消保留 `AbortError` 外，所有失败都返回
 * `plugin_page_asset_denied` 与固定文案，不携带相对路径、插件 ID、安装目录或代次。
 */

export const NATIVE_PLUGIN_PAGE_ASSET_ERROR_CODE = "plugin_page_asset_denied" as const;
export const NATIVE_PLUGIN_PAGE_ASSET_DENIED_MESSAGE = "Plugin page asset is not available";

export const NATIVE_PLUGIN_PAGE_ASSET_LIMITS = Object.freeze({
  /** 单次响应上限：调用方只能收紧，不能放宽。 */
  maxBytes: NATIVE_PLUGIN_PAGE_MAX_BYTES,
  /** 归一后的包内相对路径上限。 */
  maxRelativePathChars: NATIVE_PLUGIN_PAGE_MAX_PATH_CHARS,
} as const);

export const NATIVE_PLUGIN_PAGE_ASSET_CONTENT_TYPES = {
  css: "text/css; charset=utf-8",
  gif: "image/gif",
  html: "text/html; charset=utf-8",
  jpeg: "image/jpeg",
  js: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  png: "image/png",
  svg: "image/svg+xml",
  wasm: "application/wasm",
  webp: "image/webp",
  woff: "font/woff",
  woff2: "font/woff2",
} as const;

export type NativePluginPageAssetContentType =
  (typeof NATIVE_PLUGIN_PAGE_ASSET_CONTENT_TYPES)[keyof typeof NATIVE_PLUGIN_PAGE_ASSET_CONTENT_TYPES];

export type NativePluginPageAssetRequest = NativePluginRuntimeAssetRequest;

export interface NativePluginPageAsset {
  bytes: Uint8Array;
  contentLength: number;
  contentType: NativePluginPageAssetContentType;
}

export interface NativePluginPageAssetDeniedError extends Error {
  code: typeof NATIVE_PLUGIN_PAGE_ASSET_ERROR_CODE;
}

/**
 * 解析器只依赖运行时 owner 的这三个入口：读取仍走同一个授权与副本路径，
 * 复核仍读同一份授权库存与安装记录，不新建第二份状态。
 */
export interface NativePluginPageAssetRuntime {
  readonly authority: Pick<NativePluginAuthority, "verifyBinding">;
  generationSnapshotForBinding(
    binding: NativePluginBinding,
  ): NativePluginRuntimeGeneration | undefined;
  readAsset(input: NativePluginPageAssetRequest): Promise<Uint8Array>;
}

export interface NativePluginPageAssetResolverOptions {
  runtime: NativePluginPageAssetRuntime;
  /** 单次响应字节上限；高于硬上限按硬上限处理。 */
  maxBytes?: number;
}

interface PageAssetRule {
  contentType: NativePluginPageAssetContentType;
  valid: (bytes: Uint8Array) => boolean;
}

const UTF8 = new TextDecoder("utf-8", { fatal: true });

const HTML_RULE: PageAssetRule = {
  contentType: NATIVE_PLUGIN_PAGE_ASSET_CONTENT_TYPES.html,
  valid: isHtml,
};
const JAVASCRIPT_RULE: PageAssetRule = {
  contentType: NATIVE_PLUGIN_PAGE_ASSET_CONTENT_TYPES.js,
  valid: isUtf8Text,
};
const CSS_RULE: PageAssetRule = {
  contentType: NATIVE_PLUGIN_PAGE_ASSET_CONTENT_TYPES.css,
  valid: isUtf8Text,
};
const JSON_RULE: PageAssetRule = {
  contentType: NATIVE_PLUGIN_PAGE_ASSET_CONTENT_TYPES.json,
  valid: isJson,
};
const SVG_RULE: PageAssetRule = {
  contentType: NATIVE_PLUGIN_PAGE_ASSET_CONTENT_TYPES.svg,
  valid: isSvg,
};
const PNG_RULE: PageAssetRule = {
  contentType: NATIVE_PLUGIN_PAGE_ASSET_CONTENT_TYPES.png,
  valid: (bytes) => startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
};
const JPEG_RULE: PageAssetRule = {
  contentType: NATIVE_PLUGIN_PAGE_ASSET_CONTENT_TYPES.jpeg,
  valid: (bytes) => startsWithBytes(bytes, [0xff, 0xd8, 0xff]),
};
const GIF_RULE: PageAssetRule = {
  contentType: NATIVE_PLUGIN_PAGE_ASSET_CONTENT_TYPES.gif,
  valid: (bytes) => startsWithAscii(bytes, "GIF87a") || startsWithAscii(bytes, "GIF89a"),
};
const WEBP_RULE: PageAssetRule = {
  contentType: NATIVE_PLUGIN_PAGE_ASSET_CONTENT_TYPES.webp,
  valid: (bytes) => startsWithAscii(bytes, "RIFF") && startsWithAscii(bytes.subarray(8), "WEBP"),
};
const WOFF_RULE: PageAssetRule = {
  contentType: NATIVE_PLUGIN_PAGE_ASSET_CONTENT_TYPES.woff,
  valid: (bytes) => startsWithAscii(bytes, "wOFF"),
};
const WOFF2_RULE: PageAssetRule = {
  contentType: NATIVE_PLUGIN_PAGE_ASSET_CONTENT_TYPES.woff2,
  valid: (bytes) => startsWithAscii(bytes, "wOF2"),
};
const WASM_RULE: PageAssetRule = {
  contentType: NATIVE_PLUGIN_PAGE_ASSET_CONTENT_TYPES.wasm,
  valid: (bytes) => startsWithBytes(bytes, [0x00, 0x61, 0x73, 0x6d]),
};

const PAGE_ASSET_RULES = new Map<string, PageAssetRule>([
  ["css", CSS_RULE],
  ["gif", GIF_RULE],
  ["htm", HTML_RULE],
  ["html", HTML_RULE],
  ["jpeg", JPEG_RULE],
  ["jpg", JPEG_RULE],
  ["js", JAVASCRIPT_RULE],
  ["json", JSON_RULE],
  ["mjs", JAVASCRIPT_RULE],
  ["png", PNG_RULE],
  ["svg", SVG_RULE],
  ["wasm", WASM_RULE],
  ["webp", WEBP_RULE],
  ["woff", WOFF_RULE],
  ["woff2", WOFF2_RULE],
]);

export class NativePluginPageAssetResolver {
  private readonly maxBytes: number;
  private readonly runtime: NativePluginPageAssetRuntime;

  constructor(input: NativePluginPageAssetResolverOptions) {
    this.maxBytes = boundMaxBytes(input.maxBytes);
    this.runtime = input.runtime;
  }

  async read(input: NativePluginPageAssetRequest): Promise<NativePluginPageAsset> {
    input.signal?.throwIfAborted();
    const relativePath = resolvePageAssetPath(input.relativePath);
    const rule = resolvePageAssetRule(relativePath);
    if (input.maxBytes !== undefined && (!Number.isSafeInteger(input.maxBytes) || input.maxBytes < 1)) {
      throw deniedError();
    }
    const maxBytes = Math.min(input.maxBytes ?? this.maxBytes, this.maxBytes);
    if (!this.isCurrentGeneration(input.binding)) throw deniedError();

    let bytes: Uint8Array;
    try {
      // 同一条运行时读取路径：授权复核 → 不可变副本读取 → 授权复核。
      bytes = await this.runtime.readAsset({ ...input, relativePath, maxBytes });
    } catch (error) {
      throw denialOrAbort(error);
    }

    try {
      // 读取完成后的交付复核：附件换代、撤权、租约轮换或重新装配都不得交付在途字节。
      this.runtime.authority.verifyBinding(input.binding);
      if (!this.isCurrentGeneration(input.binding)) throw deniedError();
    } catch (error) {
      throw denialOrAbort(error);
    }
    input.signal?.throwIfAborted();

    if (bytes.byteLength > maxBytes || !rule.valid(bytes)) throw deniedError();
    return {
      bytes,
      contentLength: bytes.byteLength,
      contentType: rule.contentType,
    };
  }

  private isCurrentGeneration(binding: NativePluginBinding): boolean {
    const snapshot = this.runtime.generationSnapshotForBinding(binding);
    return (
      snapshot !== undefined &&
      snapshot.viewId === binding.viewId &&
      snapshot.installIdentity === binding.installIdentity &&
      snapshot.installDigest === binding.installDigest
    );
  }
}

function boundMaxBytes(value: number | undefined): number {
  if (value === undefined) return NATIVE_PLUGIN_PAGE_ASSET_LIMITS.maxBytes;
  const normalized = Number.isFinite(value)
    ? Math.floor(value)
    : NATIVE_PLUGIN_PAGE_ASSET_LIMITS.maxBytes;
  return Math.min(
    Math.max(1, normalized),
    NATIVE_PLUGIN_PAGE_ASSET_LIMITS.maxBytes,
  );
}

function resolvePageAssetPath(relativePath: string): string {
  if (typeof relativePath !== "string") throw deniedError();
  if (
    relativePath.length === 0 ||
    relativePath.length > NATIVE_PLUGIN_PAGE_ASSET_LIMITS.maxRelativePathChars
  ) {
    throw deniedError();
  }
  const normalized = normalizePluginAssetPath(relativePath);
  if (
    !normalized ||
    normalized.length > NATIVE_PLUGIN_PAGE_ASSET_LIMITS.maxRelativePathChars ||
    /[\u0000-\u001f\u007f]/u.test(normalized) ||
    normalized.includes("?") ||
    normalized.includes("#")
  ) {
    throw deniedError();
  }
  return normalized;
}

function resolvePageAssetRule(relativePath: string): PageAssetRule {
  const extension = pageAssetExtension(relativePath);
  const rule = extension === undefined ? undefined : PAGE_ASSET_RULES.get(extension);
  if (!rule) throw deniedError();
  return rule;
}

function pageAssetExtension(relativePath: string): string | undefined {
  const name = relativePath.slice(relativePath.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return undefined;
  return name.slice(dot + 1).toLowerCase();
}

function decodeText(bytes: Uint8Array): string | undefined {
  try {
    const text = UTF8.decode(bytes);
    if (text.includes("\u0000")) return undefined;
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  } catch {
    return undefined;
  }
}

function isUtf8Text(bytes: Uint8Array): boolean {
  return decodeText(bytes) !== undefined;
}

function isHtml(bytes: Uint8Array): boolean {
  const text = decodeText(bytes)?.trimStart();
  return text !== undefined && text.startsWith("<");
}

function isJson(bytes: Uint8Array): boolean {
  const text = decodeText(bytes);
  if (text === undefined) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function isSvg(bytes: Uint8Array): boolean {
  const text = decodeText(bytes)?.trimStart().toLowerCase();
  return (
    text !== undefined &&
    (text.startsWith("<svg") ||
      text.startsWith("<?xml") ||
      text.startsWith("<!doctype svg") ||
      text.startsWith("<!--"))
  );
}

function startsWithAscii(bytes: Uint8Array, prefix: string): boolean {
  if (bytes.byteLength < prefix.length) return false;
  for (let index = 0; index < prefix.length; index += 1) {
    if (bytes[index] !== prefix.charCodeAt(index)) return false;
  }
  return true;
}

function startsWithBytes(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.byteLength < prefix.length) return false;
  for (let index = 0; index < prefix.length; index += 1) {
    if (bytes[index] !== prefix[index]) return false;
  }
  return true;
}

function isAbortError(error: unknown): boolean {
  return (error as { name?: unknown } | undefined)?.name === "AbortError";
}

function denialOrAbort(error: unknown): Error {
  return isAbortError(error) ? (error as Error) : deniedError();
}

function deniedError(): NativePluginPageAssetDeniedError {
  return Object.assign(new Error(NATIVE_PLUGIN_PAGE_ASSET_DENIED_MESSAGE), {
    code: NATIVE_PLUGIN_PAGE_ASSET_ERROR_CODE,
  });
}