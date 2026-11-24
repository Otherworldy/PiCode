/**
 * 原生插件 `select-file` 的私有 Host 交接合成器（OpenSpec task 4.6 的中间层）。
 *
 * 输入是已认证客户端的交接帧，输出是共享 `select-file` 回执所需的 Host 结果：
 *
 * ```text
 * handover(connection, request)
 *   ├─ 严格解析载荷          ← 多字段/伪造票据形状直接拒绝，票据不消耗
 *   ├─ resolveAttachment     ← scope + 本地工作区根，只由 Host 从真实连接推导
 *   ├─ selections.consume    ← 一次性；逐字段比较票据绑定
 *   ├─ 来源配对复核          ← selection.source 必须等于票据绑定的 source
 *   └─ references.issue*     ← 受管引用的唯一所有者
 * ```
 *
 * 不信任插件帧：帧里没有附件、工作区、实例、客户端类别或来源可信字段；身份只能由 Host 给出。
 * 本模块不读文件系统、不弹选择框、不新增引用状态：字节与寿命只有引用所有者一份。
 */

import {
  decodePluginPlatformHandoverBytes,
  parsePluginPlatformHandoverRequest,
  PLUGIN_PLATFORM_SELECTION_MAX_BYTES,
  type PluginPlatformHandoverRejectionReason,
} from "@picode/shared";
import type { PluginFileReferenceIssueOutcome } from "./nativePluginFileReferencesContract.js";
import type {
  CreatePluginPlatformHandoverOptions,
  PluginPlatformHandover,
  PluginPlatformHandoverOutcome,
  PluginPlatformSelectionConnection,
  PluginPlatformSelectionConsumeRejectionReason,
} from "./nativePluginPlatformSelectionContract.js";

export * from "./nativePluginPlatformSelectionContract.js";

export function createPluginPlatformHandover(
  options: CreatePluginPlatformHandoverOptions,
): PluginPlatformHandover {
  async function handover(input: {
    connection: PluginPlatformSelectionConnection;
    request: unknown;
  }): Promise<PluginPlatformHandoverOutcome> {
    // 先解析再消费：形状不合格的帧连票据都不消耗，别的连接也不能借坏帧作废当前选择。
    const parsed = parsePluginPlatformHandoverRequest(input.request);
    if (!parsed.ok) return { status: "rejected", reason: "invalid-request" };
    const { ticketId, selection } = parsed.request;

    let binding: Awaited<ReturnType<CreatePluginPlatformHandoverOptions["resolveAttachment"]>>;
    try {
      binding = await options.resolveAttachment(input.connection);
    } catch {
      binding = null;
    }
    if (!binding) return { status: "rejected", reason: "attachment-not-attested" };

    const consumed = await options.selections.consume({ ticketId, scope: binding.scope });
    if (consumed.status !== "consumed") {
      return { status: "rejected", reason: mapConsumeRejection(consumed.reason) };
    }
    // 票据绑定来源：桌面只能兑换工作区引用，配对手机只能兑换客户端设备引用。
    if (consumed.ticket.source !== selection.source) {
      return { status: "rejected", reason: "source-mismatch" };
    }

    if (selection.source === "workspace") {
      // 远端工作区没有本地根：不拿工作区 key 当路径，也不打开任何文件。
      const workspaceRoot = binding.workspaceRoot;
      if (!workspaceRoot) return { status: "rejected", reason: "target-outside-workspace" };
      return toOutcome(
        await options.references.issueWorkspaceFile({
          scope: binding.scope,
          workspaceRoot,
          path: selection.path,
          // 实例身份只来自票据（CLI 在签发时解析）；交接帧里没有可以覆盖它的字段。
          instance: consumed.instance,
        }),
      );
    }

    const bytes = decodePluginPlatformHandoverBytes(selection.base64);
    if (!bytes || bytes.byteLength > PLUGIN_PLATFORM_SELECTION_MAX_BYTES) {
      return { status: "rejected", reason: "file-too-large" };
    }
    return toOutcome(
      await options.references.issueClientFile({
        scope: binding.scope,
        displayName: selection.displayName,
        bytes,
      }),
    );
  }

  return { handover };
}

/** 票据原因 → 交接拒绝原因。没有可用附件的端口关闭与「未认证」同归类。 */
function mapConsumeRejection(
  reason: PluginPlatformSelectionConsumeRejectionReason,
): PluginPlatformHandoverRejectionReason {
  switch (reason) {
    case "ticket-unknown":
    case "ticket-used":
    case "ticket-expired":
    case "attachment-mismatch":
    case "instance-not-authorized":
      return reason;
    case "disposed":
      return "attachment-not-attested";
    case "invalid-request":
      return "invalid-request";
  }
}

/** 引用所有者的结果原样上抛：拒绝与失稳都不在这里重新归类，只由回执映射投影共享码。 */
function toOutcome(issued: PluginFileReferenceIssueOutcome): PluginPlatformHandoverOutcome {
  if (issued.status === "issued") return { status: "handed-over", reference: issued.reference };
  if (issued.status === "rejected") return { status: "rejected", reason: issued.reason };
  return { status: "failed", reason: issued.reason };
}
