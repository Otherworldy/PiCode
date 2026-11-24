/**
 * 会话选段的交付块（`# userselect:`）语法：唯一一份实现。
 *
 * 「用户明确交付了这段正文」这个事实归权威会话转录所有：composer 把它拼进用户消息正文，
 * 随之一起落盘。渲染器拼接（`packages/ui/src/lib/conversationSelectionReference.ts`）与 Host
 * 解析（`native-plugin-session-selection.ts`）都调这里，不各写一套正则——两份实现对同一份落盘
 * 正文给出不同解释是禁止的。
 *
 * 条目只有两种形状：`{ text }` 与 `{ path, text }`。带 `path` 的是文件选段，属于
 * `workspace.selection.read` 的资源作用域授权，会话选区读取不发布它。
 */

/** 一次最多交付的选段条数：UI 上限与 Host 发布上限同一来源。 */
export const CONVERSATION_SELECTION_MAX_COUNT = 8;
/** 单条选段正文上限（UI 侧拒绝更长的选段）。 */
export const CONVERSATION_SELECTION_MAX_TEXT_LENGTH = 8_000;
/** 一次交付的正文总长上限（UI 侧拒绝更长的累积）。 */
export const CONVERSATION_SELECTION_MAX_TOTAL_LENGTH = 16_000;

export interface DeliveredConversationSelection {
  text: string;
  /** 文件选段的工作区相对路径；会话正文选段没有该字段。 */
  path?: string;
}

export type ParsedDeliveredConversationSelections =
  | {
      readonly status: "delivered";
      /** 去掉交付块之后的用户可见正文。 */
      readonly visibleContent: string;
      /** 块内合法条目，保持原顺序；非法条目已被丢弃。 */
      readonly selections: readonly DeliveredConversationSelection[];
    }
  | {
      /** 正文里没有可读的交付块：整段正文原样保留。 */
      readonly status: "absent";
      readonly visibleContent: string;
    };

const BLOCK_HEADER = "# userselect:";
const BLOCK_FENCE = "userselect";
/** 交付块只作为尾部块出现（与 composer 的拼接顺序一致）。 */
const BLOCK_PATTERN = /(?:\n\n)?# userselect:\n```userselect\n([\s\S]*?)\n```\s*$/;

/** 拼出交付块本身（不含前面的正文）；调用方决定是否用空行分隔。 */
export function formatDeliveredConversationSelectionsBlock(
  selections: readonly Pick<DeliveredConversationSelection, "text" | "path">[],
): string {
  return [
    BLOCK_HEADER,
    `\`\`\`${BLOCK_FENCE}`,
    JSON.stringify(selections.map(({ text, path }) => (path?.trim() ? { path, text } : { text }))),
    "```",
  ].join("\n");
}

/**
 * 从一段用户消息正文里读出交付块。
 *
 * 没有块、块无法解析或条目整体不成数组时都回答 `absent`：调用方按「没有交付」处理，不猜测
 * 部分内容。逐条非法（不是对象、`text` 不是字符串、带未知字段）只丢该条，不影响同块其它条目。
 */
export function parseDeliveredConversationSelections(
  text: string,
): ParsedDeliveredConversationSelections {
  const match = text.match(BLOCK_PATTERN);
  if (!match) return { status: "absent", visibleContent: text };
  const items = parseItems(match[1] ?? "[]");
  if (!items) return { status: "absent", visibleContent: text };
  return {
    status: "delivered",
    selections: items,
    visibleContent: text.slice(0, match.index).trimEnd(),
  };
}

function parseItems(json: string): DeliveredConversationSelection[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const selections: DeliveredConversationSelection[] = [];
  for (const value of parsed) {
    const selection = parseItem(value);
    if (selection) selections.push(selection);
  }
  return selections;
}

function parseItem(value: unknown): DeliveredConversationSelection | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = value as { text?: unknown; path?: unknown };
  if (typeof candidate.text !== "string") return null;
  if (!Object.keys(value).every((key) => key === "text" || key === "path")) return null;
  if (!("path" in value)) return { text: candidate.text };
  if (typeof candidate.path !== "string" || candidate.path.trim().length === 0) return null;
  return { path: candidate.path, text: candidate.text };
}
