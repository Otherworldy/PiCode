import { deliveryProfileForKind, workspaceKey } from "@picode/pi-host";
import {
  isRemoteWorkspaceIdentity,
  zcodeNativePluginAttachmentParamsSchema,
  type ZCodeNativePluginAttachmentResult,
} from "@picode/shared";
import type { NativePluginRuntimeAuthority } from "./native-plugin-runtime-authority.js";

/**
 * 原生插件客户端附件帧的 CLI 侧处理（task 1.3）。
 *
 * 这个入口只服务 Host→CLI 的私有 stdio 帧：Desktop Host 已经按真实连接选好 attachmentId、
 * clientKind 与 connectionGeneration，本函数不再接受任何调用方自报的 principal。
 *
 * 作用域只认 Host 派生的 workspaceKey：远端 workspace 不在本机 Host 的原生插件范围内
 * （授权只在本机 Desktop 提交），直接回答 `unsupported-scope` 且不登记附件，于是该作用域
 * 拿不到任何原生资源。
 */
export function createProtocolNativePluginAttachment(
  getRuntime: () => NativePluginRuntimeAuthority | undefined,
  opened?:(workspace:{workspacePath:string;workspaceIdentity?:string},attachmentId:string)=>void,
) {
  const ok = { status: "ok" } as const;
  const invalid = { status: "error", code: "invalid-operation" } as const;

  return {
    async request(raw: unknown): Promise<ZCodeNativePluginAttachmentResult> {
      const parsed = zcodeNativePluginAttachmentParamsSchema.safeParse(raw);
      if (!parsed.success) return invalid;
      const params = parsed.data;
      const runtime = getRuntime();
      if (!runtime) return { status: "error", code: "attachment-failed" };

      if (params.action === "detach") {
        if (isUnsupportedNativePluginScope(params.workspace)) return unsupportedScope;
        const attachmentId = attachmentIdFor(params.attachmentId, params.workspace);
        // 旧端口迟到的 detach 不能撤销新连接的附件：代次不是当前活动值就明确拒绝。
        // 乱序到达的下一条连接关闭仍记入该附件的关闭水位，由 registry 决定是否回收。
        if (!runtime.clientAttachments.detachClient(attachmentId, params.connectionGeneration)) {
          return stale;
        }
        return ok;
      }

      if (isUnsupportedNativePluginScope(params.workspace)) return unsupportedScope;
      try {
        runtime.clientAttachments.attachClient({
          attachmentId: attachmentIdFor(params.attachmentId, params.workspace),
          connectionGeneration: params.connectionGeneration,
          kind: params.clientKind,
          toolInteractionVersion:params.toolInteractionVersion,
          profile: deliveryProfileForKind(params.clientKind),
          workspaceKey: workspaceKey(
            params.workspace.workspaceIdentity,
            params.workspace.workspacePath,
          ),
        });
        if(params.clientKind==="desktop")opened?.(params.workspace,attachmentIdFor(params.attachmentId,params.workspace));
        // 成功 attach 的回执交付本 Host 标识：窗口 Host 只有这一处来源，请求帧里没有
        // 可以覆盖它的字段（schema 会整帧拒绝自报的 hostId）。
        return { status: "ok", hostId: runtime.hostId } as const;
      } catch (error) {
        if ((error as { code?: unknown }).code === "plugin_runtime_stale_attachment") {
          return stale;
        }
        return { status: "error", code: "attachment-failed" };
      }
    },
  };
}

const unsupportedScope = { status: "error", code: "unsupported-scope" } as const;
const stale = { status: "error", code: "stale-generation" } as const;

/**
 * 附件按（连接，工作区）登记：一个连接可以同时为多个工作区持有附件，
 * 而授权与绑定都以工作区为单位校验。分隔符由 Host 侧同一推导，双方不需要解析它。
 */
export function attachmentIdFor(
  connectionAttachmentId: string,
  workspace: { workspaceIdentity?: string; workspacePath: string },
): string {
  return `${connectionAttachmentId}#${workspaceKey(workspace.workspaceIdentity, workspace.workspacePath)}`;
}

/** 本机 Host 只服务本机授权：远端 workspace 不登记附件，也不交付任何原生内容。 */
export function isUnsupportedNativePluginScope(workspace: {
  remoteSessionId?: string;
  workspaceIdentity?: string;
}): boolean {
  return Boolean(
    workspace.remoteSessionId || isRemoteWorkspaceIdentity(workspace.workspaceIdentity ?? ""),
  );
}
