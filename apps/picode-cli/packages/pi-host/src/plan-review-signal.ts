/**
 * 暂留给未迁出 UI 设计模式（M2 将随 ui-design-mode.ts 一并清除）的标注审查通知判定。
 * 计划模式已完全由 `PluginGuiSessionHandle.beginReviewHold / settleReviewHold` 接管。
 */

/** annotate 审查的三种收口。 */
const ANNOTATION_NOTICE_PREFIXES = [
  "Annotation session closed.",
  "Annotation closed (no feedback).",
  "Annotation approved.",
];

/** 用户在审查页点了 Done：批准，或 Done 但没有可提交的批注。直接关页面不在其中。 */
const ANNOTATION_DONE_PREFIXES = ["Annotation approved.", "Annotation closed (no feedback)."];

const REVIEW_DISMISS_PREFIXES = [
  ...ANNOTATION_NOTICE_PREFIXES,
  "Code review session closed.",
  "Code review closed (no feedback).",
  "Message approved.",
];

/** 审查页关掉或没有新批注。工作中收口，但不另开一轮。 */
export function isPlannotatorReviewDismissed(message: string): boolean {
  return REVIEW_DISMISS_PREFIXES.some((prefix) => message.startsWith(prefix));
}

/** 这次通知是 annotate 审查收口，含用户直接关掉页面。 */
export function isAnnotationReviewNotice(message: string): boolean {
  return ANNOTATION_NOTICE_PREFIXES.some((prefix) => message.startsWith(prefix));
}

/** 用户点了 Done（批准或空批注）。UI 设计模式靠这条退场，直接关页面不算。 */
export function isAnnotationReviewDone(message: string): boolean {
  return ANNOTATION_DONE_PREFIXES.some((prefix) => message.startsWith(prefix));
}

export function textOfMessageContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part && typeof part === "object" && "text" in part && typeof part.text === "string") {
        return part.text;
      }
      return "";
    })
    .join("");
}
