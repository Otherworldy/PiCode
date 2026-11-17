import type {
  AgentSession,
  SessionBeforeCompactEvent,
  CompactionResult,
  ModelRuntime,
} from "@earendil-works/pi-coding-agent";
import type { SessionUsageState } from "@picode/shared/picode-protocol-v4";
import {
  readCompactionModelSettings,
  subscribeCompactionModelSettings,
} from "./compaction-model-settings.js";

type SessionModel = NonNullable<AgentSession["model"]>;
type DefaultCompaction = (
  preparation: SessionBeforeCompactEvent["preparation"],
  model: SessionModel,
  customInstructions: string | undefined,
  signal: AbortSignal,
  reason: "manual" | "threshold" | "overflow",
) => Promise<CompactionResult>;

/** SDK 1.5.0 的手动与自动压缩共用此入口；只换摘要模型，保留原生认证、重试与插件优先级。 */
export async function bindCompactionModel(
  session: AgentSession,
  runtime: ModelRuntime,
  agentDir: string,
) {
  const internals = session as unknown as { _runDefaultCompaction?: DefaultCompaction };
  // 独立模型是可选能力；旧 SDK 缺少边界时不能连未配置的普通会话也阻断。
  const original =
    typeof internals._runDefaultCompaction === "function"
      ? internals._runDefaultCompaction
      : undefined;
  let settings: Awaited<ReturnType<typeof readCompactionModelSettings>> = {};
  let settingsRevision = 0;
  const listeners = new Set<() => void>();
  const stop = subscribeCompactionModelSettings(agentDir, (next) => {
    settingsRevision += 1;
    settings = next;
    for (const listener of listeners) listener();
  });
  const refresh = async () => {
    const revision = settingsRevision;
    const next = await readCompactionModelSettings(agentDir);
    // 配置保存通知可能先于旧文件读取完成，旧读不能覆盖较新的持久配置。
    if (revision === settingsRevision) settings = next;
  };
  try {
    await refresh();
  } catch (error) {
    stop();
    throw error;
  }
  const configured = () =>
    original && settings.provider && settings.model
      ? runtime.getModel(settings.provider, settings.model)
      : undefined;
  if (original) {
    internals._runDefaultCompaction = async (preparation, model, instructions, signal, reason) => {
      await refresh();
      signal.throwIfAborted();
      return original.call(
        session,
        preparation,
        configured() ?? model,
        instructions,
        signal,
        reason,
      );
    };
  }
  return {
    current(): SessionUsageState["compactionModel"] {
      const chosen = configured();
      const model = chosen ?? session.model;
      return model
        ? {
            providerId: model.provider,
            modelId: model.id,
            source: chosen ? "configured" : "session",
          }
        : undefined;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      stop();
      listeners.clear();
      if (original) internals._runDefaultCompaction = original;
    },
  };
}
