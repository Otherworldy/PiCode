// ── 旧协议兼容面（过渡期）──────────────────────────────
// 可见消息投影函数。
// 消费者：zcodeTaskServiceAdapter/picodeSessionProjection/zcodeTaskIndexSyncer、
// CLI bootstrap session-mapper。textFromZCodeMessageParts 已迁
// zcode-protocol-legacy-types.ts（幸存面）。本文件与旧投影栈同生命周期。
import {
  getConversationMessageProjectionPolicy,
  isZCodeGoalContinuationReminderText,
} from "./conversation-message-projection-policy.js";
import {
  type ZCodeMessageWithParts,
  textFromZCodeMessageParts,
} from "./picode-protocol-legacy-types.js";

const SUBAGENT_MESSAGE_SOURCE = "subagent_message";

export function isZCodeModelOnlySyntheticUserMessage(message: ZCodeMessageWithParts): boolean {
  if (
    message.info.role === "user" &&
    (String(message.info.source ?? "") === SUBAGENT_MESSAGE_SOURCE ||
      String(message.info.metadata?.["source"] ?? "") === SUBAGENT_MESSAGE_SOURCE ||
      message.parts.some(
        (part) =>
          part.type === "text" &&
          String(part.metadata?.["source"] ?? "") === SUBAGENT_MESSAGE_SOURCE,
      ))
  ) {
    return true;
  }
  const policy = getConversationMessageProjectionPolicy(message);
  return policy === "providerContextOnly" || policy === "hiddenSynthetic";
}

export function isZCodeCompactSummaryMessage(message: ZCodeMessageWithParts): boolean {
  return (
    message.info.role === "user" &&
    message.parts.some((part) => {
      if (part.type !== "compaction") {
        return false;
      }
      const timelineStatus = part.metadata?.["timelineStatus"];
      // compact summary user message 是压缩后的模型上下文，不是用户可见输入。
      // 真正要渲染成 timeline 的 lifecycle part 会带 timelineStatus，并且由 assistant message 承载。
      return typeof timelineStatus !== "string";
    })
  );
}

export function getZCodeUserVisibleMessages(
  messages: readonly ZCodeMessageWithParts[],
): ZCodeMessageWithParts[] {
  const visibleMessages: ZCodeMessageWithParts[] = [];
  for (const message of messages) {
    if (isZCodeModelOnlySyntheticUserMessage(message) || isZCodeCompactSummaryMessage(message)) {
      // 后台任务、子 agent、rewind 通知、compact summary 及历史遗留内部提醒
      // 都是 runtime 注入给模型继续推理的上下文，不是用户真实 query；可见投影必须过滤，
      // 避免快照/远控恢复时渲染成右侧用户气泡或挤占 timeline 位置。
      continue;
    }
    visibleMessages.push(message);
  }
  return visibleMessages;
}

/** 单独一条斜杠命令是控制动作，不是会话要办的事。与 pi-host isControlCommandTitle 同一条规则。 */
export function isBareSlashCommandTitle(text: string): boolean {
  return /^\/\S+$/u.test(text.trim());
}

export function resolveZCodeVisibleSessionTitle(input: {
  title?: string;
  messages: readonly ZCodeMessageWithParts[];
  fallback?: string;
}): string {
  const normalizedTitle = input.title?.trim() ?? "";
  // 计划模式先发 /plannotator-plan-mode，并被写成 first_input。
  // 它不是用户要办的事，不能挡住后面的真实输入；同时过滤旧会话遗留的内部 system-reminder 标题。
  if (
    normalizedTitle &&
    !isBareSlashCommandTitle(normalizedTitle) &&
    !isZCodeGoalContinuationReminderText(normalizedTitle)
  ) {
    return normalizedTitle;
  }

  const firstUser = input.messages.find((message) => {
    if (message.info.role !== "user") return false;
    if (getConversationMessageProjectionPolicy(message) !== "realUserInput") return false;
    const text = textFromZCodeMessageParts(message.parts).trim();
    return text.length > 0 && !isBareSlashCommandTitle(text);
  });
  const firstUserText = textFromZCodeMessageParts(firstUser?.parts ?? []).trim();
  if (firstUserText) {
    return firstUserText.slice(0, 80);
  }

  return input.fallback ?? "New session";
}
