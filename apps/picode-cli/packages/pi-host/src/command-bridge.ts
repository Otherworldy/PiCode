import type { ModelSelection } from "@picode/contracts";
import { SSH_CHAT_REF_PREFIX, type AttachmentRef } from "@picode/shared/picode-protocol-v4";
import type { SshChatAttachments } from "./ssh-chat-attachments.js";
import type { HostQueue, QueueConsumerClaim } from "./host-queue.js";
import { configuredModelUnavailable } from "./model-configuration.js";
import {
  appendFileAttachments,
  loadPromptImages,
  promptAttachmentRefs,
  type PiPromptAttachment,
} from "./prompt-images.js";
import { registeredExtensionCommandText } from "./pi-slash-commands.js";
import type { PiInputIdentity, PiSessionPort } from "./types.js";

export type SendDelivery = "startNow" | "queue" | "guide";

/** 画面还在跑、或 Pi 正在压缩，都先入队。guide 只在这一轮真正在跑时 steer。 */
export function sendDelivery(input: {
  guide: boolean;
  phaseRunning: boolean;
  idle: boolean;
}): SendDelivery {
  if (input.guide && input.phaseRunning) return "guide";
  if (input.phaseRunning || !input.idle) return "queue";
  return "startNow";
}

/** Pi 自己还在跑。投影 phase 没跟上时也算忙，否则裸 prompt 会把进程打退出。 */
export function piSessionBusy(session: {
  isStreaming: boolean;
  isCompacting?: boolean;
  isIdle?: boolean;
}): boolean {
  return session.isStreaming || session.isCompacting === true || session.isIdle === false;
}

/**
 * 常驻池能不能卸掉这个会话。
 * 只看投影 phase 会把还在 streaming / 压缩 / 后台任务里的会话当空闲，
 * 拆掉后再点开只能冷恢复，界面停在「正在加载会话」。
 */
export function piHostBlocksResidency(input: {
  pi: { isStreaming: boolean; isCompacting?: boolean; isIdle?: boolean };
  phase?: string;
  activeWorkCount?: number;
  queuedCount?: number;
  branchSummary?: boolean;
  backgroundActive?: boolean;
  pendingInteraction?: boolean;
  runningSubagents?: number;
}): boolean {
  return (
    piSessionBusy(input.pi) ||
    input.branchSummary === true ||
    input.phase === "running" ||
    input.phase === "prewarming" ||
    (input.activeWorkCount ?? 0) > 0 ||
    (input.queuedCount ?? 0) > 0 ||
    input.backgroundActive === true ||
    input.pendingInteraction === true ||
    (input.runningSubagents ?? 0) > 0
  );
}

function queuedSelection(selection: SubmissionModel | undefined) {
  if (!selection?.providerId || !selection.modelId) return undefined;
  const options = {
    ...(selection.fastMode !== undefined ? { fastMode: selection.fastMode } : {}),
    ...(selection.thought ? { reasoningLevel: selection.thought } : {}),
    ...(selection.pluginConfiguration !== undefined
      ? { pluginConfiguration: selection.pluginConfiguration }
      : {}),
  };
  return {
    providerId: selection.providerId,
    modelId: selection.modelId,
    ...(Object.keys(options).length ? { options } : {}),
  };
}

export interface SubmissionModel {
  providerId: string;
  modelId: string;
  thought?: string;
  fastMode?: boolean;
  pluginConfiguration?: string;
}

function submissionModel(selection: ModelSelection): SubmissionModel {
  return {
    providerId: selection.providerId,
    modelId: selection.modelId,
    thought: selection.options?.reasoningLevel,
    fastMode: selection.options?.fastMode,
    pluginConfiguration: selection.options?.pluginConfiguration,
  };
}

export interface AdmitSendInput {
  text: string;
  clientId: string;
  commandId: string;
  delivery: SendDelivery;
  streaming: boolean;
  requireIdle?: boolean;
  consumer?: QueueConsumerClaim;
  modelSelection?: SubmissionModel;
  attachments?: PiPromptAttachment[];
  pluginReferences?: PiInputIdentity["pluginReferences"];
}

export type AdmitSendResult =
  | { kind: "prompt" }
  | { kind: "steer" }
  | { kind: "followUp" }
  | { kind: "handled" }
  | { kind: "queued"; queueItemId: string };

/** 扩展命令执行期间收 notify。会话忙时也走这里，不进用户队列。 */
export interface ExtensionCommandRunner {
  uiReady?: Promise<unknown>;
  run(command: string, execute: () => Promise<void>): Promise<void>;
}


export class CommandBridge {
  constructor(
    private readonly session: PiSessionPort,
    private readonly queue: HostQueue,
    private readonly applyModel?: (selection: SubmissionModel) => Promise<boolean | void>,
    private readonly noteAttachments?: (attachments: AttachmentRef[]) => void,
    private readonly extensionCommands?: ExtensionCommandRunner,
    private readonly resolveDeclarativeCommand?: (text: string) => Promise<string | undefined>,
    private readonly currentModel?: () => ModelSelection | undefined,
    private readonly sshChat?: SshChatAttachments,
  ) {}

  cancelGuide(queueItemId: string): boolean {
    const item = this.queue.snapshot().items.find((entry) => entry.queueItemId === queueItemId);
    if (!item || item.delivery.admitted !== "guide" || item.dispatch.state !== "reserved")
      return false;
    // SDK 已撤回、仅待账本收口时重试不得再次检查已空的 SDK 队列。
    if (item.cancelSettlementPending) return true;
    if (item.steer.state !== "steering") return false;
    // 不能只删 HostQueue：SDK 仍会消费它。撤回与取走在同一同步边界裁决。
    if (!this.session.cancelSteering?.(item)) return false;
    return Boolean(this.queue.markGuideCancellationPending(item.sourceCommandId));
  }

  async admitSend(input: AdmitSendInput): Promise<AdmitSendResult> {
    const refs=promptAttachmentRefs(input.attachments);
    if (!refs.some(r=>r.ref.startsWith(SSH_CHAT_REF_PREFIX))) return this.admitPrepared(input);
    if (!this.sshChat) throw Error("fault.attachment.sshChatScope");
    return this.sshChat.withAdmission(refs,`queue_${input.commandId}`,()=>this.admitPrepared(input));
  }

  private async admitPrepared(input: AdmitSendInput): Promise<AdmitSendResult> {
    const current = this.currentModel?.();
    const configuration = current?.options?.pluginConfiguration;
    const selected = input.modelSelection;
    if (current) {
      const sameModel = !selected || (
        selected.providerId === current.providerId && selected.modelId === current.modelId
      );
      // 入队时固定会话开关，旧客户端未传值也不能在出队时意外启用付费模式。
      input = {
        ...input,
        modelSelection: {
          ...(selected ?? submissionModel(current)),
          fastMode: selected?.fastMode ?? current.options?.fastMode ?? false,
          ...(sameModel && configuration !== undefined && selected?.pluginConfiguration === undefined
            ? { pluginConfiguration: configuration } : {}),
        },
      };
    }
    if (input.consumer && !this.queue.ownsConsumer(input.consumer)) throw this.consumerBusy();
    const extensionText = registeredExtensionCommandText(
      input.text,
      this.session.listSlashCommands?.(),
    );
    // 扩展问答通过另一条 RPC 回答，保留流式期间也能非阻塞执行的命令路径。
    if (extensionText && !input.requireIdle) return this.runExtension(input, extensionText, true);
    const consumer = input.consumer ?? this.queue.tryAcquireConsumer();
    if (!consumer) {
      if (input.requireIdle) throw this.consumerBusy();
      // Registry 正在读取模型/附件时 Pi 可能仍 idle；新输入只能排队，不能超车或 steer。
      return this.enqueue(input);
    }
    try {
      const busy = input.streaming || piSessionBusy(this.session);
      if (input.requireIdle && busy) throw this.consumerBusy();
      if (extensionText) return await this.runExtension(input, extensionText, false);
      if (!input.requireIdle && busy && input.delivery === "guide" && this.session.isStreaming) {
        const requested = input.modelSelection;
        // Pi 只在新 run 发 before_agent_start。配置改变时等到下一轮再应用，避免当前轮用旧绑定。
        if (requested?.pluginConfiguration !== undefined && (
          requested.providerId !== current?.providerId || requested.modelId !== current.modelId ||
          requested.pluginConfiguration !== configuration
        )) return this.enqueue(input);
        // GUIDE 已交付后仍由 HostQueue 持有可见事实；reserved 阻止普通 drain 重复投递。
        const item = this.queue.createItem({
          sourceCommandId: input.commandId,
          clientId: input.clientId,
          text: input.text,
          admitted: "guide",
          modelSelection: queuedSelection(input.modelSelection),
          attachments: promptAttachmentRefs(input.attachments),
          pluginReferences:input.pluginReferences,
        });
        this.queue.enqueue({
          ...item,
          dispatch: { state: "reserved" },
          steer: { state: "submitting" },
        });
        try {
          await this.useModel(input.modelSelection);
          const kind = await this.promptNow(
            "steer",
            input.text,
            input.attachments,
            false,
            undefined,
            {
              sourceCommandId: input.commandId,
              clientId: input.clientId,
              ...(input.pluginReferences?{pluginReferences:input.pluginReferences}:{}),
            },
          );
          if (kind === "handled") this.queue.consume(input.commandId);
          else this.queue.markSteering(input.commandId);
          return { kind };
        } catch (error) {
          this.queue.consume(input.commandId);
          throw error;
        }
      }
      if (!input.requireIdle && (busy || input.delivery === "queue")) return this.enqueue(input);
      await this.useModel(input.modelSelection);
      const text = await this.expandDeclarativeCommand(input.text);
      const kind = await this.promptNow("prompt", text, input.attachments, false, undefined, {
        ...(input.pluginReferences?{pluginReferences:input.pluginReferences}:{}),
        sourceCommandId: input.commandId,
        clientId: input.clientId,
      });
      return { kind };
    } finally {
      if (!input.consumer) consumer.release();
    }
  }

  private enqueue(input: AdmitSendInput): AdmitSendResult {
    const item = this.queue.createItem({
      sourceCommandId: input.commandId,
      clientId: input.clientId,
      text: input.text,
      admitted: "queue",
      modelSelection: queuedSelection(input.modelSelection),
      attachments: promptAttachmentRefs(input.attachments),
      pluginReferences:input.pluginReferences,
    });
    this.queue.enqueue(item);
    return { kind: "queued", queueItemId: item.queueItemId };
  }

  private consumerBusy(): Error {
    return Object.assign(new Error("Pi queue consumer requires an idle admission"), {
      reasonCode: "guard.queuePromotionBusy",
    });
  }

  private async runExtension(
    input: AdmitSendInput,
    text: string,
    allowBusy: boolean,
  ): Promise<AdmitSendResult> {
    await this.extensionCommands?.uiReady;
    if (!allowBusy && piSessionBusy(this.session)) throw this.consumerBusy();
    const command = /^\/([^\s]+)/.exec(text)?.[1] ?? "";
    const admitted = allowBusy ? undefined : Promise.withResolvers<void>();
    const execute = () =>
      this.promptNow("prompt", text, input.attachments, allowBusy, admitted?.resolve).then(
        () => undefined,
      );
    const pending = this.extensionCommands
      ? this.extensionCommands.run(command, execute)
      : execute();
    // idle-only 扩展先完成附件准备及最终 busy 检查；调用 Pi 后即返回，问卷仍由另一条 RPC 继续。
    void pending.catch((error: unknown) => admitted?.reject(error));
    await admitted?.promise;
    return { kind: "handled" };
  }

  async drainNext(): Promise<boolean> {
    if (!this.queue.canAutoDrain || piSessionBusy(this.session)) return false;
    const consumer = this.queue.tryAcquireConsumer();
    if (!consumer) return false;
    try {
      const item = this.queue.shift();
      if (!item) return false;
      const selected = item.modelSelection;
      try {
        if (item.kind !== "sendText") throw new Error(`Unsupported queued input: ${item.kind}`);
        await this.useModel(selected ? submissionModel(selected) : undefined);
        const text = await this.expandDeclarativeCommand(item.text);
        await this.promptNow("prompt", text, item.attachments, false, undefined, {
          ...(item.pluginReferences?{pluginReferences:item.pluginReferences}:{}),
          sourceCommandId: item.sourceCommandId,
          clientId: item.clientId,
        });
        return true;
      } catch (error) {
        this.queue.unshift(item);
        throw error;
      }
    } finally {
      consumer.release();
    }
  }

  private async promptNow(
    kind: "prompt" | "steer",
    text: string,
    attachments: readonly PiPromptAttachment[] | undefined,
    allowBusy = false,
    onPromptInvoked?: () => void,
    identity?: PiInputIdentity,
  ): Promise<"prompt" | "steer" | "handled"> {
    const refs = promptAttachmentRefs(attachments);
    const prepared = attachments && await Promise.all(attachments.map(async item => {
      if(!item.ref?.startsWith(SSH_CHAT_REF_PREFIX))return item;
      if(!this.sshChat)throw Error("fault.attachment.sshChatScope");
      return this.sshChat.resolve({ref:item.ref});
    }));
    const body = await appendFileAttachments(text, prepared);
    const images = await loadPromptImages(prepared);
    const options = {
      ...(images.length > 0 ? { images } : {}),
      ...(identity ? { picodeInput: { ...identity, attachments: refs } } : {}),
      ...(kind === "steer" ? { streamingBehavior: "steer" as const } : {}),
    };
    // 附件和 SDK input handler 都可能跨过原轮次结束，最终忙闲交给 SDK prompt 判断。
    // 已交给 SDK 的 GUIDE 不能在空闲时再次裸 steer，否则只入队却不会唤起运行。
    if (kind !== "steer" && !allowBusy && piSessionBusy(this.session)) {
      throw Object.assign(new Error("pi prompt rejected: already streaming"), {
        reasonCode: "guard.queuePromotionBusy",
      });
    }
    if (refs.length > 0 && !identity) this.noteAttachments?.(refs);
    const pending = this.session.prompt(body, Object.keys(options).length ? options : undefined);
    onPromptInvoked?.();
    const accepted = await pending;
    if (accepted === "handled") return "handled";
    if (accepted === "queued") return "steer";
    if (!accepted) {
      if (refs.length > 0) this.noteAttachments?.([]);
      throw new Error("pi prompt rejected");
    }
    return "prompt";
  }

  private async expandDeclarativeCommand(text: string): Promise<string> {
    // 在真实投递时才展开。排队期间撤权后，旧的命令正文不得送到 Pi。
    if (!text.trimStart().startsWith("/")) return text;
    return (await this.resolveDeclarativeCommand?.(text)) ?? text;
  }

  private async useModel(selection: SubmissionModel | undefined): Promise<void> {
    if (!selection) return;
    if (!selection.providerId || !selection.modelId || !this.applyModel) {
      if (selection.pluginConfiguration !== undefined)
        throw configuredModelUnavailable(selection.providerId, selection.modelId);
      return;
    }
    const applied = await this.applyModel(selection);
    if (applied === false) {
      if (selection.pluginConfiguration !== undefined)
        throw configuredModelUnavailable(selection.providerId, selection.modelId);
      // 普通选模沿用目录抖动时的 admission 兼容行为。
      console.warn("pi-host submission model not applied", {
        providerId: selection.providerId,
        modelId: selection.modelId,
      });
    }
  }

  async stop(): Promise<void> {
    await this.session.abort();
  }

  async compact(): Promise<void> {
    await this.session.compact();
  }

  syncFollowupMode(mode: "queue" | "guide"): void {
    this.session.setSteeringMode?.(mode === "guide" ? "all" : "one-at-a-time");
    this.session.setFollowUpMode?.(mode === "queue" ? "one-at-a-time" : "all");
    this.queue.followupMode = mode;
  }
}
