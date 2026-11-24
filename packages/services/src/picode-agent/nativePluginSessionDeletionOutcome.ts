/**
 * 删除已归档的 Host 侧结果投影（OpenSpec 3.2 的 `session.deleteArchived`）。
 *
 * 适配器的批量归档删除回执（归档 guard + tombstone）→ 独立严格删除结果：`deleted`/`conflict`/
 * `failed` 都带 `deletion` 投影且 `retryable` 为 `true`；删除成功**不带会话元数据**，因为那一行
 * 已经不在列表里，插件只能重读有界列表。`conflict` 是目标已退出归档时受 guard 保护的空操作，
 * 不是失败也不是第二种成功。
 */
import type {
  PluginTaskMetadataErrorCode,
  PluginTaskMetadataResult,
} from "#src/plugin-session-metadata/index.js";

/** 与帧上的 `deletion` 同形：只回显冻结目标与那一项的结果。 */
export interface NativePluginSessionDeletion {
  sessionId: string;
  outcome: "deleted" | "conflict" | "failed";
}

export type NativePluginSessionDeletionOutcome =
  | { status: "deleted"; retryable: boolean; deletion: NativePluginSessionDeletion }
  | {
      status: "conflict";
      retryable: boolean;
      code: PluginTaskMetadataErrorCode;
      deletion: NativePluginSessionDeletion;
    }
  | {
      status: "failed";
      retryable: boolean;
      code: PluginTaskMetadataErrorCode;
      deletion: NativePluginSessionDeletion;
    };

/**
 * 适配器回执 → 删除结果。领域没给 `deleted` 就不算删除成功（不伪造本地乐观结论）；
 * `stale` 对删除动作不成立，按失败交付并带上失败投影。
 */
export function toNativePluginSessionDeletionOutcome(
  result: PluginTaskMetadataResult,
  sessionId: string,
): NativePluginSessionDeletionOutcome {
  const retryable = result.retryable;
  if (result.status === "ok" && result.deletion?.outcome === "deleted") {
    return { deletion: { outcome: "deleted", sessionId }, retryable, status: "deleted" };
  }
  if (result.status === "conflict") {
    return {
      code: "task-state-conflict",
      deletion: { outcome: "conflict", sessionId },
      retryable,
      status: "conflict",
    };
  }
  return {
    code: result.code ?? "task-service-failed",
    deletion: { outcome: "failed", sessionId },
    retryable,
    status: "failed",
  };
}
