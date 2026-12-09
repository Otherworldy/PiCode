import {isPluginObjectSchema,matchesPluginObject,PLUGIN_OBJECT_LIMITS,type PluginObjectSchema,type PluginGuiModelCompleteRequest,type Logger,type PluginGuiModelCompleteResult } from "@picode/contracts";
import { completePiPrompt } from "./session-factory.js";

export const PLUGIN_MODEL_COMPLETE_LIMITS = {
  maxPromptBytes: 128 * 1024,
  timeoutMs: 60_000,
  maxConcurrentPerScope: 1,
  rateWindowMs: 60 * 60_000,
  maxRequestsPerWindow: 30,
} as const;

export type NativePluginModelCompleteErrorCode =
  | "invalid_request"
  | "capability_denied"
  | "prompt_too_large"
  | "concurrency_limit"
  | "rate_limited"
  | "aborted"
  | "invalid_schema" | "invalid_output" | "unsupported_model"
  | "model_error";

export class NativePluginModelCompleteError extends Error {
  readonly code: NativePluginModelCompleteErrorCode;

  constructor(code: NativePluginModelCompleteErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
    this.name = "NativePluginModelCompleteError";
  }
}

export interface NativePluginModelCompletionGateOptions {
  completePrompt?: typeof completePiPrompt;
  logger?: Logger;
  now?: () => number;
  maxPromptBytes?: number;
  timeoutMs?: number;
  rateWindowMs?: number;
  maxRequestsPerWindow?: number;
}

interface ParsedCompleteRequest {
  providerId: string;
  modelId: string;
  prompt: string;
  system?: string;
  schema?:PluginObjectSchema;
}

interface InflightEntry {
  controller: AbortController;
  pluginId: string;
  workspaceKey: string;
  attachmentId?: string;
  sessionId?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseCompleteRequest(raw: unknown, maxPromptBytes: number): ParsedCompleteRequest {
  if (!isRecord(raw)) {
    throw new NativePluginModelCompleteError("invalid_request", "Completion request must be an object");
  }
  const structured=raw.op==="completeObject"&&raw.version===2;
  if(structured&&!isPluginObjectSchema(raw.schema))throw new NativePluginModelCompleteError("invalid_schema","Unsupported object schema");
  for (const key of Object.keys(raw)) {
    if(structured&&["op","version","schema"].includes(key))continue;
    if (key !== "providerId" && key !== "modelId" && key !== "prompt" && key !== "system") {
      throw new NativePluginModelCompleteError("invalid_request", `Unknown completion field "${key}"`);
    }
  }
  const providerId = typeof raw.providerId === "string" ? raw.providerId.trim() : "";
  const modelId = typeof raw.modelId === "string" ? raw.modelId.trim() : "";
  const prompt = typeof raw.prompt === "string" ? raw.prompt.trim() : "";
  if (!providerId || providerId.length > 128) {
    throw new NativePluginModelCompleteError("invalid_request", "Invalid `providerId`");
  }
  if (!modelId || modelId.length > 256) {
    throw new NativePluginModelCompleteError("invalid_request", "Invalid `modelId`");
  }
  if (!prompt) {
    throw new NativePluginModelCompleteError("invalid_request", "`prompt` must be a non-empty string");
  }
  if (raw.system !== undefined && typeof raw.system !== "string") {
    throw new NativePluginModelCompleteError("invalid_request", "`system` must be a string");
  }
  const system = typeof raw.system === "string" ? raw.system.trim() : undefined;
  const totalBytes =
    Buffer.byteLength(prompt, "utf8") + Buffer.byteLength(system ?? "", "utf8");
  if (totalBytes > maxPromptBytes) {
    throw new NativePluginModelCompleteError(
      "prompt_too_large",
      `Prompt exceeds ${maxPromptBytes} byte limit`,
    );
  }
  return {
    ...(structured?{schema:raw.schema as PluginObjectSchema}:{}),providerId,
    modelId,
    prompt,
    ...(system ? { system } : {}),
  };
}

/**
 * 宿主受控单轮后台模型补全闸门（`app.models.complete`）。
 *
 * 同时治理工作区 runner 与会话内 `pi.gui.completeModel()`：
 * - 同一 `(pluginId, workspaceKey)` 并发上限 = 1；
 * - 滑动时间窗速率上限；
 * - prompt 字节与执行超时上限；
 * - 撤权、断连或取消立即中止底层流并拒绝迟到交付；
 * - 仅记录不含 prompt/响应正文的 `info` 审计日志。
 */
interface CompletionCall {
    pluginId: string;
    workspaceKey: string;
    request: unknown;
    authorize: () => void | Promise<void>;
    signal?: AbortSignal;
    attachmentId?: string;
    sessionId?: string;
}
type CompletionResult=PluginGuiModelCompleteResult|{object:Record<string,unknown>;providerId:string;modelId:string};
export class NativePluginModelCompletionGate {
  private readonly completePrompt: typeof completePiPrompt;
  private readonly logger?: Logger;
  private readonly now: () => number;
  private readonly maxPromptBytes: number;
  private readonly timeoutMs: number;
  private readonly rateWindowMs: number;
  private readonly maxRequestsPerWindow: number;
  private readonly inflight = new Map<string, InflightEntry>();
  private readonly rateHistory = new Map<string, number[]>();

  constructor(options: NativePluginModelCompletionGateOptions = {}) {
    this.completePrompt = options.completePrompt ?? completePiPrompt;
    this.logger = options.logger;
    this.now = options.now ?? (() => Date.now());
    this.maxPromptBytes = options.maxPromptBytes ?? PLUGIN_MODEL_COMPLETE_LIMITS.maxPromptBytes;
    this.timeoutMs = options.timeoutMs ?? PLUGIN_MODEL_COMPLETE_LIMITS.timeoutMs;
    this.rateWindowMs = options.rateWindowMs ?? PLUGIN_MODEL_COMPLETE_LIMITS.rateWindowMs;
    this.maxRequestsPerWindow =
      options.maxRequestsPerWindow ?? PLUGIN_MODEL_COMPLETE_LIMITS.maxRequestsPerWindow;
  }

  execute(input:CompletionCall & {request:PluginGuiModelCompleteRequest & {op?:never}}):Promise<PluginGuiModelCompleteResult>;
  execute(input:CompletionCall):Promise<CompletionResult>;
  async execute(input:CompletionCall):Promise<CompletionResult>{
    const startedAt = this.now();
    const parsed = parseCompleteRequest(input.request, this.maxPromptBytes);
    try {
      await input.authorize();
    } catch (error) {
      this.audit(input, parsed, startedAt, "denied");
      if (error instanceof NativePluginModelCompleteError) throw error;
      throw new NativePluginModelCompleteError(
        "capability_denied",
        error instanceof Error ? error.message : "Model completion is not authorized",
        { cause: error },
      );
    }

    if (input.signal?.aborted) {
      this.audit(input, parsed, startedAt, "aborted");
      throw new NativePluginModelCompleteError("aborted", "Model completion was aborted");
    }

    const scopeKey = `${input.pluginId}\u0001${input.workspaceKey}`;
    if (this.inflight.has(scopeKey)) {
      this.audit(input, parsed, startedAt, "concurrency_limit");
      throw new NativePluginModelCompleteError(
        "concurrency_limit",
        "Another model completion is already running for this plugin in this workspace",
      );
    }

    const cutoff = this.now() - this.rateWindowMs;
    const recent = (this.rateHistory.get(scopeKey) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= this.maxRequestsPerWindow) {
      this.rateHistory.set(scopeKey, recent);
      this.audit(input, parsed, startedAt, "rate_limited");
      throw new NativePluginModelCompleteError(
        "rate_limited",
        "Plugin model completion rate limit exceeded",
      );
    }
    recent.push(this.now());
    this.rateHistory.set(scopeKey, recent);

    const controller = new AbortController();
    const onExternalAbort = () => {
      controller.abort(new NativePluginModelCompleteError("aborted", "Model completion aborted"));
    };
    input.signal?.addEventListener("abort", onExternalAbort, { once: true });
    const timer = setTimeout(() => {
      controller.abort(
        new NativePluginModelCompleteError(
          "aborted",
          `Model completion exceeded ${this.timeoutMs}ms timeout`,
        ),
      );
    }, this.timeoutMs);
    timer.unref?.();

    const entry: InflightEntry = {
      controller,
      pluginId: input.pluginId,
      workspaceKey: input.workspaceKey,
      ...(input.attachmentId ? { attachmentId: input.attachmentId } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    };
    this.inflight.set(scopeKey, entry);

    try {
      const text = await this.completePrompt({
        ...(parsed.schema?{schema:parsed.schema}:{}),missingModel: "throw",
        modelId: parsed.modelId,
        prompt: parsed.prompt,
        providerId: parsed.providerId,
        signal: controller.signal,
        ...(parsed.system ? { system: parsed.system } : {}),
      });
      if (controller.signal.aborted) {
        throw new NativePluginModelCompleteError("aborted", "Model completion was aborted");
      }
      try {
        await input.authorize();
      } catch (error) {
        throw new NativePluginModelCompleteError(
          "capability_denied",
          error instanceof Error ? error.message : "Model completion authorization was revoked",
          { cause: error },
        );
      }
      if (typeof text !== "string") {
        throw new NativePluginModelCompleteError("model_error", "Model returned no text");
      }
      if(controller.signal.aborted)throw new NativePluginModelCompleteError("aborted","Model completion was aborted");
      if(parsed.schema){
        let value:unknown;
        if(Buffer.byteLength(text,"utf8")<=PLUGIN_OBJECT_LIMITS.outputBytes)try{value=JSON.parse(text);}catch{/* 完整对象以外的结果不能交付，也不能尝试修复。 */}
        if(!isRecord(value)||!matchesPluginObject(parsed.schema,value))throw new NativePluginModelCompleteError("invalid_output","Model output does not match the requested schema");
        this.audit(input,parsed,startedAt,"ok");
        return {object:value,modelId:parsed.modelId,providerId:parsed.providerId};
      }
      this.audit(input, parsed, startedAt, "ok");
      return { modelId: parsed.modelId, providerId: parsed.providerId, text };
    } catch (error) {
      if(parsed.schema&&error instanceof Error&&"code" in error&&error.code==="unsupported_model")error=new NativePluginModelCompleteError("unsupported_model","Model does not support structured output");
      const outcome =
        error instanceof NativePluginModelCompleteError
          ? error.code
          : controller.signal.aborted
            ? "aborted"
            : "model_error";
      this.audit(input, parsed, startedAt, outcome);
      if (error instanceof NativePluginModelCompleteError) throw error;
      if (controller.signal.aborted) {
        throw new NativePluginModelCompleteError("aborted", "Model completion was aborted", {
          cause: error,
        });
      }
      throw new NativePluginModelCompleteError(
        "model_error",
        parsed.schema?"Structured model request failed":error instanceof Error ? error.message : String(error),
        { cause: error },
      );
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", onExternalAbort);
      if (this.inflight.get(scopeKey) === entry) {
        this.inflight.delete(scopeKey);
      }
    }
  }

  abortPlugin(pluginId: string): void {
    for (const entry of this.inflight.values()) {
      if (entry.pluginId === pluginId) {
        entry.controller.abort(
          new NativePluginModelCompleteError("aborted", "Plugin authorization revoked"),
        );
      }
    }
  }

  abortAttachment(attachmentId: string): void {
    for (const entry of this.inflight.values()) {
      if (entry.attachmentId === attachmentId) {
        entry.controller.abort(
          new NativePluginModelCompleteError("aborted", "Client attachment detached"),
        );
      }
    }
  }

  abortSession(input: { workspaceKey: string; sessionId: string }): void {
    for (const entry of this.inflight.values()) {
      if (entry.workspaceKey === input.workspaceKey && entry.sessionId === input.sessionId) {
        entry.controller.abort(
          new NativePluginModelCompleteError("aborted", "Session closed"),
        );
      }
    }
  }

  abortAll(): void {
    for (const entry of this.inflight.values()) {
      entry.controller.abort(
        new NativePluginModelCompleteError("aborted", "Host shutting down"),
      );
    }
  }

  private audit(
    input: { pluginId: string; workspaceKey: string },
    req: ParsedCompleteRequest,
    startedAt: number,
    outcome: string,
  ): void {
    this.logger?.info("native plugin model completion", {
      durationMs: Math.max(0, this.now() - startedAt),
      modelId: req.modelId,
      outcome,
      pluginId: input.pluginId,
      providerId: req.providerId,
      workspaceKey: input.workspaceKey,
    });
  }
}
