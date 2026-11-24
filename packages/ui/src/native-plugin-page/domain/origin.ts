/**
 * 隔离帧 origin 的解析与比较。
 *
 * 只用 origin（scheme + host + port），不接受带路径、查询、片段或凭据的值：帧来源的路径属于宿主，
 * 客户端不解释也不拼接。自定义 scheme（如桌面私有 scheme）的 `URL.origin` 是 `"null"`，
 * 因此这里手工拼 `${protocol}//${host}`，不依赖 `URL.origin`。
 */

export interface ParsedOrigin {
  origin: string;
  scheme: string;
}

/** 解析「纯 origin」字符串；`null` / `blob:` / `data:` / `about:` 等没有 host 的值一律返回 null。 */
export function parseBareOrigin(value: unknown): ParsedOrigin | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === "null") return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (!url.host || url.username || url.password) return null;
  if (url.search || url.hash) return null;
  if (url.pathname !== "" && url.pathname !== "/") return null;
  const scheme = url.protocol.replace(/:$/, "").toLowerCase();
  if (!scheme) return null;
  return { origin: `${url.protocol.toLowerCase()}//${url.host.toLowerCase()}`, scheme };
}

/**
 * 两个 origin 是否相同。任一侧无法解析时按字面量比较（`"null"` 只能与 `"null"` 相等），
 * 不做任何猜测性归一。
 */
export function isSameOrigin(left: unknown, right: unknown): boolean {
  const a =
    parseBareOrigin(left)?.origin ?? (typeof left === "string" ? left.trim().toLowerCase() : null);
  const b =
    parseBareOrigin(right)?.origin ??
    (typeof right === "string" ? right.trim().toLowerCase() : null);
  if (a === null || b === null) return false;
  return a === b;
}
