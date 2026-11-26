import type { NativePluginPageFrameResolution, NativePluginPageFrameSource } from "../contract.js";
import { assertNativePluginPageCsp } from "./csp.js";
import { isSameOrigin, parseBareOrigin } from "./origin.js";

/**
 * iframe 的 sandbox 令牌是固定集合，不由宿主传入，也不按页面声明放宽。
 *
 * 只有 `allow-scripts`：帧文档因此拿到不透明 origin，页面把自己导航到宿主应用 origin 之后依然不与宿主同源，
 * `parent.document` 与宿主存储仍不可访问。加 `allow-same-origin` 就会把自导航后的文档变成真正的宿主同源文档，
 * 等于把宿主 DOM 交给页面——隔离边界不能靠交付 origin 与宿主不同源来维持。
 *
 * 代价是消息来源不再靠 origin 相等判定：浏览器只报 `"null"`（`NATIVE_PLUGIN_PAGE_OPAQUE_ORIGIN`），
 * 实例身份改由本次 iframe 的窗口代理与每实例通道令牌承担。
 */
export const NATIVE_PLUGIN_PAGE_FRAME_SANDBOX = "allow-scripts";

/** 缺省允许的帧 scheme；桌面私有 scheme 由宿主显式追加，不默认放宽。 */
export const NATIVE_PLUGIN_PAGE_DEFAULT_FRAME_SCHEMES = ["https", "http"] as const;

export interface ResolveNativePluginPageFrameInput {
  source: NativePluginPageFrameSource | null | undefined;
  /** 宿主应用 origin；`"null"`（`file://`）是合法值，表示没有可比对的同源身份。 */
  appOrigin: string | null | undefined;
  allowedSchemes?: readonly string[];
  /** 可选独立第三 HTTP 预览 origin；仅当已获授 `platform.untrusted-html-preview` 时由宿主传入。 */
  allowedPreviewOrigin?: string;
}

/**
 * 校验宿主交付的隔离帧来源。任一项不满足都不挂载页面：没有同源 iframe、没有 `srcdoc`、
 * 没有 `blob:` / `data:` 文档回退。
 */
export function resolveNativePluginPageFrameSource(
  input: ResolveNativePluginPageFrameInput,
): NativePluginPageFrameResolution {
  const source = input.source;
  if (!source) return { ok: false, issue: "unavailable" };

  const origin = parseBareOrigin(source.origin);
  if (!origin) return { ok: false, issue: "invalid-origin" };

  const allowed = new Set(
    (input.allowedSchemes ?? NATIVE_PLUGIN_PAGE_DEFAULT_FRAME_SCHEMES).map((scheme) =>
      scheme.toLowerCase(),
    ),
  );
  if (!allowed.has(origin.scheme)) {
    return { ok: false, issue: "unsupported-scheme", detail: origin.scheme };
  }

  const appOrigin = typeof input.appOrigin === "string" ? input.appOrigin.trim() : "";
  if (!appOrigin) return { ok: false, issue: "opaque-app-origin" };
  if (isSameOrigin(origin.origin, appOrigin)) return { ok: false, issue: "same-origin" };

  const url = parseDocumentUrl(source.url);
  if (!url || url.origin !== origin.origin || url.scheme !== origin.scheme) {
    return { ok: false, issue: "url-mismatch" };
  }

  const cspIssues = assertNativePluginPageCsp(source.csp, {
    frameOrigin: origin.origin,
    appOrigins: appOrigin === "null" ? [] : [appOrigin],
    ...(input.allowedPreviewOrigin ? { previewOrigin: input.allowedPreviewOrigin } : {}),
  });
  if (cspIssues.length > 0) {
    return { ok: false, issue: "csp-relaxed", detail: cspIssues[0]?.directive };
  }

  return { ok: true, sandbox: NATIVE_PLUGIN_PAGE_FRAME_SANDBOX, source };
}

/** 帧文档 URL 必须与声明 origin 同源；`blob:` / `data:` 因为没有 host 直接判为不匹配。 */
function parseDocumentUrl(value: unknown): { origin: string; scheme: string } | null {
  if (typeof value !== "string" || !value.trim()) return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (!url.host || url.username || url.password) return null;
  const scheme = url.protocol.replace(/:$/, "").toLowerCase();
  return { origin: `${url.protocol.toLowerCase()}//${url.host.toLowerCase()}`, scheme };
}
