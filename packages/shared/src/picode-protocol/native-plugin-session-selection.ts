import { z } from "zod";

/**
 * 会话用户选区读取（`session.selection.read`）的公开 DTO。
 *
 * 载荷是严格空对象：会话、行号、消息 ID、工作区分支、插件、附件与时间范围都没有入口。
 * 结果只有「最一次显式交付」：交付行身份、逐条被证明过的可见正文选段与被排除条数。
 *
 * 不发布的字段（显式不存在，而不是留空）：文件路径、行号、transcript 内部锚点、附件引用、
 * 思考与工具载荷、被排除条目的内容与原因。`excludedCount` 只有数量。
 */
import { CONVERSATION_SELECTION_MAX_COUNT } from "../conversation-selection-delivery.js";
import { NATIVE_PLUGIN_HISTORY_MAX_ENTRY_TEXT_CHARS } from "./native-plugin-session-history.js";

export const NATIVE_PLUGIN_SELECTION_MAX_ENTRIES = CONVERSATION_SELECTION_MAX_COUNT;

const entityId = z.string().min(1).max(4096);

/** 一条被证明过的选段：`messageId` 是证据行身份（与 `session.read` 同一表达式）。 */
export const zcodeNativePluginSessionSelectionEntrySchema = z
  .strictObject({
    messageId: entityId,
    role: z.enum(["user", "assistant"]),
    text: z.string().max(NATIVE_PLUGIN_HISTORY_MAX_ENTRY_TEXT_CHARS),
    truncated: z.boolean(),
  })
  .strict();

export type ZCodeNativePluginSessionSelectionEntry = z.infer<
  typeof zcodeNativePluginSessionSelectionEntrySchema
>;

export const zcodeNativePluginSessionSelectionResultSchema = z.discriminatedUnion("kind", [
  /** 活跃分支上没有可读的显式交付：插件不能据此推断任何正文。 */
  z.strictObject({ kind: z.literal("empty") }),
  z.strictObject({
    kind: z.literal("selection"),
    sessionId: entityId,
    /** 交付行（用户在会话里点击「加入当前任务」的那条真实用户消息）。 */
    delivery: z.strictObject({ messageId: entityId, createdAt: z.number() }),
    selections: z
      .array(zcodeNativePluginSessionSelectionEntrySchema)
      .max(NATIVE_PLUGIN_SELECTION_MAX_ENTRIES),
    /** 证明不了或不该发布的条目数（文件选段、空文本、重复、超限）。只有数量，没有内容。 */
    excludedCount: z.number().int().nonnegative(),
  }),
]);

export type ZCodeNativePluginSessionSelectionResult = z.infer<
  typeof zcodeNativePluginSessionSelectionResultSchema
>;
