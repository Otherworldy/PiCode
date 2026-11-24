import { randomUUID } from "node:crypto";
import {
  isRemoteWorkspaceIdentity,
  NATIVE_PLUGIN_SESSION_MENU_LIMIT,
  zcodeNativePluginSessionMenuRequestSchema,
  type ZCodeNativePluginSessionMenuProof,
  type ZCodeNativePluginSessionMenuSelector,
  type ZCodeNativePluginSessionMenuTarget,
} from "@picode/shared";
import type { IZCodeTaskService } from "@picode/services";

type TaskLookup = IZCodeTaskService["getTaskMeta"];
type RowProof = Pick<
  NonNullable<Awaited<ReturnType<TaskLookup>>>,
  "taskId" | "workspacePath" | "workspaceIdentity"
>;
type Target = ZCodeNativePluginSessionMenuTarget;
type Proof = ZCodeNativePluginSessionMenuProof;
const workspaceKey = (target: { workspacePath: string; workspaceIdentity?: string | undefined }) =>
  target.workspaceIdentity?.trim() || target.workspacePath;
const rowKey = (target: Target) =>
  JSON.stringify([workspaceKey(target), target.workspacePath, target.sessionId]);
const unavailable = () => new Error("Plugin session menu action is not available");
const MAX_HANDLES = NATIVE_PLUGIN_SESSION_MENU_LIMIT * 4;

/** One route per desktop or paired port. Only this port can consume its own handles. */
export function createNativePluginSessionMenuRoute(input: {
  getTaskMeta(params: Parameters<TaskLookup>[0]): Promise<RowProof | null>;
  read(target: Target, selector?: ZCodeNativePluginSessionMenuSelector): Promise<readonly Proof[]>;
}) {
  const handles = new Map<string, { row: string; proof: Proof }>();
  let disposed = false;
  let listing = false;
  async function proveRow(target: Target) {
    if (
      disposed ||
      target.remoteSessionId ||
      isRemoteWorkspaceIdentity(target.workspaceIdentity ?? "")
    )
      return false;
    const meta = await input.getTaskMeta({
      taskId: target.sessionId,
      workspacePath: target.workspacePath,
      ...(target.workspaceIdentity ? { workspaceIdentity: target.workspaceIdentity } : {}),
    });
    return (
      !disposed &&
      meta?.taskId === target.sessionId &&
      meta.workspacePath === target.workspacePath &&
      workspaceKey(meta) === workspaceKey(target)
    );
  }
  async function list(target: Target) {
    if (listing) return [];
    listing = true;
    try {
      if (!(await proveRow(target))) return [];
      const proofs = await input.read(target);
      if (disposed) return [];
      const row = rowKey(target);
      for (const [id, saved] of handles) if (saved.row === row) handles.delete(id);
      return proofs.slice(0, NATIVE_PLUGIN_SESSION_MENU_LIMIT).map((proof) => {
        while (handles.size >= MAX_HANDLES) handles.delete(handles.keys().next().value!);
        const actionHandle = randomUUID();
        handles.set(actionHandle, { row, proof });
        return { actionHandle, pluginId: proof.pluginId, title: proof.title };
      });
    } finally {
      listing = false;
    }
  }
  async function openDetails({ target, actionHandle }: { target: Target; actionHandle: string }) {
    const saved = handles.get(actionHandle);
    if (disposed || !saved || saved.row !== rowKey(target)) throw unavailable();
    // 先消费句柄，再等待任务与 CLI 复核，避免同一点击被并行重放。
    handles.delete(actionHandle);
    if (!(await proveRow(target))) throw unavailable();
    const { proof } = saved;
    const current = (
      await input.read(target, {
        pluginId: proof.pluginId,
        contributionId: proof.contributionId,
      })
    ).find(
      (item) =>
        item.pluginId === proof.pluginId &&
        item.contributionId === proof.contributionId &&
        item.installIdentity === proof.installIdentity &&
        item.grantEpoch === proof.grantEpoch &&
        item.hostId === proof.hostId &&
        item.title === proof.title,
    );
    if (disposed || !current) throw unavailable();
    return { pluginId: proof.pluginId, installIdentity: proof.installIdentity };
  }
  return {
    list,
    openDetails,
    async call(raw: unknown) {
      const request = zcodeNativePluginSessionMenuRequestSchema.safeParse(raw);
      if (!request.success || disposed) throw unavailable();
      return request.data.kind === "list"
        ? { kind: "listed" as const, entries: await list(request.data.target) }
        : { kind: "details" as const, ...(await openDetails(request.data)) };
    },
    dispose() {
      disposed = true;
      handles.clear();
    },
  };
}
