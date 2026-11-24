import type {
  NativePluginPageChannel,
  NativePluginPageCopyTextExecutor,
  NativePluginPageCopyTextResultFrame,
} from "../contract.js";

/**
 * 隔离页 `copy-text` 的宿主侧结算。
 *
 * 四个不变量：
 * - **没有手势不写**：`trusted` 直接来自宿主按钮的 `event.nativeEvent.isTrusted`，脚本派发的点击
 *   不执行、不结算，待处理请求保持给真实用户。
 * - **点击与写入同一个任务**：`runNativePluginPageCopyText` 不是 `async`，在返回 promise 之前就调用执行器；
 *   执行器也承诺先同步调用 `clipboard.write` 再返回（字节由表示 promise 延迟提供）。两者之间不允许出现 await，
 *   否则浏览器会认为写入不在用户激活里。
 * - **只交付当前请求**：通道仍是 `ready`、待处理号仍是这一条、文档没有被替换，三者同时成立才投递；
 *   否则只释放待处理项，不发帧。
 * - **一次性**：结果帧构造成功即消费待处理项，重复结算不会发出第二帧。
 */
export interface NativePluginPageCopyTextSettlement {
  channel: NativePluginPageChannel;
  requestId: string;
  /** 在请求文档转交的专用端口投递结果。 */
  post: (frame: NativePluginPageCopyTextResultFrame) => void;
  /** 文档仍是发出请求的那一份。 */
  isDocumentCurrent: () => boolean;
}

export interface NativePluginPageCopyTextRun extends NativePluginPageCopyTextSettlement {
  trusted: boolean;
  text: string;
  execute: NativePluginPageCopyTextExecutor["run"];
}

const writeFailed = {
  intent: "copy-text",
  reason: "clipboard-write-failed",
  status: "failed",
} as const;

/** 授权复核未通过：共享契约没有 "not-granted" 终态，`intent-unsupported` 就是它。 */
const notGranted = {
  intent: "copy-text",
  reason: "intent-unsupported",
  status: "rejected",
} as const;

/** 请求是否仍是本实例、本文档当前待处理的那一条。 */
export function copyTextRequestIsCurrent(input: {
  channel: NativePluginPageChannel;
  requestId: string;
  isDocumentCurrent: () => boolean;
}): boolean {
  return (
    input.channel.state === "ready" &&
    input.channel.copyText.request === input.requestId &&
    input.isDocumentCurrent()
  );
}

/**
 * 用给定结果结算当前待处理请求；返回是否投递了一帧。
 * 请求已失效（别的请求号、已结算、通道关闭、文档替换）时返回 `false`，绝不发帧。
 */
export function settleNativePluginPageCopyText(
  input: NativePluginPageCopyTextSettlement & { result: unknown },
): boolean {
  if (!copyTextRequestIsCurrent(input)) return false;
  const frame = input.channel.copyText.prepareResult({
    requestId: input.requestId,
    result: input.result,
  });
  if (!frame) return false;
  input.post(frame);
  return true;
}

/**
 * 授权复核的结论只能在请求仍是当前待处理项时生效。
 *
 * 复核是异步的，期间请求可能已被释放、文档被替换或通道关闭：这时答案已经失效，丢弃即可（不渲染确认条、
 * 不发帧、不写剪贴板）。只有「仍然当前」且「已授权」才进入确认条；未授权结算一次 `rejected` /
 * `intent-unsupported`，不再给第二条补救路径。
 *
 * 复核只决定「要不要显示确认条」，不会在点击与写入之间插入 await：写入仍由 `runNativePluginPageCopyText`
 * 在点击任务里同步开始。
 */
export function applyNativePluginPageCopyTextAuthorization(
  input: NativePluginPageCopyTextSettlement & { authorized: boolean },
): "pending" | "settled" | "dropped" {
  const { channel, isDocumentCurrent, post, requestId } = input;
  const current = { channel, isDocumentCurrent, post, requestId };
  if (!copyTextRequestIsCurrent(current)) return "dropped";
  if (input.authorized) return "pending";
  return settleNativePluginPageCopyText({ ...current, result: notGranted })
    ? "settled"
    : "dropped";
}

/**
 * 宿主取消：用户在确认条上放弃这次复制，结算为 `rejected` / `gesture-missing`。
 *
 * 共享契约没有 `copy-text` 的 `cancelled` 终态：取消就是「没有接纳到手势」，既不是失败也不是成功回执，
 * 这样页面不会把用户放弃误当成剪贴板已经写入。
 */
export function dismissNativePluginPageCopyText(
  input: NativePluginPageCopyTextSettlement,
): boolean {
  return settleNativePluginPageCopyText({
    ...input,
    result: {
      intent: "copy-text",
      reason: "gesture-missing",
      status: "rejected",
    },
  });
}

/**
 * 受信点击执行一次复制。
 *
 * **不是 `async`**：先同步调用执行器（执行器在返回 promise 之前调用 `clipboard.write`），只把「等待写入结算」
 * 与「投递回执」放到 promise 之后。执行器抛错按 `failed` / `clipboard-write-failed` 结算，不冒充取消。
 */
export function runNativePluginPageCopyText(
  input: NativePluginPageCopyTextRun,
): Promise<"posted" | "ignored"> {
  // 脚本派发的点击不执行，也不结算：待处理项留给真实用户。
  if (!input.trusted) return Promise.resolve("ignored");
  if (!copyTextRequestIsCurrent(input)) return Promise.resolve("ignored");
  const isCurrent = () =>
    copyTextRequestIsCurrent({
      channel: input.channel,
      isDocumentCurrent: input.isDocumentCurrent,
      requestId: input.requestId,
    });
  let written: Promise<unknown>;
  try {
    // 同步调用点：`clipboard.write` 必须在这里被调用，不能推后到 await 之后。
    written = Promise.resolve(
      input.execute({
        isCurrent,
        requestId: input.requestId,
        text: input.text,
        trusted: true,
      }),
    );
  } catch {
    written = Promise.resolve(writeFailed);
  }
  return written.then(
    (result) => {
      // 换代与关闭由端口持有者释放。新文档可重用同一关联号，旧结算不得动它。
      if (!isCurrent()) return "ignored" as const;
      return settleNativePluginPageCopyText({ ...input, result })
        ? "posted"
        : "ignored";
    },
    () => {
      if (!isCurrent()) return "ignored" as const;
      return settleNativePluginPageCopyText({ ...input, result: writeFailed })
        ? "posted"
        : "ignored";
    },
  );
}
