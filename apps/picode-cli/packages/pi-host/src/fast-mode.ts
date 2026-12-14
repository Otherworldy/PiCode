import { lazyStream, type AssistantMessageEvent } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

export function supportsFastMode(api: string): boolean {
  return ["openai-responses", "openai-codex-responses", "openai-completions"].includes(api);
}

function rejectsPriority(message: string): boolean {
  return (
    /\b(?:unsupported|unknown|unrecognized|unexpected|invalid|disallowed)\s+(?:(?:request\s+)?(?:parameter|argument|field|key|value)(?:\s+(?:for|supplied))?\s*)?[:=]?\s*['"`]?service_tier\b/i.test(
      message,
    ) ||
    /\bservice_tier\b['"`]?\s*(?:[:=]\s*['"`]?priority['"`]?)?\s*(?:is\s+)?(?:unsupported|invalid|unknown|not (?:supported|allowed|available|permitted)|cannot be used)\b/i.test(
      message,
    ) ||
    /(?:\bdoes not support|\bdoesn't support|不支持)\s*['"`]?service_tier\b/i.test(message) ||
    // 网关可能同时返回多项校验错误，参数和拒绝码必须来自同一个对象。
    (message.match(/\{[^{}]*\}/g) ?? []).some((entry) => {
      try {
        const error = JSON.parse(entry);
        return error.param === "service_tier" &&
          ["unsupported_parameter", "unknown_parameter", "invalid_value", "unsupported_value"].includes(error.code);
      } catch {
        return false;
      }
    })
  );
}

export function createFastMode(
  runtime: ModelRuntime,
  primaryAgent: () => { signal?: AbortSignal; sessionId?: string } | undefined,
) {
  let enabled = false;
  const rejected = new Set<string>();
  const listeners = new Set<() => void>();
  const key = (provider: string, model: string) => JSON.stringify([provider, model]);
  const ports = {
    setFastMode(value: boolean) {
      enabled = value;
    },
    isFastModeRejected(provider: string, model: string) {
      return rejected.has(key(provider, model));
    },
    onFastModeRejected(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  const streamSimple: ModelRuntime["streamSimple"] = (model, context, options) => {
    // Pi 1.7 主循环沿用当前 Agent 的 signal，压缩、分支摘要与缓存预热各用独立的 signal。
    const agent = primaryAgent();
    if (
      !enabled ||
      !options?.signal ||
      options.signal !== agent?.signal ||
      options.sessionId !== agent.sessionId ||
      !supportsFastMode(model.api) ||
      ports.isFastModeRejected(model.provider, model.id)
    ) {
      return runtime.streamSimple(model, context, options);
    }
    const { signal, onPayload } = options;
    let injected = false;
    const request = (priority: boolean) =>
      runtime.streamSimple(model, context, {
        ...options,
        onPayload: async (raw, actual) => {
          const transformed = await onPayload?.(raw, actual);
          const payload = transformed === undefined ? raw : transformed;
          if (!payload || typeof payload !== "object" || Array.isArray(payload)) return payload;
          const body: Record<string, unknown> = { ...payload };
          if (priority) {
            body.service_tier = "priority";
            injected = true;
          } else {
            delete body.service_tier;
          }
          return body;
        },
      });

    async function* forward(): AsyncGenerator<AssistantMessageEvent> {
      // 空 start 可能紧接参数错误，先暂存，避免回退向同一轮发出两次 message_start。
      let start: Extract<AssistantMessageEvent, { type: "start" }> | undefined;
      let emitted = false;
      for await (const event of request(true)) {
        if (event.type === "start" && !event.partial.content.length) {
          start = event;
          continue;
        }
        if (
          !emitted &&
          injected &&
          !signal.aborted &&
          event.type === "error" &&
          event.reason === "error" &&
          !event.error.content.length &&
          rejectsPriority(event.error.errorMessage ?? "")
        ) {
          rejected.add(key(model.provider, model.id));
          for (const listener of listeners) listener();
          yield* request(false);
          return;
        }
        if (start) {
          yield start;
          start = undefined;
        }
        emitted = true;
        yield event;
      }
    }
    return lazyStream(model, async () => forward(), undefined, signal);
  };

  // Pi 按 streamFunction 的函数身份识别摘要鉴权。只在本会话的 runtime 入口拦截，保留 SDK 原函数和共享运行时。
  return {
    ports,
    runtime: new Proxy(runtime, {
      get(target, property) {
        if (property === "streamSimple") return streamSimple;
        const value = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }),
  };
}
