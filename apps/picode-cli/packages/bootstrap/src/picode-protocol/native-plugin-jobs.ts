import { randomUUID } from "node:crypto";
import type { ZCodeNativePluginGuiJobSnapshot } from "@picode/shared";

export const NATIVE_PLUGIN_JOB_TIMEOUT_MS = 90_000;
export const NATIVE_PLUGIN_JOB_RETENTION_MS = 5 * 60_000;
export const NATIVE_PLUGIN_JOB_MAX_PER_WORKSPACE = 32;

interface JobEntry {
  snapshot: ZCodeNativePluginGuiJobSnapshot;
  workspaceKey: string;
  controller: AbortController;
  settledAt?: number;
  commandKey?: string;
}

export interface NativePluginJobRegistryOptions {
  now?: () => number;
  retentionMs?: number;
  maxPerWorkspace?: number;
  defaultTimeoutMs?: number;
}

function normalizeErrorCode(error: unknown): string {
  const raw = (error as { code?: unknown } | undefined)?.code;
  if (typeof raw !== "string") return "job_failed";
  const cleaned = raw.toLowerCase().replace(/[^a-z0-9_.-]/g, "_").slice(0, 64);
  return cleaned || "job_failed";
}

/**
 * 窗口 Host 作用域的原生插件长时异步作业注册表。
 *
 * - `start` 立即返回 `running` 快照（远低于 15s 同步 RPC 上限），由后台持 runner 调用直至结算；
 * - 结算后保留有界 TTL（默认 5 分钟），支持配对手机 `web-remote-replayable` 断线重连通过
 *   `getJob` 取回结果而无需重跑；
 * - `cancel` 与撤权/销毁挂钩立即触发 `AbortSignal`，向 runner 发 cancel 帧并中止在途模型请求。
 */
export class NativePluginJobRegistry {
  private readonly jobs = new Map<string, JobEntry>();
  private readonly commandIndex = new Map<string, string>();
  private readonly now: () => number;
  private readonly retentionMs: number;
  private readonly maxPerWorkspace: number;
  readonly defaultTimeoutMs: number;

  constructor(options: NativePluginJobRegistryOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.retentionMs = options.retentionMs ?? NATIVE_PLUGIN_JOB_RETENTION_MS;
    this.maxPerWorkspace = options.maxPerWorkspace ?? NATIVE_PLUGIN_JOB_MAX_PER_WORKSPACE;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? NATIVE_PLUGIN_JOB_TIMEOUT_MS;
  }

  start(input: {
    pluginId: string;
    workspaceKey: string;
    method: string;
    commandKey?: string;
    run: (signal: AbortSignal) => Promise<unknown>;
    onUpdate?: (snapshot: ZCodeNativePluginGuiJobSnapshot) => void;
  }): ZCodeNativePluginGuiJobSnapshot {
    this.pruneExpired();
    if (input.commandKey) {
      const existingId = this.commandIndex.get(input.commandKey);
      const existing = existingId ? this.jobs.get(existingId) : undefined;
      if (
        existing &&
        existing.snapshot.pluginId === input.pluginId &&
        existing.workspaceKey === input.workspaceKey
      ) {
        return existing.snapshot;
      }
    }

    this.evictOldestSettledIfFull(input.workspaceKey);
    const jobId = `job:${randomUUID()}`;
    const controller = new AbortController();
    const initial: ZCodeNativePluginGuiJobSnapshot = {
      jobId,
      method: input.method,
      pluginId: input.pluginId,
      status: "running",
      updatedAt: this.now(),
    };
    const entry: JobEntry = {
      ...(input.commandKey ? { commandKey: input.commandKey } : {}),
      controller,
      snapshot: initial,
      workspaceKey: input.workspaceKey,
    };
    this.jobs.set(jobId, entry);
    if (input.commandKey) {
      this.commandIndex.set(input.commandKey, jobId);
    }

    void input.run(controller.signal).then(
      (data) => {
        if (entry.snapshot.status !== "running") return;
        const settled: ZCodeNativePluginGuiJobSnapshot = {
          jobId,
          method: input.method,
          pluginId: input.pluginId,
          status: controller.signal.aborted ? "cancelled" : "completed",
          ...(!controller.signal.aborted && data !== undefined ? { data: data as never } : {}),
          updatedAt: this.now(),
        };
        entry.snapshot = settled;
        entry.settledAt = settled.updatedAt;
        input.onUpdate?.(settled);
      },
      (error) => {
        if (entry.snapshot.status !== "running") return;
        const settled: ZCodeNativePluginGuiJobSnapshot = {
          jobId,
          method: input.method,
          pluginId: input.pluginId,
          status: controller.signal.aborted ? "cancelled" : "failed",
          ...(!controller.signal.aborted
            ? {
                code: normalizeErrorCode(error),
                message: (error instanceof Error ? error.message : String(error)).slice(0, 500),
              }
            : {}),
          updatedAt: this.now(),
        };
        entry.snapshot = settled;
        entry.settledAt = settled.updatedAt;
        input.onUpdate?.(settled);
      },
    );

    return initial;
  }

  get(input: {
    pluginId: string;
    workspaceKey: string;
    jobId: string;
  }): ZCodeNativePluginGuiJobSnapshot | undefined {
    this.pruneExpired();
    const entry = this.jobs.get(input.jobId);
    if (
      !entry ||
      entry.snapshot.pluginId !== input.pluginId ||
      entry.workspaceKey !== input.workspaceKey
    ) {
      return undefined;
    }
    return entry.snapshot;
  }

  cancel(input: {
    pluginId: string;
    workspaceKey: string;
    jobId: string;
    onUpdate?: (snapshot: ZCodeNativePluginGuiJobSnapshot) => void;
  }): ZCodeNativePluginGuiJobSnapshot | undefined {
    this.pruneExpired();
    const entry = this.jobs.get(input.jobId);
    if (
      !entry ||
      entry.snapshot.pluginId !== input.pluginId ||
      entry.workspaceKey !== input.workspaceKey
    ) {
      return undefined;
    }
    if (entry.snapshot.status !== "running") {
      return entry.snapshot;
    }
    const cancelled: ZCodeNativePluginGuiJobSnapshot = {
      jobId: entry.snapshot.jobId,
      method: entry.snapshot.method,
      pluginId: entry.snapshot.pluginId,
      status: "cancelled",
      updatedAt: this.now(),
    };
    entry.snapshot = cancelled;
    entry.settledAt = cancelled.updatedAt;
    entry.controller.abort(new Error("Plugin job cancelled"));
    input.onUpdate?.(cancelled);
    return cancelled;
  }

  cancelPlugin(pluginId: string, workspaceKey?: string): void {
    for (const entry of this.jobs.values()) {
      if (
        entry.snapshot.pluginId === pluginId &&
        (workspaceKey === undefined || entry.workspaceKey === workspaceKey) &&
        entry.snapshot.status === "running"
      ) {
        entry.snapshot = {
          jobId: entry.snapshot.jobId,
          method: entry.snapshot.method,
          pluginId: entry.snapshot.pluginId,
          status: "cancelled",
          updatedAt: this.now(),
        };
        entry.settledAt = entry.snapshot.updatedAt;
        entry.controller.abort(new Error("Plugin authorization revoked"));
      }
    }
  }

  cancelAll(): void {
    for (const entry of this.jobs.values()) {
      if (entry.snapshot.status === "running") {
        entry.snapshot = {
          jobId: entry.snapshot.jobId,
          method: entry.snapshot.method,
          pluginId: entry.snapshot.pluginId,
          status: "cancelled",
          updatedAt: this.now(),
        };
        entry.settledAt = entry.snapshot.updatedAt;
        entry.controller.abort(new Error("Plugin GUI protocol disposed"));
      }
    }
  }

  private pruneExpired(): void {
    const cutoff = this.now() - this.retentionMs;
    for (const [id, entry] of this.jobs) {
      if (entry.settledAt !== undefined && entry.settledAt < cutoff) {
        this.deleteEntry(id, entry);
      }
    }
  }

  private evictOldestSettledIfFull(workspaceKey: string): void {
    const matching = [...this.jobs.entries()].filter(([, entry]) => entry.workspaceKey === workspaceKey);
    if (matching.length < this.maxPerWorkspace) return;
    const settled = matching
      .filter(([, entry]) => entry.settledAt !== undefined)
      .sort((a, b) => (a[1].settledAt ?? 0) - (b[1].settledAt ?? 0));
    const toRemove = matching.length - this.maxPerWorkspace + 1;
    for (const [id, entry] of settled.slice(0, toRemove)) {
      this.deleteEntry(id, entry);
    }
  }

  private deleteEntry(id: string, entry: JobEntry): void {
    this.jobs.delete(id);
    if (entry.commandKey && this.commandIndex.get(entry.commandKey) === id) {
      this.commandIndex.delete(entry.commandKey);
    }
  }
}
