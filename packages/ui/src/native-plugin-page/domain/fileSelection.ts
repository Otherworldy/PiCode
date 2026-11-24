import type {
  NativePluginPageChannel,
  NativePluginPageSelectFileExecutor,
  NativePluginPageSelectFileResultFrame,
} from "../contract.js";

/**
 * 隔离页 `select-file` 的宿主侧结算。
 *
 * 三个不变量：
 * - **只有用户手势执行**：`trusted` 直接来自宿主按钮的 `event.nativeEvent.isTrusted`，脚本派发的点击
 *   不执行、不结算，待处理请求保持给真实用户。
 * - **只交付当前请求**：通道仍是 `ready`、待处理号仍是这一条、文档没有被替换，三者同时成立才投递；
 *   否则只释放待处理项，不发帧。
 * - **一次性**：结果帧构造成功即消费待处理项，重复结算不会发出第二帧。
 */
export interface NativePluginPageSelectFileSettlement {
  channel: NativePluginPageChannel;
  requestId: string;
  /** 在请求文档转交的专用端口投递结果。 */
  post: (frame: NativePluginPageSelectFileResultFrame) => void;
  /** 文档仍是发出请求的那一份。 */
  isDocumentCurrent: () => boolean;
}

export interface NativePluginPageSelectFileRun extends NativePluginPageSelectFileSettlement {
  trusted: boolean;
  execute: NativePluginPageSelectFileExecutor;
}

/** 请求是否仍是本实例、本文档当前待处理的那一条。 */
export function selectFileRequestIsCurrent(input: {
  channel: NativePluginPageChannel;
  requestId: string;
  isDocumentCurrent: () => boolean;
}): boolean {
  return (
    input.channel.state === "ready" &&
    input.channel.fileSelection.request === input.requestId &&
    input.isDocumentCurrent()
  );
}

/**
 * 用给定结果结算当前待处理请求；返回是否投递了一帧。
 * 请求已失效（别的请求号、已结算、通道关闭、文档替换）时返回 `false`，绝不发帧。
 */
export function settleNativePluginPageSelectFile(
  input: NativePluginPageSelectFileSettlement & { result: unknown },
): boolean {
  if (!selectFileRequestIsCurrent(input)) return false;
  const frame = input.channel.fileSelection.prepareResult({
    requestId: input.requestId,
    result: input.result,
  });
  if (!frame) return false;
  input.post(frame);
  return true;
}

/** 宿主取消：已受理但用户没有选择时结算为 `cancelled(selection)`，不占住实例。 */
export function dismissNativePluginPageSelectFile(
  input: NativePluginPageSelectFileSettlement,
): boolean {
  return settleNativePluginPageSelectFile({
    ...input,
    result: { intent: "select-file", stage: "selection", status: "cancelled" },
  });
}

/**
 * 受信点击执行一次选择：先复核手势与当前请求，再调用注入的执行器（选择框在同一个调用栈里打开），
 * 最后按当前实例文档投递结果。执行器抛错按 `failed` / `file-selection-failed` 结算，不冒充取消。
 */
export async function runNativePluginPageSelectFile(
  input: NativePluginPageSelectFileRun,
): Promise<"posted" | "ignored"> {
  // 脚本派发的点击不执行，也不结算：待处理项留给真实用户。
  if (!input.trusted) return "ignored";
  if (!selectFileRequestIsCurrent(input)) return "ignored";
  let result: unknown;
  try {
    result = await input.execute({
      isCurrent: () =>
        selectFileRequestIsCurrent({
          channel: input.channel,
          isDocumentCurrent: input.isDocumentCurrent,
          requestId: input.requestId,
        }),
      requestId: input.requestId,
      trusted: true,
    });
  } catch {
    result = { intent: "select-file", reason: "file-selection-failed", status: "failed" };
  }
  if (!selectFileRequestIsCurrent(input)) {
    // 换代与关闭由端口持有者释放。新文档可重用同一关联号，旧结算不得动它。
    return "ignored";
  }
  return settleNativePluginPageSelectFile({ ...input, result }) ? "posted" : "ignored";
}
