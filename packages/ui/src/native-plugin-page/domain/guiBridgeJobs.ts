import type { ZCodeNativePluginGuiJobSnapshot } from "@picode/shared";
import type { NativePluginPageBinding, NativePluginPageGuiBridgeConfig } from "../contract.js";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export interface GuiBridgeJobsHelper {
  handleMessage(data: Record<string, unknown>): boolean;
  trackJob(job: ZCodeNativePluginGuiJobSnapshot): void;
  recoverTrackedJobs(): Promise<void>;
  clear(): void;
}

/**
 * 隔离页面 `MessagePort` 的长时异步作业消息适配器（`guiStartJob` / `guiGetJob` / `guiCancelJob`）。
 * 追踪在途 `jobId`，在 Mobile Web 重连发生事件环回卷（`reset: true`）时主动补查 `getJob`。
 */
export function createGuiBridgeJobsHelper(input: {
  binding: NativePluginPageBinding;
  config: NativePluginPageGuiBridgeConfig;
  isDisposed: () => boolean;
  post: (frame: Record<string, unknown>) => void;
}): GuiBridgeJobsHelper {
  const { binding, config, isDisposed, post } = input;
  const trackedJobs = new Set<string>();

  const trackJob = (job: ZCodeNativePluginGuiJobSnapshot) => {
    if (job.status === "running") trackedJobs.add(job.jobId);
    else trackedJobs.delete(job.jobId);
  };

  return {
    trackJob,
    clear() {
      trackedJobs.clear();
    },
    async recoverTrackedJobs() {
      if (isDisposed() || trackedJobs.size === 0) return;
      for (const jobId of Array.from(trackedJobs)) {
        try {
          const res = await config.service.request({
            kind: "getJob",
            workspace: config.workspace,
            pluginId: binding.pluginId,
            jobId,
          });
          if (isDisposed()) return;
          if (res.status === "jobState") {
            trackJob(res.job);
            post({ type: "guiJobUpdated", job: res.job });
          }
        } catch {
          trackedJobs.delete(jobId);
        }
      }
    },
    handleMessage(data) {
      const type = data.type;
      if (type !== "guiStartJob" && type !== "guiGetJob" && type !== "guiCancelJob") {
        return false;
      }
      const requestId = typeof data.requestId === "string" ? data.requestId.trim() : "";
      if (!requestId) return true;

      if (type === "guiStartJob") {
        const method = typeof data.method === "string" ? data.method.trim() : "";
        if (!method) return true;
        const params = isRecord(data.params) ? data.params : undefined;
        void config.service
          .request({
            kind: "startJob",
            workspace: config.workspace,
            pluginId: binding.pluginId,
            method,
            ...(config.sessionId ? { sessionId: config.sessionId } : {}),
            commandId: requestId,
            ...(params ? { params: params as Record<string, never> } : {}),
            ...(config.frozenContext ? { frozenContext: config.frozenContext } : {}),
          })
          .then(
            (result) => {
              if (result.status === "jobState") trackJob(result.job);
              post({ type: "guiJobResult", requestId, result });
            },
            (err) => {
              post({
                type: "guiJobResult",
                requestId,
                result: {
                  status: "error",
                  code: "job_start_failed",
                  message: err instanceof Error ? err.message : "Plugin job failed to start",
                },
              });
            },
          );
        return true;
      }

      const jobId = typeof data.jobId === "string" ? data.jobId.trim() : "";
      if (!jobId) return true;
      const kind = type === "guiGetJob" ? "getJob" : "cancelJob";
      void config.service
        .request({
          kind,
          workspace: config.workspace,
          pluginId: binding.pluginId,
          jobId,
        })
        .then(
          (result) => {
            if (result.status === "jobState") trackJob(result.job);
            post({ type: "guiJobResult", requestId, result });
          },
          (err) => {
            post({
              type: "guiJobResult",
              requestId,
              result: {
                status: "error",
                code: kind === "getJob" ? "job_get_failed" : "job_cancel_failed",
                message: err instanceof Error ? err.message : "Plugin job request failed",
              },
            });
          },
        );
      return true;
    },
  };
}
