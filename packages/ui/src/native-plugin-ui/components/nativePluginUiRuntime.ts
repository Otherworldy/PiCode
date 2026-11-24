import type { NativePluginUiActionAvailability, NativePluginUiFormValues } from "../contract.js";

/**
 * 渲染器与宿主之间的窄内部接口。
 *
 * `resolve` 只回答「这个动作现在能不能触发」，`invoke` 只在真实用户手势后调用一次。
 * 它由视图根组件按授权快照与单飞状态构造，不给节点组件任何横向能力。
 */
export interface NativePluginUiRuntime {
  resolve(actionId: string): NativePluginUiActionAvailability;
  /**
   * `trusted` 来自节点的真实点击/提交事件，渲染器不批量、不重放、不伪造手势；
   * 不可信调用不会转给宿主。表单提交时才带归一后的字段值。
   */
  invoke(actionId: string, gesture: NativePluginUiGesture): void;
}

export interface NativePluginUiGesture {
  trusted: boolean;
  input?: NativePluginUiFormValues;
}
