// 会话内容绑定引用的编解码。
//
// 引用只编码投影身份 (session, message, part, index)，不编码路径、资产 ref 或 mime。
// 读取方必须用当前会话投影重新证明来源；这里只负责成形状与长度上限，
// 引用本身不承担安全边界。
const REFERENCE_VERSION = 1;
const MAX_REFERENCE_CHARS = 512;

export interface AttachmentReferenceFields {
  sessionId: string;
  messageId: string;
  partId: string;
  index: number;
}

export interface ToolReferenceFields {
  sessionId: string;
  messageId: string;
  partId: string;
}

export function encodeAttachmentReference(fields: AttachmentReferenceFields): string {
  return Buffer.from(
    JSON.stringify({
      v: REFERENCE_VERSION,
      k: "a",
      s: fields.sessionId,
      m: fields.messageId,
      p: fields.partId,
      i: fields.index,
    }),
    "utf8",
  ).toString("base64url");
}

export function encodeToolReference(fields: ToolReferenceFields): string {
  return Buffer.from(
    JSON.stringify({
      v: REFERENCE_VERSION,
      k: "t",
      s: fields.sessionId,
      m: fields.messageId,
      p: fields.partId,
    }),
    "utf8",
  ).toString("base64url");
}

/** 解码失败返回 null：调用方把它翻译成 `content_reference_invalid`。 */
export function decodeAttachmentReference(raw: string): AttachmentReferenceFields | null {
  const payload = decodeReferencePayload(raw, "a");
  if (!payload) return null;
  if (
    !isNonEmptyString(payload.s) ||
    !isNonEmptyString(payload.m) ||
    !isNonEmptyString(payload.p)
  ) {
    return null;
  }
  if (typeof payload.i !== "number" || !Number.isInteger(payload.i) || payload.i < 0) return null;
  return { sessionId: payload.s, messageId: payload.m, partId: payload.p, index: payload.i };
}

/** 解码失败返回 null：调用方把它翻译成 `content_reference_invalid`。 */
export function decodeToolReference(raw: string): ToolReferenceFields | null {
  const payload = decodeReferencePayload(raw, "t");
  if (!payload) return null;
  if (
    !isNonEmptyString(payload.s) ||
    !isNonEmptyString(payload.m) ||
    !isNonEmptyString(payload.p)
  ) {
    return null;
  }
  return { sessionId: payload.s, messageId: payload.m, partId: payload.p };
}

function decodeReferencePayload(raw: string, kind: "a" | "t"): Record<string, unknown> | null {
  // 引用是插件可写载荷：先限制长度，避免对超大 base64 串做解码。
  if (raw.length === 0 || raw.length > MAX_REFERENCE_CHARS) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const payload = parsed as Record<string, unknown>;
  if (payload.v !== REFERENCE_VERSION || payload.k !== kind) return null;
  return payload;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}
