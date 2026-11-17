import type {
  AttachmentRef,
  CommandAck,
  ConversationSnapshot,
} from "@picode/shared/picode-protocol-v4";
import type { LexicalChatInputHandle } from "@/LexicalChatInput.js";
import type { V4ComposerDraft } from "./composerDraftStore.js";

export interface ComposerRestoreRequest {
  requestId: number;
  sessionId: string;
  workspaceKey: string;
  inputKind: "sendText" | "sendGoalCommand";
  text: string;
  restoredGoalInput?: V4ComposerDraft["restoredGoalInput"];
  attachments: readonly AttachmentRef[];
  /**
   * 与 attachments 同下标的展示源（object URL / Desktop 本地媒体 URL）。
   * 回退已经把锁点 user row 从投影里裁掉，裁切后 gateway 不再有行能授权这些 ref，
   * 所以媒体缩略图必须由调用方在裁切前读出并随请求带过来。
   */
  attachmentPreviewUrls?: readonly (string | undefined)[];
  config?: Pick<V4ComposerDraft, "mode" | "planEnabled" | "modelSelection" | "goalModeEnabled">;
  /** 回退已经裁掉原文。输入框里后来打的字也要让位，否则这段话两边都没了。 */
  replaceDraft?: boolean;
}

export function applyComposerRestoreRequestToComposer({
  appliedRequestId,
  currentSessionId,
  currentWorkspaceKey,
  hasDraftContent,
  inputApi,
  request,
  requestFocus,
  restoreSessionOwnedAttachments,
  restoreDraftConfig,
  scheduleDraftPersist,
  updateText,
}: {
  appliedRequestId: number | null;
  currentSessionId: string | null;
  currentWorkspaceKey: string;
  hasDraftContent: boolean;
  inputApi: Pick<LexicalChatInputHandle, "setText"> | null;
  request: ComposerRestoreRequest | null | undefined;
  requestFocus: () => void;
  restoreSessionOwnedAttachments: (
    attachments: readonly AttachmentRef[],
    previewUrls?: readonly (string | undefined)[],
  ) => boolean;
  restoreDraftConfig?: (
    config: NonNullable<ComposerRestoreRequest["config"]>,
    content: Pick<V4ComposerDraft, "text" | "restoredGoalInput">,
  ) => void;
  scheduleDraftPersist: () => void;
  updateText: (text: string) => void;
}): number | null {
  if (!request || request.requestId === appliedRequestId) {
    return appliedRequestId;
  }
  if (
    request.sessionId !== currentSessionId ||
    request.workspaceKey !== currentWorkspaceKey ||
    (hasDraftContent && request.replaceDraft !== true) ||
    !inputApi
  ) {
    return appliedRequestId;
  }
  if (!restoreSessionOwnedAttachments(request.attachments, request.attachmentPreviewUrls)) {
    return appliedRequestId;
  }
  inputApi.setText(request.text);
  updateText(request.text);
  restoreDraftConfig?.(request.config ?? {}, {
    text: request.text,
    restoredGoalInput: request.restoredGoalInput,
  });
  scheduleDraftPersist();
  requestFocus();
  return request.requestId;
}

interface QueuedComposerRestoreTarget {
  baseRevision: number;
  queueItemId: string;
  sourceCommandId: string;
  inputKind: "sendText" | "sendGoalCommand";
  text: string;
  restoredGoalInput?: V4ComposerDraft["restoredGoalInput"];
  attachments: readonly AttachmentRef[];
  config?: ComposerRestoreRequest["config"];
}

export function resolveQueuedComposerRestore(
  snapshot: ConversationSnapshot,
  queueItemId: string,
): QueuedComposerRestoreTarget | null {
  const item = snapshot.queue.items.find((candidate) => candidate.queueItemId === queueItemId);
  if (!item || item.kind === "compact") return null;
  const config = {
    ...(item.kind === "sendGoalCommand" ? { goalModeEnabled: true } : {}),
    ...(item.mode ? { mode: item.mode } : {}),
    ...(typeof item.planEnabled === "boolean" ? { planEnabled: item.planEnabled } : {}),
    ...(item.modelSelection ? { modelSelection: item.modelSelection } : {}),
  };
  return {
    baseRevision: snapshot.revision,
    queueItemId,
    sourceCommandId: item.sourceCommandId,
    inputKind: item.kind,
    text: item.text,
    ...(item.kind === "sendGoalCommand"
      ? {
          restoredGoalInput: {
            objective: item.text,
            initialInputText: item.initialInputText ?? item.text,
            sharedContextRefs: item.sharedContextRefs?.map((ref) => ({ ...ref })) ?? [],
          },
        }
      : {}),
    attachments: item.attachments.map((attachment) => ({ ...attachment })),
    ...(Object.keys(config).length > 0 ? { config } : {}),
  };
}

export function shouldRestoreQueuedComposerFromAck(
  ack: Pick<CommandAck, "status" | "reasonCode">,
): boolean {
  // CommandInbox 重放会把 noop/rejected 标成 duplicate，但保留原因；不能据此恢复已消费输入。
  return (ack.status === "accepted" || ack.status === "duplicate") && ack.reasonCode === undefined;
}
