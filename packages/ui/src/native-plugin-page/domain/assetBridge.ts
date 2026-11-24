import {
  NATIVE_PLUGIN_PAGE_ASSET_CONTENT_TYPES,
  NATIVE_PLUGIN_PAGE_MAX_ASSET_BYTES,
  NATIVE_PLUGIN_PAGE_MAX_ASSET_PATH_CHARS,
  NATIVE_PLUGIN_PAGE_MAX_ASSET_REQUESTS,
  NATIVE_PLUGIN_PAGE_MAX_INSTANCE_ASSET_BYTES,
  type NativePluginPageAsset,
  type NativePluginPageAssetBridge,
  type NativePluginPageAssetFailure,
  type NativePluginPageAssetPort,
  type NativePluginPageAssetReadResult,
  type NativePluginPageBinding,
} from "../contract.js";

/**
 * 插件根内相对资源路径的归一。页面路径不是文件系统路径：不接受绝对路径、`..`、反斜杠、
 * 百分号编码（编码会把穿越藏起来）、查询、片段或盘符。未登记扩展名直接判为不支持的类型，
 * 由 `NATIVE_PLUGIN_PAGE_ASSET_CONTENT_TYPES` 单点维护。
 */
export function normalizeNativePluginPageAssetPath(
  raw: unknown,
): { path: string; contentType: string } | { error: "invalid-path" | "unsupported-type" } {
  if (typeof raw !== "string") return { error: "invalid-path" };
  const value = raw;
  if (!value || value.length > NATIVE_PLUGIN_PAGE_MAX_ASSET_PATH_CHARS)
    return { error: "invalid-path" };
  if (value.trim() !== value) return { error: "invalid-path" };
  // 控制字符在路径层面直接拒绝，不是展示问题。
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return { error: "invalid-path" };
  }
  if (/[%\\?#:*"<>|]/.test(value)) return { error: "invalid-path" };
  if (value.startsWith("/")) return { error: "invalid-path" };
  const segments = value.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
    return { error: "invalid-path" };
  }
  const last = segments[segments.length - 1] ?? "";
  const dot = last.lastIndexOf(".");
  if (dot <= 0) return { error: "unsupported-type" };
  const contentType = NATIVE_PLUGIN_PAGE_ASSET_CONTENT_TYPES[last.slice(dot).toLowerCase()];
  if (!contentType) return { error: "unsupported-type" };
  return { path: segments.join("/"), contentType };
}

export interface NativePluginPageAssetLimits {
  maxAssetBytes: number;
  maxInstanceBytes: number;
  maxRequests: number;
}

export interface CreateNativePluginPageAssetBridgeInput {
  /** 宿主注入的资源端口：唯一有权读安装包字节、并校验安装代次与作用域的地方。 */
  port: NativePluginPageAssetPort;
  /** 本页面实例的绑定；端口按它授权，页面无法用路径或消息换成别的插件。 */
  binding: NativePluginPageBinding;
  limits?: Partial<NativePluginPageAssetLimits>;
}

/**
 * 有界资源桥：在交给端口之前收口路径与类型，在拿回字节之后再核对路径、类型、单份大小与实例累计额度。
 * 端口返回 `null`、抛错或返回与请求不符的资源，对调用方都是同一个 `unavailable`，
 * 因此页面无法用失败码探测某个路径是否存在。
 */
export function createNativePluginPageAssetBridge(
  input: CreateNativePluginPageAssetBridgeInput,
): NativePluginPageAssetBridge {
  const maxAssetBytes = input.limits?.maxAssetBytes ?? NATIVE_PLUGIN_PAGE_MAX_ASSET_BYTES;
  const maxInstanceBytes =
    input.limits?.maxInstanceBytes ?? NATIVE_PLUGIN_PAGE_MAX_INSTANCE_ASSET_BYTES;
  const maxRequests = input.limits?.maxRequests ?? NATIVE_PLUGIN_PAGE_MAX_ASSET_REQUESTS;
  let requests = 0;
  let deliveredBytes = 0;

  return {
    async read(path) {
      const normalized = normalizeNativePluginPageAssetPath(path);
      if ("error" in normalized) return failure(normalized.error);
      // 失败的请求也计数：页面不能靠反复失败绕过请求上限。
      if (requests >= maxRequests) return failure("budget-exceeded");
      requests += 1;
      let asset: NativePluginPageAsset | null;
      try {
        asset = await input.port.readAsset({
          binding: input.binding,
          contentType: normalized.contentType,
          path: normalized.path,
        });
      } catch {
        return failure("unavailable");
      }
      const verified = verifyAsset(asset, normalized, maxAssetBytes);
      if (!verified.ok) return failure(verified.code);
      if (deliveredBytes + verified.asset.bytes.byteLength > maxInstanceBytes) {
        return failure("budget-exceeded");
      }
      deliveredBytes += verified.asset.bytes.byteLength;
      return { status: "ok", asset: verified.asset };
    },
  };
}

function verifyAsset(
  asset: NativePluginPageAsset | null,
  normalized: { path: string; contentType: string },
  maxAssetBytes: number,
): { ok: true; asset: NativePluginPageAsset } | { ok: false; code: NativePluginPageAssetFailure } {
  // 端口返回与请求不符的资源、或什么都没返回，对调用方都是同一个不可用：不透露路径是否存在。
  if (!asset) return { ok: false, code: "unavailable" };
  if (asset.path !== normalized.path || asset.contentType !== normalized.contentType) {
    return { ok: false, code: "unavailable" };
  }
  if (!(asset.bytes instanceof Uint8Array)) return { ok: false, code: "unavailable" };
  if (asset.bytes.byteLength > maxAssetBytes) return { ok: false, code: "too-large" };
  return {
    ok: true,
    asset: { bytes: asset.bytes, contentType: asset.contentType, path: asset.path },
  };
}

function failure(code: NativePluginPageAssetFailure): NativePluginPageAssetReadResult {
  return { code, status: "error" };
}
