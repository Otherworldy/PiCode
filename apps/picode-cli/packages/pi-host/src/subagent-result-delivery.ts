import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { BackgroundSubagentNotification } from "./subagent-background.js";

const COMPLETION_ACTION =
  "Background subagent tool result: use the findings below and continue the already-authorized parent task unless the user has stopped or changed it. Report completion when the task is done.";
const HELD_ACTION =
  "The user stopped the parent task. Keep this background subagent result for the next user prompt; resume the stopped task only when asked.";

type ParentSession = Pick<
  AgentSession,
  "sendCustomMessage" | "isStreaming" | "isCompacting" | "waitForIdle" | "subscribe"
>;

/** 后台结果的投递边界；执行与结果队列仍由 Pi session 持有。 */
export function createSubagentResultDelivery(session: ParentSession) {
  let held = false;
  let closed = false;
  const notifications = new WeakMap<object, BackgroundSubagentNotification>();
  const sendCustomMessage = session.sendCustomMessage.bind(session);
  // SDK 会在 agent_settled 内暂存并重入同一个消息对象；每次实际执行都重读 Stop/关闭状态。
  session.sendCustomMessage = (message, options) => {
    const notification = notifications.get(message);
    if (!notification) return sendCustomMessage(message, options);
    if (closed) return Promise.resolve();
    message.content = `${held ? HELD_ACTION : COMPLETION_ACTION}\n\n${notification.text}`;
    return sendCustomMessage(message, { ...options, triggerTurn: !held });
  };
  const unsubscribe = session.subscribe((event) => {
    if (
      (event.type === "agent_settled" && event.aborted) ||
      (event.type === "compaction_start" && event.reason === "manual")
    )
      held = true;
  });
  return {
    hold() {
      held = true;
    },
    resume() {
      held = false;
    },
    async notify(notification: BackgroundSubagentNotification) {
      // 手动压缩不属于 streaming；此时启动请求会与压缩争写上下文，等 SDK 收口后再投递。
      if (session.isCompacting && !session.isStreaming) await session.waitForIdle();
      if (closed) return;
      const message: Parameters<AgentSession["sendCustomMessage"]>[0] = {
        customType: "picode_subagent_result",
        display: true,
        content: notification.text,
        details: notification.settlement,
      };
      notifications.set(message, notification);
      // followUp 要等父任务先答完；steer 在当前响应及整批工具结束后消费，不取消主请求。
      await session.sendCustomMessage(message, { triggerTurn: !held, deliverAs: "steer" });
    },
    dispose() {
      closed = true;
      unsubscribe();
    },
  };
}
