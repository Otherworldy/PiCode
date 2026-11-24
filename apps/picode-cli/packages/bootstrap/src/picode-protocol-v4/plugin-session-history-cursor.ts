// 插件历史分页/搜索游标的编解码与校验。
//
// 游标必须绑定查询、分支与内容源：跨查询、跨分支、跨源或前缀被改写时返回恢复错误，
// 不能把来自不同分支/不同源的页拼成同一份结果（OpenSpec 3.3 场景「游标过期或分支改变」）。
// 前缀指纹只用来识别历史版本变化，不承担安全边界——拼接防护由「锚点必须存在于
// 当前分支」加「前缀指纹必须一致」共同保证，游标本身从不携带物理路径。
//
// 页尾位置绑定完整前缀的指纹，不把来源控制的长 ID 编进游标。
import { NATIVE_PLUGIN_HISTORY_MAX_CURSOR_CHARS } from "@picode/shared";
import { z } from "zod";

/** 游标编码版本：载荷形状（查询/源/分支/锚点/前缀）变化时递增。 */
export const PLUGIN_SESSION_HISTORY_CURSOR_VERSION = 3 as const;

/** 游标是插件可写载荷：先限制长度，避免对超大 base64 串做解码。 */
export const PLUGIN_SESSION_HISTORY_MAX_CURSOR_CHARS = NATIVE_PLUGIN_HISTORY_MAX_CURSOR_CHARS;

export type PluginSessionHistoryCursorKind = "page" | "search";

/** 内容源种类：`active` = 已加载会话的 V4 投影行，`durable` = 持久 transcript。 */
export type PluginSessionHistorySourceKind = "active" | "durable" | "jsonl";

const cursorPayloadSchema = z
  .object({
    v: z.literal(PLUGIN_SESSION_HISTORY_CURSOR_VERSION),
    /** 查询种类：分页与搜索的游标不可互换。 */
    k: z.enum(["page", "search"]),
    /** 规范化查询词；分页为空串。 */
    q: z.string(),
    /** 内容源种类；锚点身份按源解释，跨源游标一律拒绝。 */
    src: z.enum(["active", "durable", "jsonl"]),
    s: z.string().min(1),
    /** 活跃分支代次（rewind 提交次数）。 */
    g: z.number().int().nonnegative(),
    /** 上一页最后一条条目在可见前缀中的位置。 */
    a: z.number().int().nonnegative(),
    /** 该消息及之前可见历史前缀的指纹。 */
    h: z.string().min(1),
  })
  .strict();

type CursorPayload = z.infer<typeof cursorPayloadSchema>;

export interface PluginSessionHistoryCursorFields {
  kind: PluginSessionHistoryCursorKind;
  query: string;
  sourceKind: PluginSessionHistorySourceKind;
  sessionId: string;
  branchGeneration: number;
  anchorIndex: number;
  prefixFingerprint: string;
}

export function encodeHistoryCursor(fields: PluginSessionHistoryCursorFields): string {
  const payload: CursorPayload = {
    v: PLUGIN_SESSION_HISTORY_CURSOR_VERSION,
    k: fields.kind,
    q: fields.query,
    src: fields.sourceKind,
    s: fields.sessionId,
    g: fields.branchGeneration,
    a: fields.anchorIndex,
    h: fields.prefixFingerprint,
  };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

/** 解码失败返回 null：调用方把它翻译成 `history_cursor_malformed`。 */
export function decodeHistoryCursor(raw: string): PluginSessionHistoryCursorFields | null {
  if (raw.length === 0 || raw.length > PLUGIN_SESSION_HISTORY_MAX_CURSOR_CHARS) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const result = cursorPayloadSchema.safeParse(parsed);
  if (!result.success) return null;
  return {
    kind: result.data.k,
    query: result.data.q,
    sourceKind: result.data.src,
    sessionId: result.data.s,
    branchGeneration: result.data.g,
    anchorIndex: result.data.a,
    prefixFingerprint: result.data.h,
  };
}

/**
 * 可见历史前缀指纹（FNV-1a 64 位）。
 * 只覆盖已发布条目的 id 顺序：追加新消息不改写前缀，rewind/裁剪/重写会改写它。
 */
export function fingerprintMessageIds(messageIds: readonly string[]): string {
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  let hash = 0xcbf29ce484222325n;
  for (const id of messageIds) {
    // 先加入长度，使 ID 中的任意字符都不能被误当作元素边界。
    hash = ((hash ^ BigInt(id.length)) * prime) & mask;
    for (let index = 0; index < id.length; index += 1) {
      hash = ((hash ^ BigInt(id.charCodeAt(index))) * prime) & mask;
    }
  }
  return hash.toString(16).padStart(16, "0");
}
