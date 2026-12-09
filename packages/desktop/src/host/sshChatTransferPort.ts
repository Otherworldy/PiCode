import { Event as RpcEvent } from "@picode/rpc";
import type {
  IPromptAttachmentTransferService,
  IZCodeAgentService,
  PromptAttachmentStageParams,
} from "@picode/services";
import { requestSshChatAttachment, sshChatAttachmentClients } from "@picode/services/node";
import type { WindowHostAttachmentScope } from "@picode/shared";
import { sshChatRequestSchema, type SshChatRequest } from "@picode/shared/picode-protocol-v4";

type Scope = Extract<WindowHostAttachmentScope, { kind: "remote" }>;
type Params = Omit<PromptAttachmentStageParams, "localPath">;
type Op = {
  sessionId: string;
  client: ReturnType<NonNullable<ReturnType<typeof sshChatAttachmentClients.get>>>;
};
type Live = {
  target: { kind: string };
  state: string;
  generation: number;
  workspacePath?: string;
  workspaceIdentity?: string;
};

const denyUnscoped = async (): Promise<never> => {
  throw Error("fault.attachment.sshChatScope");
};
const nothingToRelease = async () => {};

// SSH fork 默认拒绝：未绑定、本地端口误接和配对 Web 都不能掉回本机 stage/stat。Web 仍用原有 V4 字节上传。
export const unscopedSshChatTransfer: IPromptAttachmentTransferService = {
  stage: denyUnscoped,
  reserveSshUpload: denyUnscoped,
  adopt: nothingToRelease,
  cancel: nothingToRelease,
  cleanup: nothingToRelease,
  onDynamicProgress: () => RpcEvent.None,
};

// 只在真实桌面 SSH port 装配。Renderer 不能选择 SSH 凭据/主机或自己签发路径回执。
export function createSshChatTransferPort(
  agent: IZCodeAgentService,
  scope: WindowHostAttachmentScope,
  mode: string,
  generation: number | undefined,
  connectionId: string,
  lookup: (id: string) => Live | null,
) {
  if (scope.kind !== "remote" || mode !== "desktop-continuous" || !generation) return;
  const target: Scope = scope;
  const live = () => {
    const s = lookup(target.remoteSessionId);
    return (
      s?.state === "online" &&
      s.target.kind === "ssh" &&
      s.generation === generation &&
      s.workspaceIdentity === target.workspaceIdentity &&
      s.workspacePath === target.workspacePath
    );
  };
  const open = sshChatAttachmentClients.get(agent);
  if (!live() || !open) return;
  const clientForScope = open;
  const ops = new Map<string, Op>();
  let closed = false;
  const binding = (operationId: string, sessionId: string) => ({
    version: 1 as const,
    connectionId,
    remoteSessionId: target.remoteSessionId,
    workspaceIdentity: target.workspaceIdentity,
    sessionId,
    operationId,
  });
  async function release(operationId: string) {
    const op = ops.get(operationId);
    if (!op) return;
    ops.delete(operationId);
    // 只能发给登记时的 client；重连后不能靠相同 workspacePath 重新解析清理目标。
    await requestSshChatAttachment(await op.client, {
      ...binding(operationId, op.sessionId),
      action: "release",
    });
  }
  async function prepare(
    params: Params,
    source: { action: "reserve" } | { action: "path"; localPath: string },
  ) {
    if (
      closed ||
      !live() ||
      params.workspaceIdentity !== target.workspaceIdentity ||
      params.remoteSessionId !== target.remoteSessionId ||
      params.workspacePath !== target.workspacePath
    )
      throw Error("fault.attachment.sshChatScope");
    const req: SshChatRequest = sshChatRequestSchema.parse({
      ...binding(params.operationId, params.sessionId),
      ...source,
      fileName: params.fileName,
      mime: params.mime.split(";", 1)[0]?.toLowerCase(),
    });
    let op = ops.get(params.operationId);
    if (op && op.sessionId !== params.sessionId) throw Error("fault.attachment.sshChatScope");
    if (!op) {
      op = {
        sessionId: params.sessionId,
        client: clientForScope({
          workspaceKey: target.workspaceIdentity,
          workspaceIdentity: target.workspaceIdentity,
          workspacePath: target.workspacePath,
          remoteSessionId: target.remoteSessionId,
        }),
      };
      ops.set(params.operationId, op);
    }
    try {
      const client = await op.client;
      if (closed || !live() || ops.get(params.operationId) !== op)
        throw Error("fault.attachment.sshChatScope");
      const result = await requestSshChatAttachment(client, req);
      if (closed || !live() || ops.get(params.operationId) !== op)
        throw Error("fault.attachment.sshChatScope");
      if (
        result.kind === "ssh-chat-v1" &&
        (result.workspaceIdentity !== target.workspaceIdentity ||
          result.remoteSessionId !== target.remoteSessionId ||
          result.sessionId !== params.sessionId ||
          result.operationId !== params.operationId)
      )
        throw Error("fault.attachment.sshChatScope");
      return result;
    } catch (error) {
      if (ops.get(params.operationId) === op) await release(params.operationId).catch(() => {});
      throw error;
    }
  }
  const service: IPromptAttachmentTransferService = {
    async stage(params) {
      const result = await prepare(params, { action: "path", localPath: params.localPath });
      if (result.kind !== "ssh-chat-v1") throw Error("fault.attachment.invalidRef");
      return result;
    },
    async reserveSshUpload(params) {
      const result = await prepare(params, { action: "reserve" });
      if (result.kind !== "reserved") throw Error("fault.attachment.invalidRef");
      return result;
    },
    adopt: release,
    cancel: release,
    cleanup: release,
    onDynamicProgress: () => RpcEvent.None,
  };
  return {
    service,
    dispose: () => {
      closed = true;
      void Promise.allSettled([...ops.keys()].map(release));
    },
  };
}
