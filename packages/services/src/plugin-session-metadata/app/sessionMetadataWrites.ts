/**
 * 会话元数据写动作的领域提交（app 层）。
 *
 * 每个动作只调用一个既有单写入口。
 * 这里不做授权判定、不排队、不记忆回执：那些由 bridge 负责，本模块只决定「调谁」。
 */
import type { ZCodeTaskListWorkspaceScope } from "#src/session/picodeTaskListTypes.js";
import type {
  PluginTaskMetadataCall,
  PluginTaskMetadataResult,
  PluginTaskMetadataTarget,
  PluginTaskMetadataTaskPort,
} from "../contract.js";
import { pluginTaskMetadataErrorCode } from "../contract.js";
import { toPluginTaskMetadataSession } from "../domain/actions.js";
import {
  parsePluginTaskMetadataArchiveInput,
  parsePluginTaskMetadataCreateInput,
  parsePluginTaskMetadataPinInput,
  parsePluginTaskMetadataRenameInput,
  parsePluginTaskMetadataUnreadInput,
} from "../domain/input.js";

/** 由 bridge 绑好 call/descriptor 的回执装配器，保证所有写回执字段一致。 */
export type MetadataReceipt = (
  status: PluginTaskMetadataResult["status"],
  extra?: Omit<PluginTaskMetadataResult, "action" | "commandId" | "status" | "retryable">,
) => PluginTaskMetadataResult;

export function metadataWorkspaceScope(
  target: PluginTaskMetadataTarget,
): ZCodeTaskListWorkspaceScope {
  return {
    workspacePath: target.workspacePath,
    ...(target.workspaceIdentity ? { workspaceIdentity: target.workspaceIdentity } : {}),
  };
}

export async function writeSessionCall(input: {
  tasks: PluginTaskMetadataTaskPort;
  call: PluginTaskMetadataCall;
  target: PluginTaskMetadataTarget;
  receipt: MetadataReceipt;
}): Promise<PluginTaskMetadataResult> {
  const { tasks, call, target, receipt } = input;
  const workspace = metadataWorkspaceScope(target);
  // 单会话动作的作用域已由 resolvePluginTaskMetadataScope 保证带 taskId。
  const taskId = target.sessionId ?? "";
  try {
    switch (call.action) {
      case "session.create": {
        const createInput = parsePluginTaskMetadataCreateInput(call.input);
        const meta = await tasks.createTask({
          ...workspace,
          ...(createInput.mode ? { mode: createInput.mode } : {}),
        });
        return receipt("ok", { session: toPluginTaskMetadataSession(meta) });
      }
      case "session.rename": {
        const renameInput = parsePluginTaskMetadataRenameInput(call.input);
        const meta = await tasks.renameTask({ ...workspace, taskId, title: renameInput.title });
        return receipt("ok", { session: toPluginTaskMetadataSession(meta) });
      }
      case "session.pin": {
        const pinInput = parsePluginTaskMetadataPinInput(call.input);
        const meta = await tasks.setTaskPinned({ ...workspace, taskId, pinned: pinInput.pinned });
        // 回执用领域确认后的 meta：并发改名后的最新标题随 pin 一起返回，不用本地乐观值。
        // 领域 meta 不携带 membership，置顶状态按本次动作确认后的值标注。
        return receipt("ok", {
          session: { ...toPluginTaskMetadataSession(meta), pinned: pinInput.pinned },
        });
      }
      case "session.unread": {
        const unreadInput = parsePluginTaskMetadataUnreadInput(call.input);
        if (unreadInput.unread || unreadInput.expectedUnreadAt === undefined) {
          const meta = await tasks.setTaskUnread({
            ...workspace,
            taskId,
            unread: unreadInput.unread,
          });
          return receipt("ok", { session: toPluginTaskMetadataSession(meta) });
        }
        // 已读走 CAS：`cleared` 是领域唯一裁决。未命中（包括这一行已被别处清除）如实报 stale。
        const result = await tasks.clearTaskUnreadIfMatches({
          ...workspace,
          expectedUnreadAt: unreadInput.expectedUnreadAt,
          taskId,
        });
        return receipt(result.cleared ? "ok" : "stale", {
          session: toPluginTaskMetadataSession(result.meta),
        });
      }
      case "session.archive": {
        const archiveInput = parsePluginTaskMetadataArchiveInput(call.input);
        const meta = archiveInput.archived
          ? await tasks.archiveTask({ ...workspace, taskId })
          : await tasks.unarchiveTask({ ...workspace, taskId });
        return receipt("ok", {
          session: { ...toPluginTaskMetadataSession(meta), archived: archiveInput.archived },
        });
      }
      case "session.deleteArchived": {
        // 只走批量归档删除：逐项事务内的归档 guard + tombstone，不物理删历史。
        // 单条 deleteArchivedTask 会先删 Pi 会话文件再检查归档状态，已恢复的会话会被删掉历史，
        // 所以这条路径连它都不能调用（见 CONTRACT.md 与测试）。
        const result = await tasks.deleteArchivedTasks({ ...workspace, taskIds: [taskId] });
        if (result.deletedTaskIds.includes(taskId)) {
          return receipt("ok", { deletion: { outcome: "deleted", sessionId: taskId } });
        }
        if (result.skippedTaskIds.includes(taskId)) {
          // 目标在提交前已退出归档（或被别处删除）：状态冲突，会话与历史都保留。
          return receipt("conflict", {
            code: "task-state-conflict",
            deletion: { outcome: "conflict", sessionId: taskId },
          });
        }
        return receipt("failed", { code: "task-service-failed" });
      }
      default:
        return receipt("rejected", { code: "unknown-action" });
    }
  } catch (error) {
    return receipt("failed", { code: pluginTaskMetadataErrorCode(error) });
  }
}
