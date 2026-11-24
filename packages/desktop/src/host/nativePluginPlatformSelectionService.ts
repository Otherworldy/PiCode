/**
 * 原生插件 `select-file` / `open-workspace-file` 的每条附件选择服务（OpenSpec task 4.6 客户端执行切片）。
 *
 * 这是合成器唯一的 Renderer/配对手机入口：一条已认证连接一个服务实例，三个命令。
 *
 * ```text
 * ticket({workspace, instance句柄})
 *   → 来源由共享设备表按 clientKind 决定（调用方给不了 source）
 *   → forWorkspace(workspace)             ← 该端口自己的 attachWorkspace 校验工作区
 *   → issue({instance句柄, source})        ← 实例身份只由 CLI 复核帧解析
 *
 * handover({workspace, request:{ticketId, selection}})
 *   → 连接身份 = 本端口 facade 的 attachmentId / connectionGeneration / clientKind
 *   → forWorkspace(workspace) → handover({connection, request})
 *   → pluginPlatformHandoverReceipt()      ← 共享 select-file 码，路径与工作区 key 不外泄
 *
 * open({workspace, instance句柄, referenceId})
 *   → 配对手机/Web：workspace-host-requires-desktop-client，不触达引用所有者
 *   → 桌面：forWorkspace(workspace) → openWorkspaceFile({instance句柄, referenceId})
 *   → 解析出的锚定根与路径只回到当前已认证客户端（插件帧仍只有意图 ID 与引用）
 * ```
 *
 * 帧里没有可以覆盖身份的字段：`hostId`、附件 id、连接代次、客户端类别、来源与实例绑定
 * 全部由 Host 侧端口与 CLI 复核帧给出；`workspace` 只是「这次交接属于哪个工作区」的键。
 * 本模块不新增状态（票据与引用都在组合器里），只在端口退休后回答 `disposed`。
 */
import {
  pluginPlatformHandoverReceipt,
  pluginPlatformOpenWorkspaceFileRequestSchema,
  pluginPlatformSelectionHandoverRequestSchema,
  pluginPlatformSelectionTicketRequestSchema,
  pluginScopedPlatformIntentDevice,
  type PluginPlatformHandoverHostResult,
  type PluginPlatformOpenHostResult,
  type PluginScopedPlatformClientKind,
  type PluginScopedPlatformFileReferenceSource,
  type PluginScopedPlatformIntentResult,
  type PluginPlatformSelectionTicketOutcome,
  type ZCodeWorkspaceRef,
} from "@picode/shared";
import type { NativePluginPlatformSelectionByWorkspace } from "./nativePluginPlatformSelection.js";
import type { PluginFileReferenceOpenOutcome } from "@picode/services";

/** 该端口的附件身份：全部来自 Main 建立的连接与该端口的 facade，不是调用方给的。 */
export interface NativePluginPlatformSelectionAttachmentIdentity {
  attachmentId: string;
  connectionGeneration: number;
  clientKind: PluginScopedPlatformClientKind;
}

export interface CreateNativePluginPlatformSelectionServiceOptions {
  attachment: NativePluginPlatformSelectionAttachmentIdentity;
  /** 该端口的按工作区组合：票据与引用都在它里面，服务不另存。 */
  selection: NativePluginPlatformSelectionByWorkspace;
}

export interface NativePluginPlatformSelectionService {
  /** 申请一次性票据；来源由设备表决定，Web 与远端工作区在签发之前就被拒绝。 */
  ticket(input: unknown): Promise<PluginPlatformSelectionTicketOutcome>;
  /** 交接帧 → 共享 `select-file` 回执；身份只来自本端口的附件。 */
  handover(input: unknown): Promise<PluginScopedPlatformIntentResult>;
  /**
   * 打开此前签发的 `workspace` 引用：配对手机/Web 先按共享可用性原因结算，桌面才进入引用所有者。
   * 解析出的目标只回到当前已认证客户端，插件帧里仍然只有意图 ID 与不透明引用。
   */
  open(input: unknown): Promise<PluginPlatformOpenHostResult>;
  /** 端口关闭/配对轮换：组合器（票据与引用）一起回收，并从此回答 `disposed`。 */
  dispose(): Promise<void>;
}

/**
 * 该客户端类别的选择来源：桌面在目标工作区里选，配对手机在本机选后转交。
 * Web 既没有已配对附件也没有本机转交路径，直接返回 undefined 由调用方拒绝。
 */
function selectionSourceFor(
  clientKind: PluginScopedPlatformClientKind,
): PluginScopedPlatformFileReferenceSource | undefined {
  if (clientKind !== "desktop" && clientKind !== "mobile") return undefined;
  return pluginScopedPlatformIntentDevice("select-file", clientKind) === "workspace-host"
    ? "workspace"
    : "client-device";
}

/** 远端工作区没有本地根，也不由本机 Host 持有：不签发、不打开文件。 */
function isLocalWorkspace(workspace: ZCodeWorkspaceRef): boolean {
  return workspace.remoteSessionId === undefined;
}

const REJECTED_INVALID_REQUEST: PluginPlatformSelectionTicketOutcome = {
  status: "rejected",
  reason: "invalid-request",
};

/**
 * 引用所有者的打开结果 → 私有 Host 结果。
 * `missing` 与共享 `reference-*` 码一一对应；`rejected` 已经是稳定码，原样上抛。
 */
function openResult(outcome: PluginFileReferenceOpenOutcome): PluginPlatformOpenHostResult {
  if (outcome.status === "opened") {
    return {
      status: "resolved",
      reference: outcome.reference,
      workspaceRoot: outcome.workspaceRoot,
      path: outcome.path,
    };
  }
  if (outcome.status === "missing") {
    switch (outcome.reason) {
      case "expired":
        return { status: "rejected", reason: "reference-expired" };
      case "unknown":
        return { status: "rejected", reason: "reference-unknown" };
      case "scope-mismatch":
      case "generation-stale":
        return { status: "rejected", reason: "reference-scope-mismatch" };
    }
  }
  return { status: "rejected", reason: outcome.reason };
}

export function createNativePluginPlatformSelectionService(
  options: CreateNativePluginPlatformSelectionServiceOptions,
): NativePluginPlatformSelectionService {
  const { attachment, selection } = options;
  let disposal: Promise<void> | undefined;

  function disposed(): boolean {
    return disposal !== undefined;
  }

  /** 交接失败统一走 Host 结果的回执映射：没有可用附件按 `client-not-paired`。 */
  function receiptFor(outcome: PluginPlatformHandoverHostResult): PluginScopedPlatformIntentResult {
    return pluginPlatformHandoverReceipt(outcome);
  }

  return {
    async ticket(input) {
      if (disposed()) return { status: "rejected", reason: "disposed" };
      const parsed = pluginPlatformSelectionTicketRequestSchema.safeParse(input);
      if (!parsed.success) return REJECTED_INVALID_REQUEST;
      const source = selectionSourceFor(attachment.clientKind);
      if (source === undefined) return REJECTED_INVALID_REQUEST;
      if (!isLocalWorkspace(parsed.data.workspace)) return REJECTED_INVALID_REQUEST;
      const composed = await selection.forWorkspace(parsed.data.workspace);
      if (disposed()) return { status: "rejected", reason: "disposed" };
      // 没有 attach 回执（旧 CLI、无 owner、远端 workspace）就不签发，也不回填默认值。
      if (!composed) return { status: "rejected", reason: "not-authorized" };
      return composed.issue({ instance: parsed.data.instance, source });
    },
    async handover(input) {
      if (disposed()) {
        return receiptFor({ status: "rejected", reason: "attachment-not-attested" });
      }
      const parsed = pluginPlatformSelectionHandoverRequestSchema.safeParse(input);
      if (!parsed.success) {
        return receiptFor({ status: "rejected", reason: "invalid-request" });
      }
      if (!isLocalWorkspace(parsed.data.workspace)) {
        return receiptFor({ status: "rejected", reason: "invalid-request" });
      }
      const composed = await selection.forWorkspace(parsed.data.workspace);
      if (disposed()) {
        return receiptFor({ status: "rejected", reason: "attachment-not-attested" });
      }
      if (!composed) {
        return receiptFor({ status: "rejected", reason: "attachment-not-attested" });
      }
      return receiptFor(
        await composed.handover({
          connection: {
            attachmentId: attachment.attachmentId,
            connectionGeneration: attachment.connectionGeneration,
            clientKind: attachment.clientKind,
          },
          request: parsed.data.request,
        }),
      );
    },
    async open(input) {
      if (disposed()) return { status: "rejected", reason: "attachment-not-attested" };
      // 配对手机/独立 Web 到不了桌面宿主：按共享可用性原因结算，不触达引用所有者，也不打开任何文件。
      if (attachment.clientKind !== "desktop") {
        return { status: "unavailable", reason: "workspace-host-requires-desktop-client" };
      }
      const parsed = pluginPlatformOpenWorkspaceFileRequestSchema.safeParse(input);
      if (!parsed.success) return { status: "rejected", reason: "invalid-request" };
      if (!isLocalWorkspace(parsed.data.workspace)) {
        return { status: "rejected", reason: "invalid-request" };
      }
      const composed = await selection.forWorkspace(parsed.data.workspace);
      if (disposed()) return { status: "rejected", reason: "attachment-not-attested" };
      if (!composed) return { status: "rejected", reason: "attachment-not-attested" };
      return openResult(
        await composed.openWorkspaceFile({
          instance: parsed.data.instance,
          referenceId: parsed.data.referenceId,
        }),
      );
    },
    dispose() {
      disposal ??= selection.dispose();
      return disposal;
    },
  };
}
