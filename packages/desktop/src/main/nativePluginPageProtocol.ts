import {
  HostMessageTypes,
  zcodeNativePluginPageReadSchema,
  zcodeNativePluginPageResultSchema,
  type HostNativePluginPageResourceRequest,
  type ZCodeNativePluginPageResult,
} from "@picode/shared";

/**
 * 原生插件隔离页面的桌面交付（OpenSpec 2.3 desktop Main 切片）。
 *
 * Main 只做三件事：按 URL 选出唯一窗口、经该窗口 Host 子进程取一次有界字节、加固定安全头。
 * 贡献、绑定、实例令牌与授权全在 Host/CLI；URL 里不携带工作区或安装目录，日志也不记录 URL。
 * 见 docs/specs/picode-native-plugin-page-electron.md。
 */

export const NATIVE_PLUGIN_PAGE_SCHEME = "picode-native-page";
/** 权威路由选择子：宿主窗口的 webContents id（`window-<id>`）。 */
export const NATIVE_PLUGIN_PAGE_WINDOW_HOST_PREFIX = "window-";
/** URL 路径第一段；与参考形态 `picode-native-page://page/page/...` 的 host 占位无关。 */
const NATIVE_PLUGIN_PAGE_ENTRY_SEGMENT = "page";
/** 覆盖 Host 侧 15 s 的 CLI 预算；超时只拒绝本次交付，不返回部分内容。 */
export const NATIVE_PLUGIN_PAGE_RESOURCE_TIMEOUT_MS = 20_000;
/** 单窗口在途资源请求上限：超出直接拒绝，不排队。 */
export const NATIVE_PLUGIN_PAGE_MAX_IN_FLIGHT = 6;
const NATIVE_PLUGIN_PAGE_MAX_URL_CHARS = 4_096;

const WINDOW_HOST = /^window-([1-9]\d{0,8})$/;
const GENERATION_SEGMENT = /^[1-9]\d{0,8}$/;
const CONTROL_CHARS = /\p{Cc}/u;

/** 与 zcode-media、zcode-sandbox 必须在同一次 registerSchemesAsPrivileged 调用里注册。 */
export const NATIVE_PLUGIN_PAGE_PRIVILEGED_SCHEME: {
  scheme: string;
  privileges: Record<string, boolean>;
} = {
  scheme: NATIVE_PLUGIN_PAGE_SCHEME,
  // 不透明 sandbox 的包内 ES module 需要 CORS；响应只允许 null origin，仍逐次校验令牌。
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
};

/** Host 只可能回这一种页面资源载荷；预览读请求还可回 `previewGone` 触发自愈。 */
type NativePluginPageResource = Extract<ZCodeNativePluginPageResult, { status: "resource" }>;
export type NativePluginPageDeliveryResult = Extract<
  ZCodeNativePluginPageResult,
  { status: "resource" | "previewGone" }
>;

/** 在途上限与失败原因只在 Main 内部区分，对调用方一律是统一 404。 */
type NativePluginPageReadOutcome =
  | { status: "resource"; resource: NativePluginPageResource }
  | { status: "in-flight" }
  | { status: "unavailable" };

export interface NativePluginPageTarget {
  webContentsId: number;
  generation: number;
  instanceId: string;
  token: string;
  relativePath: string;
}

export interface NativePluginPageMessagePort {
  on(event: "message", listener: (event: { data: unknown }) => void): unknown;
  on(event: "close", listener: () => void): unknown;
  removeListener(event: "message", listener: (event: { data: unknown }) => void): unknown;
  start(): void;
  close(): void;
}

export interface NativePluginPageMessageChannel {
  port1: NativePluginPageMessagePort;
  port2: NativePluginPageMessagePort;
}

export interface NativePluginPageHostProcess {
  postMessage(message: unknown, transfer?: NativePluginPageMessagePort[]): void;
}

export interface NativePluginPageProtocolDependencies {
  /** 该窗口当前的 app URL；窗口不存在、已销毁或尚未导航时返回 undefined。 */
  getWindowUrl(webContentsId: number): string | undefined;
  /** 该窗口对应的 Host 子进程；没有 Host 时返回 undefined。 */
  getHostProcess(webContentsId: number): NativePluginPageHostProcess | undefined;
  /** 可选独立第三 HTTP 预览 Origin；仅当页面实例获授 `platform.untrusted-html-preview` 时写入 `frame-src`。 */
  getPreviewOrigin?(): string | undefined;
  createMessageChannel(): NativePluginPageMessageChannel;
  logger?: { warn: (...args: unknown[]) => void };
  timeoutMs?: number;
  maxInFlightPerWindow?: number;
}

type DenialReason =
  | "method"
  | "range"
  | "url"
  | "window"
  | "host"
  | "in-flight"
  | "reply"
  | "superseded";

/**
 * 解 URL 时必须逐段解码一次再复核：`%2e%2e`、`%2F`、`%5C` 和空段都会让路径逃出包内目录。
 * WHATWG 只归一未编码的 `.`/`..`，所以这里不能只依赖 URL 解析结果。
 */
function decodePathSegments(pathname: string): string[] | null {
  if (!pathname.startsWith("/")) return null;
  const segments: string[] = [];
  for (const raw of pathname.slice(1).split("/")) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (decoded.length === 0) return null;
    if (decoded === "." || decoded === "..") return null;
    if (decoded.includes("/") || decoded.includes("\\")) return null;
    if (CONTROL_CHARS.test(decoded)) return null;
    segments.push(decoded);
  }
  return segments;
}

export function parseNativePluginPageResourcePath(pathname: string) {
  if (pathname.length > NATIVE_PLUGIN_PAGE_MAX_URL_CHARS || /[?#]/.test(pathname)) return null;
  const segments = decodePathSegments(pathname);
  if (!segments || segments.length < 5) return null;
  const [entry, generation, instanceId, token] = segments;
  if (entry !== NATIVE_PLUGIN_PAGE_ENTRY_SEGMENT) return null;
  if (!generation || !GENERATION_SEGMENT.test(generation)) return null;
  const read = zcodeNativePluginPageReadSchema.safeParse({
    kind: "read",
    instanceId,
    token,
    relativePath: segments.slice(4).join("/"),
  });
  return read.success ? { generation: Number(generation), request: read.data } : null;
}

/** 只接受 `picode-native-page://window-<id>/page/<gen>/<instance>/<token>/<path>`。 */
export function parseNativePluginPageUrl(rawUrl: string): NativePluginPageTarget | null {
  if (rawUrl.length > NATIVE_PLUGIN_PAGE_MAX_URL_CHARS) return null;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== `${NATIVE_PLUGIN_PAGE_SCHEME}:`) return null;
  // 查询串、片段、凭据和端口都会让 URL 变成可被外部拼装的形态。
  if (url.username || url.password || url.port) return null;
  if (url.search || url.hash) return null;
  const host = WINDOW_HOST.exec(url.hostname);
  if (!host) return null;
  const path = parseNativePluginPageResourcePath(url.pathname);
  if (!path) return null;
  const { generation, request } = path;
  return {
    webContentsId: Number(host[1]),
    generation,
    instanceId: request.instanceId,
    token: request.token,
    relativePath: request.relativePath,
  };
}

export function buildNativePluginPageUrl(target: NativePluginPageTarget): string {
  const encodePath = target.relativePath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return (
    `${NATIVE_PLUGIN_PAGE_SCHEME}://${NATIVE_PLUGIN_PAGE_WINDOW_HOST_PREFIX}${target.webContentsId}` +
    `/${NATIVE_PLUGIN_PAGE_ENTRY_SEGMENT}/${target.generation}` +
    `/${encodeURIComponent(target.instanceId)}/${encodeURIComponent(target.token)}/${encodePath}`
  );
}

/**
 * `frame-ancestors` 只能取窗口当前 app URL 的精确来源：dev 是 HTTP(S) origin（含端口），
 * 打包版只有真实 `file:` 文档才回退到 `file:`。空 URL、about:blank、devtools 等一律不可用。
 */
export function resolveNativePluginPageFrameAncestors(appUrl: string | undefined): string | null {
  if (!appUrl) return null;
  let url: URL;
  try {
    url = new URL(appUrl);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.protocol === "http:" || url.protocol === "https:") {
    return url.hostname ? url.origin : null;
  }
  if (url.protocol === "file:") return "file:";
  return null;
}

function parseHttpPreviewOrigin(origin: string | undefined): string | null {
  if (!origin) return null;
  try {
    const url = new URL(origin);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) {
      return null;
    }
    return url.origin === origin && url.hostname ? url.origin : null;
  } catch {
    return null;
  }
}

export function buildNativePluginPageCsp(
  frameOrigin: string,
  frameAncestors: string,
  options?: { previewOrigin?: string },
): string {
  const previewOrigin = parseHttpPreviewOrigin(options?.previewOrigin);
  const frameSource =
    previewOrigin && previewOrigin !== frameOrigin && previewOrigin !== frameAncestors
      ? previewOrigin
      : "'none'";
  return [
    "default-src 'none'",
    `script-src 'self' ${frameOrigin}`,
    `style-src 'self' ${frameOrigin}`,
    `img-src 'self' ${frameOrigin} data:`,
    `font-src 'self' ${frameOrigin} data:`,
    `media-src 'self' ${frameOrigin} data:`,
    "connect-src 'none'",
    `frame-src ${frameSource}`,
    `child-src ${frameSource}`,
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${frameAncestors}`,
  ].join("; ");
}

export const NATIVE_PLUGIN_PAGE_BASE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  // 只有不透明 sandbox 需要跨源加载本实例的 ES module。
  "Access-Control-Allow-Origin": "null",
};
export const NATIVE_PLUGIN_PAGE_DENIED_CSP = "default-src 'none'; frame-ancestors 'none'";

/** 统一 404：不区分原因、无正文，也不能被缓存或被嵌入。 */
function nativePluginPageDenied(): Response {
  return new Response(null, {
    status: 404,
    headers: {
      ...NATIVE_PLUGIN_PAGE_BASE_HEADERS,
      "Content-Security-Policy": NATIVE_PLUGIN_PAGE_DENIED_CSP,
    },
  });
}

function closePortQuietly(port: NativePluginPageMessagePort): void {
  try {
    port.close();
  } catch {
    // 对端断开后端口可能已关闭；关闭失败不改变本次交付结果。
  }
}

export async function requestNativePluginPageDelivery(
  { port1, port2 }: NativePluginPageMessageChannel,
  child: NativePluginPageHostProcess,
  message: HostNativePluginPageResourceRequest,
  timeoutMs = NATIVE_PLUGIN_PAGE_RESOURCE_TIMEOUT_MS,
): Promise<NativePluginPageDeliveryResult | null> {
  try {
    child.postMessage(message, [port2]);
  } catch {
    closePortQuietly(port1);
    closePortQuietly(port2);
    return null;
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: NativePluginPageDeliveryResult | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      port1.removeListener("message", onMessage);
      closePortQuietly(port1);
      resolve(value);
    };
    const onMessage = (event: { data: unknown }) => {
      const parsed = zcodeNativePluginPageResultSchema.safeParse(event?.data);
      finish(
        parsed.success && (parsed.data.status === "resource" || parsed.data.status === "previewGone")
          ? parsed.data
          : null,
      );
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    timer.unref();
    try {
      port1.on("message", onMessage);
      port1.on("close", () => finish(null));
      port1.start();
    } catch {
      finish(null);
    }
  });
}

export async function requestNativePluginPageResource(
  channel: NativePluginPageMessageChannel,
  child: NativePluginPageHostProcess,
  message: HostNativePluginPageResourceRequest,
  timeoutMs = NATIVE_PLUGIN_PAGE_RESOURCE_TIMEOUT_MS,
): Promise<NativePluginPageResource | null> {
  const result = await requestNativePluginPageDelivery(channel, child, message, timeoutMs);
  return result?.status === "resource" ? result : null;
}

export function createNativePluginPageProtocolHandler(
  deps: NativePluginPageProtocolDependencies,
): (request: Request) => Promise<Response> {
  const inFlightByWindow = new Map<number, number>();
  const timeoutMs = deps.timeoutMs ?? NATIVE_PLUGIN_PAGE_RESOURCE_TIMEOUT_MS;
  const maxInFlight = deps.maxInFlightPerWindow ?? NATIVE_PLUGIN_PAGE_MAX_IN_FLIGHT;

  // 只记固定原因码与窗口 id：URL 含实例令牌与包内路径，任何一段都不能进日志。
  const deny = (webContentsId: number | undefined, reason: DenialReason) => {
    deps.logger?.warn("[native-plugin-page] resource denied", { webContentsId, reason });
    return nativePluginPageDenied();
  };

  /** 一次性端口：把请求交给该窗口的 Host 子进程，收到一帧或超时即结算并释放端口。 */
  const readResource = async (
    target: NativePluginPageTarget,
    child: NativePluginPageHostProcess,
  ): Promise<NativePluginPageReadOutcome> => {
    const active = inFlightByWindow.get(target.webContentsId) ?? 0;
    if (active >= maxInFlight) return { status: "in-flight" };
    inFlightByWindow.set(target.webContentsId, active + 1);
    try {
      const resource = await requestNativePluginPageResource(
        deps.createMessageChannel(),
        child,
        {
          type: HostMessageTypes.NativePluginPageResourceRequest,
          delivery: "desktop",
          generation: target.generation,
          request: {
            kind: "read",
            instanceId: target.instanceId,
            token: target.token,
            relativePath: target.relativePath,
          },
        },
        timeoutMs,
      );
      return resource ? { status: "resource", resource } : { status: "unavailable" };
    } finally {
      const remaining = (inFlightByWindow.get(target.webContentsId) ?? 1) - 1;
      if (remaining > 0) inFlightByWindow.set(target.webContentsId, remaining);
      else inFlightByWindow.delete(target.webContentsId);
    }
  };

  return async (request) => {
    if (request.method !== "GET") return deny(undefined, "method");
    // 本期不含 Range；带 Range 的请求不能被当成完整资源交付。
    if (request.headers.has("range")) return deny(undefined, "range");
    const target = parseNativePluginPageUrl(request.url);
    if (!target) return deny(undefined, "url");
    const appUrl = deps.getWindowUrl(target.webContentsId);
    const frameAncestors = resolveNativePluginPageFrameAncestors(appUrl);
    if (!appUrl || !frameAncestors) return deny(target.webContentsId, "window");
    const child = deps.getHostProcess(target.webContentsId);
    if (!child) return deny(target.webContentsId, "host");

    const outcome = await readResource(target, child);
    if (outcome.status === "in-flight") return deny(target.webContentsId, "in-flight");
    if (outcome.status === "unavailable") return deny(target.webContentsId, "reply");
    const { resource } = outcome;
    // 在途期间子进程换代或窗口导航后，旧字节不再代表当前事实。
    if (deps.getHostProcess(target.webContentsId) !== child) {
      return deny(target.webContentsId, "superseded");
    }
    if (deps.getWindowUrl(target.webContentsId) !== appUrl) {
      return deny(target.webContentsId, "superseded");
    }
    const bytes = Buffer.from(resource.base64, "base64");
    if (bytes.byteLength !== resource.contentLength) return deny(target.webContentsId, "reply");

    return new Response(bytes, {
      status: 200,
      headers: {
        ...NATIVE_PLUGIN_PAGE_BASE_HEADERS,
        "Content-Type": resource.contentType,
        "Content-Length": String(bytes.byteLength),
        "Content-Security-Policy": buildNativePluginPageCsp(
          `${NATIVE_PLUGIN_PAGE_SCHEME}://${NATIVE_PLUGIN_PAGE_WINDOW_HOST_PREFIX}${target.webContentsId}`,
          frameAncestors,
          resource.allowUntrustedHtmlPreview ? { previewOrigin: deps.getPreviewOrigin?.() } : undefined,
        ),
      },
    });
  };
}

const installedProtocols = new WeakSet<object>();

export function installNativePluginPageProtocol(
  protocol: { handle(scheme: string, handler: (request: Request) => Promise<Response>): void },
  handler: (request: Request) => Promise<Response>,
): void {
  if (installedProtocols.has(protocol)) return;
  protocol.handle(NATIVE_PLUGIN_PAGE_SCHEME, handler);
  installedProtocols.add(protocol);
}
