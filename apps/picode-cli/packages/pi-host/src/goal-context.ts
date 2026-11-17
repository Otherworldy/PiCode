import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AgentSession } from "@earendil-works/pi-coding-agent";

/** Goal 控制事实留在原生 JSONL；模型投影放在工具结果之后，避免拆开调用/结果对。 */
export function bindGoalContext(session: AgentSession) {
  const manager = session.sessionManager;
  const project = (messages: AgentMessage[]): AgentMessage[] => {
    const latest = manager
      .getBranch()
      .findLast(
        (entry) =>
          (entry.type === "custom_message" && entry.customType === "goal-state") ||
          (entry.type === "custom" &&
            entry.customType === "goal-state" &&
            typeof (entry.data as { content?: unknown } | undefined)?.content === "string"),
      );
    if (!latest || (latest.type !== "custom" && latest.type !== "custom_message")) return messages;
    const content =
      latest.type === "custom_message"
        ? latest.content
        : (latest.data as { content: string }).content;
    return [
      ...messages.filter(
        (message) => message.role !== "custom" || message.customType !== "goal-state",
      ),
      {
        role: "custom",
        customType: "goal-state",
        content,
        display: false,
        timestamp: Date.parse(latest.timestamp),
      },
    ];
  };
  const previous = session.agent.transformContext;
  session.agent.transformContext = async (messages, signal) =>
    project(previous ? await previous(messages, signal) : messages);
  return {
    project,
    async persist(content: string): Promise<void> {
      // SDK 默认让空会话只留内存；显式 flush 后，append 失败才有原生回滚和可重试结果。
      manager.flush();
      manager.appendCustomEntry("goal-state", { content });
    },
  };
}
