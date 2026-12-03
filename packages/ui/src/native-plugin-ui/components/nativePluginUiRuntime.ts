import type { PluginUiScalar } from "@picode/plugin-sdk";
import type { NativePluginUiActionAvailability, NativePluginUiFormValues } from "../contract.js";

/**
 * 渲染器与宿主之间的窄内部接口。
 */
export interface NativePluginUiRuntime {
  resolve(actionId: string): NativePluginUiActionAvailability;
  /**
   * `trusted` 来自节点的真实点击/提交事件，渲染器不批量、不重放、不伪造手势。
   */
  invoke(actionId: string, gesture: NativePluginUiGesture): void;
  onCancel?(): void;
  openSurface?(surfaceId: string, params?: Record<string, PluginUiScalar>): void;
  streams?: Readonly<Record<string, string>>;
}

export interface NativePluginUiGesture {
  trusted: boolean;
  input?: NativePluginUiFormValues | Record<string, PluginUiScalar>;
}
