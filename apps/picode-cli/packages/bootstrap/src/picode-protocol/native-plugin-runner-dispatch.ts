import { pluginRunnerError, type NativePluginBinding } from "@picode/pi-host";

export type RunnerHostPort = (payload: unknown, signal: AbortSignal, selectedSession?:()=>string|undefined) => unknown;
export type RunnerActionStatus =
  | "available"
  | "unsupported_route"
  | "gesture_required"
  | "not_granted";

export type PageRunnerInspector = (
  page: {
    binding: NativePluginBinding;
    contributionId: string;
    dispatchSessionId?: string;
    session?: { id: string; leaseId?: string };
  },
  id: string,
  kind: "capability" | "event",
  version?:number,
) => RunnerActionStatus;

export function dispatchRunnerPorts(ports: ReadonlyMap<string, RunnerHostPort>) {
  if (!ports.size) return undefined;
  return (id: string, payload: unknown, signal: AbortSignal, selectedSession?:()=>string|undefined) => {
    const port = ports.get(id);
    if (!port)
      throw pluginRunnerError("plugin_runner_authority_rejected", "Unsupported Host operation");
    return port(payload, signal,selectedSession);
  };
}

export function guiRunnerKey(
  attachmentId: string,
  workspaceKey: string,
  pluginId: string,
  contributionId: string,
  sessionId?: string,
): string {
  return JSON.stringify([attachmentId, workspaceKey, pluginId, contributionId, sessionId ?? null]);
}
