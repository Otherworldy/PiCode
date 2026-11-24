/**
 * 隔离页 copy-text 的线上形状与通道控制面。
 *
 * 与 select-file 共用同一套信封与「一次请求转交一个专用端口」的传输，但待处理项各自独立：
 * 复制文本不会顶掉在途的文件选择请求，反之亦然。
 */

import type { PluginScopedPlatformIntentResult } from "@picode/shared";
import type { NativePluginPageFrameEnvelope } from "./contract.page.js";

/**
 * 页面 `copyTextRequest` 的关联号形状：与 select-file 同口径。只允许 base64url 字符，没有 `/`、`\`、`:`、`.`、`%`，
 * 因此既不是路径也不是 URL；它只是本次请求的关联键，不参与实例或连接身份判定。
 */
export const NATIVE_PLUGIN_PAGE_COPY_TEXT_REQUEST_ID_PATTERN =
  /^[A-Za-z0-9_-]{1,64}$/u;

/**
 * 宿主 → 页面的复制结果帧。`result` 是共享 `copy-text` 回执（`completed` / `rejected` / `failed` / `unavailable`），
 * 不带文本、`detail`、设备或目标，只能从受理过同一条 `requestId` 的通道发出。
 */
export interface NativePluginPageCopyTextResultFrame extends NativePluginPageFrameEnvelope {
  type: "copyTextResult";
  requestId: string;
  result: PluginScopedPlatformIntentResult;
}

/**
 * 宿主侧执行器：由产品入口注入（接 `navigator.clipboard.write` 与活体授权复核）。
 *
 * - `authorize` 在渲染确认条**之前**调用：`open` 投影只是打开那一刻的事实，撤权、换代与连接失效必须再问一次；
 * - `run` 必须在返回 promise 之前同步调用 `clipboard.write([new ClipboardItem(...)])`：浏览器只允许在用户激活
 *   的任务里开始剪贴板写入，点击与写入调用之间不能插入 await；字节由 `ClipboardItem` 的表示 promise 延迟提供；
 * - 那个表示 promise 在交付字节**之前**再问一次 `authorize()` 并复核 `isCurrent()`：确认条显示后撤权或换代时
 *   拒绝表示，平台拿不到可写内容；
 * - `isCurrent` 复核通道、待处理请求与文档，执行器在写入前后都可以询问；
 * - 返回共享 `copy-text` 回执；表示被拒（授权/实例失效）按 `rejected` / `intent-unsupported` 结算，平台写入失败
 *   才是 `failed` / `clipboard-write-failed`；抛错由调用方按失败结算，不冒充取消。
 */
export interface NativePluginPageCopyTextExecutor {
  /** 显示确认条前的活体授权复核；撤权、换代或连接失效返回 `false`（抛错同样不授权）。 */
  authorize(): Promise<boolean>;
  run(input: {
    requestId: string;
    text: string;
    /** 只来自宿主自己按钮的真实点击（`event.nativeEvent.isTrusted`），页面无法伪造。 */
    trusted: boolean;
    isCurrent: () => boolean;
  }): Promise<PluginScopedPlatformIntentResult>;
}

/** 每实例通道的 copy-text 控制面：待处理项与一次性结算都属于同一条请求。 */
export interface NativePluginPageChannelCopyText {
  /** 当前待处理的 copy-text 请求号；没有时为 `null`，关闭后恒为 `null`。 */
  readonly request: string | null;
  /**
   * 构造复制结果帧并一次性消费待处理项。通道必须仍是 `ready`、`requestId` 必须等于待处理项、
   * `result` 必须通过共享 schema 且意图为 `copy-text`；任一不满足返回 `null` 且不消费。
   */
  prepareResult(input: {
    requestId: string;
    result: unknown;
  }): NativePluginPageCopyTextResultFrame | null;
  /** 文档替换/请求作废：只清空匹配的待处理项，不发帧；没有匹配时返回 `false`。 */
  release(requestId: string): boolean;
}
