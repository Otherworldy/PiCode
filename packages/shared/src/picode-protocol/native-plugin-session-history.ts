import { z } from "zod";

export const NATIVE_PLUGIN_HISTORY_MAX_QUERY_CHARS = 200;
export const NATIVE_PLUGIN_HISTORY_MAX_CURSOR_CHARS = 4096;
export const NATIVE_PLUGIN_HISTORY_MAX_PAGE_SIZE = 50;
export const NATIVE_PLUGIN_HISTORY_MAX_ENTRY_TEXT_CHARS = 4000;

const cursor = z.string().min(1).max(NATIVE_PLUGIN_HISTORY_MAX_CURSOR_CHARS);
const query = z.string().max(NATIVE_PLUGIN_HISTORY_MAX_QUERY_CHARS);
const paging = { cursor: cursor.optional(), limit: z.number().optional() };

export const zcodeNativePluginHistoryRequestSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("overview") }),
  z.strictObject({ kind: z.literal("page"), ...paging }),
  z.strictObject({ kind: z.literal("search"), query, ...paging }),
]);
export type ZCodeNativePluginHistoryRequest = z.infer<typeof zcodeNativePluginHistoryRequestSchema>;

const count = z.number().int().nonnegative();
const entityId = z.string().min(1).max(4096);
const entry = z.strictObject({
  messageId: entityId,
  role: z.enum(["user", "assistant"]),
  text: z.string().max(NATIVE_PLUGIN_HISTORY_MAX_ENTRY_TEXT_CHARS),
  truncated: z.boolean(),
  createdAt: z.number(),
});
const entries = z.array(entry).max(NATIVE_PLUGIN_HISTORY_MAX_PAGE_SIZE);
const historyBase = z.strictObject({
  sessionId: entityId,
  branch: z.strictObject({
    generation: count,
    cutAfterMessageId: entityId.nullable(),
    version: z.string().min(1).max(256),
  }),
  availability: z.strictObject({
    content: z.literal("visible-text-only"),
    excludedContent: z
      .tuple([z.literal("reasoning"), z.literal("tool"), z.literal("attachment")])
      .readonly(),
    omittedMessageCount: count,
  }),
});
const continuation = { hasMore: z.boolean(), nextCursor: cursor.nullable() };

export const zcodeNativePluginHistoryResultSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("overview"),
    overview: historyBase.extend({
      title: z.string().max(4096),
      updatedAt: z.number(),
      totalEntries: count,
      userEntries: count,
      assistantEntries: count,
    }),
  }),
  z.strictObject({
    kind: z.literal("page"),
    page: historyBase.extend({ entries, totalEntries: count, ...continuation }),
  }),
  z.strictObject({
    kind: z.literal("search"),
    page: historyBase.extend({ query, matches: entries, totalMatches: count, ...continuation }),
  }),
  z.strictObject({
    kind: z.literal("error"),
    code: z.enum([
      "history_cursor_malformed",
      "history_cursor_query_mismatch",
      "history_cursor_branch_changed",
      "history_cursor_history_changed",
    ]),
    recovery: z.strictObject({ requery: z.literal(true), cursor: z.null() }),
  }),
]);
export type ZCodeNativePluginHistoryResult = z.infer<typeof zcodeNativePluginHistoryResultSchema>;
