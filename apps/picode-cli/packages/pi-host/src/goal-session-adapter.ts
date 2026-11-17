import type { AgentSession, ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { bindGoalContext } from "./goal-context.js";
import { lowestPiThought, piAssistantText } from "./pi-assistant-text.js";
import type { PiSessionPort } from "./types.js";

export function createGoalSessionAdapter(
  session: AgentSession,
  modelRuntime: ModelRuntime,
  onLastTurn: (completion: Promise<void>) => void,
  continueMessage: (text: string, current?: () => boolean) => Promise<void>,
): Required<Pick<PiSessionPort, "goalContext" | "goalContinue" | "goalVerify">> {
  const context = bindGoalContext(session);
  return {
    goalContext: context.persist,
    goalContinue: (text, current) => {
      if (!session.isIdle)
        return Promise.reject(new Error("goal continuation requires idle session"));
      return new Promise<void>((resolve, reject) => {
        let started = false;
        let finish!: () => void;
        let fail!: (error: unknown) => void;
        const completion = new Promise<void>((done, error) => {
          finish = done;
          fail = error;
        });
        // SDK 在 settled 回调内会推迟启动，sendCustomMessage 可提前返回；以原生事件结算。
        const stop = session.subscribe((event) => {
          if (event.type === "agent_start" && !started) {
            started = true;
            resolve();
          } else if (event.type === "agent_settled" && started) {
            stop();
            finish();
          }
        });
        onLastTurn(completion);
        void completion.catch(() => undefined);
        void continueMessage(text, current).catch((error: unknown) => {
          stop();
          fail(error);
          if (!started) reject(error);
        });
      });
    },
    goalVerify: async ({ prompt, system, signal }) => {
      signal.throwIfAborted();
      const model = session.model;
      if (!model) throw new Error("goal verification requires session model");
      const thought = lowestPiThought(model);
      const transcript = JSON.stringify(context.project(session.messages));
      let abort!: () => void;
      const cancelled = new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
        signal.addEventListener("abort", abort, { once: true });
      });
      try {
        const complete = async () => {
          let message: AssistantMessage | undefined;
          for await (const event of modelRuntime.streamSimple(
            model,
            {
              systemPrompt: system,
              messages: [
                {
                  role: "user",
                  content: `${prompt}\n\nSession conversation (JSON):\n${transcript}`,
                  timestamp: Date.now(),
                },
              ],
            },
            {
              ...(thought === "off" ? {} : { reasoning: thought }),
              signal,
              sessionId: session.sessionId,
            },
          )) {
            signal.throwIfAborted();
            if (event.type === "done") message = event.message;
            else if (event.type === "error") {
              throw new Error(event.error.errorMessage?.trim() || "模型请求失败。");
            }
          }
          signal.throwIfAborted();
          if (!message) throw new Error("模型响应缺少文本内容。");
          return piAssistantText(message);
        };
        return await Promise.race([complete(), cancelled]);
      } finally {
        signal.removeEventListener("abort", abort);
      }
    },
  };
}
