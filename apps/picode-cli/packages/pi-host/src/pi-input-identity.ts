import { AsyncLocalStorage } from "node:async_hooks";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AgentSession, PromptOptions } from "@earendil-works/pi-coding-agent";
import {pluginContextSnapshotsSchema} from "@picode/shared";
import {
  attachmentRefSchema,
  conversationInputIntentSchema,
} from "@picode/shared/picode-protocol-v4";
import type { PiInputIdentity } from "./types.js";

/** 原文可被扩展改写；身份绑定实际消息对象，并在最终持久化前恢复。 */
export function bindPiInputIdentity(
  session: Pick<AgentSession, "agent" | "prompt" | "steer" | "followUp" | "sendCustomMessage">,
) {
  type Execution = { input?: PiInputIdentity; current: () => boolean; attached: boolean };
  type Submission = Execution & {
    completion: ReturnType<typeof Promise.withResolvers<void>>;
  };
  const scope = new AsyncLocalStorage<
    { submission: Execution; preflight: boolean; executed: boolean } | undefined
  >();
  const customExecutions = new WeakMap<object, Submission>();
  const submissions = new WeakMap<PromptOptions, Submission>();
  const identities = new WeakMap<object, PiInputIdentity>();
  let abortGeneration = 0;
  const assertCurrent = () => {
    const invocation = scope.getStore();
    if (invocation) invocation.executed = true;
    if (invocation?.submission.current() === false)
      throw new Error("Pi input preparation cancelled");
  };
  const tag = (message: { role: string }) => {
    const active = scope.getStore()?.submission;
    if (!active?.input || active.attached || message.role !== "user") return;
    identities.set(message, active.input);
    Object.assign(message, { picodeInput: active.input });
    active.attached = true;
  };
  const agentPrompt = session.agent.prompt.bind(session.agent);
  session.agent.prompt = ((message, images) => {
    // SDK input/before_agent_start 可等待；在真正执行前拒绝，异常由 SDK run finally 收口。
    assertCurrent();
    if (Array.isArray(message)) message.forEach(tag);
    else if (typeof message !== "string") tag(message);
    return typeof message === "string" ? agentPrompt(message, images) : agentPrompt(message);
  }) as typeof session.agent.prompt;
  const agentSteer = session.agent.steer.bind(session.agent);
  session.agent.steer = (message) => {
    assertCurrent();
    tag(message);
    agentSteer(message);
  };
  const agentFollowUp = session.agent.followUp.bind(session.agent);
  session.agent.followUp = (message) => {
    assertCurrent();
    tag(message);
    agentFollowUp(message);
  };
  const prompt = session.prompt.bind(session);
  const steer = session.steer.bind(session);
  const followUp = session.followUp.bind(session);
  const sendCustomMessage = session.sendCustomMessage.bind(session);
  const invoke = (text: string, options?: PromptOptions) => {
    const submission = options && submissions.get(options);
    const invocation = submission ? { submission, preflight: false, executed: false } : undefined;
    const pending = scope.run(invocation, () => prompt(text, options));
    if (submission) {
      void pending.then(() => {
        // SDK 在 settled 中提前返回并保留同一 options 重入；只有真正经过 preflight 的调用才能完成。
        if (invocation?.preflight) submission.completion.resolve();
      }, submission.completion.reject);
    }
    return pending;
  };
  // 精确识别 Host 的 options 对象以保留 SDK 自身重入；扩展自产输入不继承 ALS。
  session.prompt = invoke;
  session.steer = (...args) => scope.run(undefined, () => steer(...args));
  session.followUp = (...args) => scope.run(undefined, () => followUp(...args));
  session.sendCustomMessage = (message, options) => {
    const execution = customExecutions.get(message);
    const invocation = execution
      ? { submission: execution, preflight: false, executed: false }
      : undefined;
    const pending = scope.run(invocation, () => sendCustomMessage(message, options));
    if (execution) {
      void pending.then(() => {
        // settled 中提前返回尚未执行；同一 message 的实际重入必须结算原隐藏续轮。
        if (invocation?.executed) execution.completion.resolve();
      }, execution.completion.reject);
    }
    return pending;
  };
  return {
    cancelPending(): void {
      abortGeneration += 1;
    },
    sendCustomMessage(
      message: Parameters<AgentSession["sendCustomMessage"]>[0],
      options: Parameters<AgentSession["sendCustomMessage"]>[1] & { triggerTurn: true },
      current?: () => boolean,
    ) {
      const generation = abortGeneration;
      const execution: Submission = {
        attached: false,
        current: () => generation === abortGeneration && current?.() !== false,
        completion: Promise.withResolvers<void>(),
      };
      customExecutions.set(message, execution);
      void session.sendCustomMessage(message, options);
      return execution.completion.promise;
    },
    cancelSteering(input: Pick<PiInputIdentity, "sourceCommandId" | "clientId">): boolean {
      // Pi 1.5.0 只有清空整个队列的公开 API；只在此兼容边界同步撤回仍未被 drain 的实际对象。
      const sdk = session as unknown as {
        agent?: { steeringQueue?: { messages?: AgentMessage[] } };
        _steeringMessages?: string[];
        _emitQueueUpdate?: () => void;
      };
      const messages = sdk.agent?.steeringQueue?.messages;
      const texts = sdk._steeringMessages;
      if (
        !Array.isArray(messages) ||
        !Array.isArray(texts) ||
        typeof sdk._emitQueueUpdate !== "function"
      ) {
        throw Object.assign(new Error("Pi SDK steering cancellation is unavailable"), {
          reasonCode: "fault.command.guideCancellationUnavailable",
        });
      }
      const index = messages.findIndex((message) => {
        const identity = identities.get(message);
        return (
          identity?.sourceCommandId === input.sourceCommandId &&
          identity.clientId === input.clientId
        );
      });
      const message = messages[index];
      // SDK 已取走但 message_start 尚未发布时，也必须由消费获胜。
      if (!message || message.role !== "user") return false;
      const text =
        typeof message.content === "string"
          ? message.content
          : message.content
              .filter((part) => part.type === "text")
              .map((part) => part.text)
              .join("");
      const textIndex = texts.indexOf(text);
      messages.splice(index, 1);
      // 身份已由实际对象确定；展示镜像可能已被同文输入的 message_start 消耗，只在命中时同步。
      if (textIndex >= 0) texts.splice(textIndex, 1);
      try {
        sdk._emitQueueUpdate();
      } catch {
        // 队列撤回已完成；observer 异常不能让 HostQueue 留下无法重试的幽灵 GUIDE。
      }
      return true;
    },
    prompt(text: string, options: PromptOptions, input?: PiInputIdentity, current?: () => boolean) {
      const generation = abortGeneration;
      const submission: Submission = {
        input,
        current: () => generation === abortGeneration && current?.() !== false,
        attached: false,
        completion: Promise.withResolvers<void>(),
      };
      const sdkOptions: PromptOptions = {
        ...options,
        preflightResult(result) {
          const invocation = scope.getStore();
          if (invocation?.submission === submission) invocation.preflight = true;
          // started 位于 SDK 清理 try 之前；失效时不确认准入，等待 agent.prompt 的受保护拒绝。
          if (submission.current()) options.preflightResult?.(result);
          else if (result !== "started")
            submission.completion.reject(new Error("Pi input preparation cancelled"));
        },
      };
      submissions.set(sdkOptions, submission);
      void invoke(text, sdkOptions);
      return submission.completion.promise;
    },
    markGuided(message: object): void {
      // 仅在运行中轮次真实中途消费时标记 guided: true；同步更新 WeakMap 与消息对象，
      // 避免 message_end 扩展替换后再 restore 时把 guided 标志覆盖回旧值。
      const existing = identities.get(message);
      if (existing) {
        const guidedIdentity: PiInputIdentity = existing.guided
          ? existing
          : { ...existing, guided: true };
        identities.set(message, guidedIdentity);
        Object.assign(message, { picodeInput: guidedIdentity });
      }
    },
    restore(message: object): void {
      // message_end 替换会删除自定义字段；WeakMap 跟随原消息对象，写盘前恢复权威身份。
      const input = identities.get(message);
      if (input) Object.assign(message, { picodeInput: input });
    },
  };
}

export function readPiInputIdentity(value: unknown): PiInputIdentity | undefined {
  if (!value || typeof value !== "object") return undefined;
  const input = value as Record<string, unknown>;
  if (typeof input.sourceCommandId !== "string" || !input.sourceCommandId) return undefined;
  if (typeof input.clientId !== "string" || !input.clientId) return undefined;
  const attachments = attachmentRefSchema.array().safeParse(input.attachments);
  const intent = conversationInputIntentSchema.safeParse(input.conversationInputIntent);
  const snapshots=pluginContextSnapshotsSchema.safeParse(input.pluginReferences);
  if (
    input.conversationInputIntent !== undefined &&
    (!intent.success ||
      intent.data.sourceCommandId !== input.sourceCommandId ||
      intent.data.clientId !== input.clientId)
  )
    return undefined;
  return {
    ...(intent.success ? { conversationInputIntent: intent.data } : {}),
    ...(snapshots.success ? {pluginReferences:snapshots.data} : {}),
    sourceCommandId: input.sourceCommandId,
    clientId: input.clientId,
    ...(input.guided === true ? { guided: true as const } : {}),
    ...(attachments.success ? { attachments: attachments.data } : {}),
  };
}
