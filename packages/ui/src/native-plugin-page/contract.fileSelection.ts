/**
 * 隔离页 select-file 的线上形状与通道控制面。
 *
 * 一条请求只有关联号，结算一次性：控制面与线上形状放在一起，通道接口只暴露这个分组。
 */

import type { PluginScopedPlatformIntentResult } from "@picode/shared";
import type { NativePluginPageFrameEnvelope } from "./contract.page.js";

/**
 * 页面 `selectFileRequest` 的关联号形状：只允许 base64url 字符，没有 `/`、`\`、`:`、`.`、`%`，
 * 因此既不是路径也不是 URL。它只是本次请求的关联键，不参与实例或连接身份判定。
 */
export const NATIVE_PLUGIN_PAGE_SELECT_FILE_REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/u;

/**
 * 宿主 → 页面的选择结果帧。`result` 是共享 `select-file` 回执（没有 `detail`、路径、工作区键或票据），
 * 只能从受理过同一条 `requestId` 的通道发出。
 */
export interface NativePluginPageSelectFileResultFrame extends NativePluginPageFrameEnvelope {
  type: "selectFileResult";
  requestId: string;
  result: PluginScopedPlatformIntentResult;
}

/**
 * 宿主侧执行器：由产品入口注入（隔离页接入 `executeNativePluginFileSelection`）。
 *
 * - `trusted` 只来自宿主自己按钮的真实点击（`event.nativeEvent.isTrusted`），页面无法伪造；
 * - `isCurrent` 复核通道、待处理请求与文档，执行器在打开选择框前后都可以询问；
 * - 返回共享 `select-file` 回执；抛错由调用方按失败结算，不冒充取消。
 */
export type NativePluginPageSelectFileExecutor = (input: {
  requestId: string;
  trusted: boolean;
  isCurrent: () => boolean;
}) => Promise<PluginScopedPlatformIntentResult>;

/** 每实例通道的 select-file 控制面：待处理项与一次性结算都属于同一条请求。 */
export interface NativePluginPageChannelFileSelection {
  /** 当前待处理的 select-file 请求号；没有时为 `null`，关闭后恒为 `null`。 */
  readonly request: string | null;
  /**
   * 构造选择结果帧并一次性消费待处理项。通道必须仍是 `ready`、`requestId` 必须等于待处理项，
   * `result` 必须通过共享 `select-file` schema；任一不满足返回 `null` 且不消费。
   */
  prepareResult(input: {
    requestId: string;
    result: unknown;
  }): NativePluginPageSelectFileResultFrame | null;
  /** 文档替换/请求作废：只清空匹配的待处理项，不发帧；没有匹配时返回 `false`。 */
  release(requestId: string): boolean;
}
