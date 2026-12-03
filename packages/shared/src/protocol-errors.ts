/**
 * “方法不存在”的唯一判定。
 *
 * 只有它能证明对端不支持某个新增方法：agent 协议用 `-32601`（JSON-RPC 标准错误码），
 * RPC 通道由 `packages/rpc/src/proxy-channel.ts` 抛出带同一 `code` 的错误。
 * 旧版 RPC 只序列化 message/name/stack，因此保留对拥有方文案的兜底识别。
 *
 * 超时、断线、schema 校验失败、业务错误都不是能力差异，调用方必须原样上抛。
 */
export const PROTOCOL_METHOD_NOT_FOUND_CODE = -32601;

const METHOD_NOT_FOUND_MESSAGE = /^Method not found: [^\s]+$/u;

export function isMethodNotFoundError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as { code?: unknown; message?: unknown };
  if (candidate.code === PROTOCOL_METHOD_NOT_FOUND_CODE) return true;
  return (
    typeof candidate.message === "string" && METHOD_NOT_FOUND_MESSAGE.test(candidate.message)
  );
}

/** agent 协议内部：只认结构化错误码，不把文案当能力差异。 */
export function hasMethodNotFoundCode(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === PROTOCOL_METHOD_NOT_FOUND_CODE
  );
}

/**
 * 服务调用边界：只对**指定方法**的“方法不存在”降级，避免其它方法的缺失或普通
 * 请求错误被误判成“当前能力不支持”。
 */
export function isMethodNotFoundFor(error: unknown, method: string): boolean {
  if (!isMethodNotFoundError(error)) return false;
  return (error as { message?: unknown }).message === `Method not found: ${method}`;
}
