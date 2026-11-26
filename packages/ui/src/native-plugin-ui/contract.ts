import type { PluginUiActionResult, PluginUiScalar } from "@picode/plugin-sdk";

/** 宿主渲染器消费 SDK 的节点契约；不维护第二份 schema。 */
export { PLUGIN_UI_NODE_TYPES as NATIVE_PLUGIN_UI_NODE_TYPES } from "@picode/plugin-sdk";
export type {
  PluginUiButtonSize as NativePluginUiButtonSize,
  PluginUiButtonTone as NativePluginUiButtonTone,
  PluginUiFormField as NativePluginUiFormField,
  PluginUiIconName as NativePluginUiIconName,
  PluginUiNode as NativePluginUiNode,
  PluginUiStatusTone as NativePluginUiStatusTone,
} from "@picode/plugin-sdk";

/** 表单提交载荷只含声明字段，值按字段类型归一。 */
export type NativePluginUiFormValues = Record<string, string | number | boolean>;

/** 一次显式调用：只由真实用户手势产生，渲染器不批量、不重放。 */
export interface NativePluginUiInvocation {
  actionId: string;
  /** 表单提交携带归一后的字段值，或按钮声明的绑定参数。 */
  input?: NativePluginUiFormValues | Record<string, PluginUiScalar>;
}

/** 回执只消费宿主状态；错误码不承载正文、凭据或本地路径。 */
export type NativePluginUiInvokeResult = Pick<
  PluginUiActionResult,
  "status" | "code" | "retryable"
>;

/** 宿主捕获目标、授权与真实手势，渲染器不参与判定。 */
export type NativePluginUiInvokeHandler = (
  invocation: NativePluginUiInvocation,
) => Promise<NativePluginUiInvokeResult>;

export type NativePluginUiActionBlockReason = "not-authorized" | "pending";

export interface NativePluginUiActionAvailability {
  available: boolean;
  reason?: NativePluginUiActionBlockReason;
}
