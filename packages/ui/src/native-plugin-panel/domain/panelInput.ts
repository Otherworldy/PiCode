import type {
  NativePluginUiFormValues,
  NativePluginUiInvokeResult,
  NativePluginUiNode,
} from "@/native-plugin-ui/index.js";
import {
  invokeNativePluginPanelRunner,
  type NativePluginPanelRunnerInstance,
} from "./panelRunner.js";

/**
 * 会话面板的会话输入路由。
 *
 * 声明了 `submits: "session-input"` 的按钮/表单，经真实用户手势触发后由 Host 提交成一次会话
 * 输入：正文归一、目标会话与插件来源都来自打开面板时签发的实例句柄，客户端不构造命令，也不
 * 自带会话、工作区或来源字段。
 *
 * 这里只做两件纯决策：这次手势是否声明为会话输入，以及句柄失效后按哪个稳定码结束。
 * 未声明或本次未授权的动作返回 `undefined`，由调用方交回 runner 路径；两者不会互相降级。
 */

/** 面板边界上的稳定码：句柄换代、会话切换或附件断开后不再提交，也不重试。 */
export const NATIVE_PLUGIN_PANEL_INPUT_CODES = {
  detached: "native_panel_input_detached",
} as const;

/**
 * 正文来源：
 * - `field`：表单里声明的文本字段，取用户填写并归一后的值；
 * - `declared`：按钮声明的固定正文（用户点的就是这条声明文案）。
 */
export type NativePluginPanelInputRoute =
  | { kind: "declared"; text: string }
  | { kind: "field"; fieldId: string };

function readRoute(
  node: Extract<NativePluginUiNode, { type: "button" | "form" }>,
): NativePluginPanelInputRoute | undefined {
  if (node.submits === undefined) return undefined;
  if (node.type === "form") {
    return node.textField === undefined ? undefined : { fieldId: node.textField, kind: "field" };
  }
  return node.text === undefined ? undefined : { kind: "declared", text: node.text };
}

/** 视树里声明了输入路由的动作；同一动作多处引用时以第一次声明为准（与控件口径一致）。 */
export function collectNativePluginPanelInputRoutes(
  view: NativePluginUiNode,
): ReadonlyMap<string, NativePluginPanelInputRoute> {
  const routes = new Map<string, NativePluginPanelInputRoute>();
  const visit = (node: NativePluginUiNode): void => {
    switch (node.type) {
      case "list":
        for (const item of node.items) visit(item);
        return;
      case "form": {
        const route = readRoute(node);
        if (route && !routes.has(node.submitAction)) routes.set(node.submitAction, route);
        return;
      }
      case "button": {
        const route = readRoute(node);
        if (route && !routes.has(node.action)) routes.set(node.action, route);
        return;
      }
      default:
        return;
    }
  };
  visit(view);
  return routes;
}

export function resolveNativePluginPanelInputRoute(input: {
  actionId: string;
  allowedActionIds: ReadonlySet<string>;
  routes: ReadonlyMap<string, NativePluginPanelInputRoute>;
}): NativePluginPanelInputRoute | undefined {
  // 两道门槛：本次快照授权了该动作，且视树把它声明为会话输入。
  // 任一不成立都返回 `undefined`，由调用方交回 runner 路径，不降级成另一种写入。
  if (!input.allowedActionIds.has(input.actionId)) return undefined;
  return input.routes.get(input.actionId);
}

export interface NativePluginPanelInputSubmit {
  actionId: string;
  allowedActionIds: ReadonlySet<string>;
  routes: ReadonlyMap<string, NativePluginPanelInputRoute>;
  input?: NativePluginUiFormValues;
  /** 当前句柄；已随卸载/换代关闭时为 null。 */
  instance: NativePluginPanelRunnerInstance | null;
  /** 句柄是否仍是当前视图的这一份实例。 */
  isCurrent(instanceId: string): boolean;
}

/**
 * 提交一次声明为会话输入的调用。
 *
 * 句柄失效时这一次手势不产生请求；其余情况只发起一次 `invoke`，命令 ID 由调用方为本次手势
 * 生成，Host 侧同一 `commandId` 不再写入第二条输入，因此这里不重试、也不复用 ID。
 */
export async function submitNativePluginPanelInput(
  input: NativePluginPanelInputSubmit,
): Promise<NativePluginUiInvokeResult | undefined> {
  const route = resolveNativePluginPanelInputRoute(input);
  if (!route) return undefined;
  const instance = input.instance;
  if (!instance) {
    return {
      code: NATIVE_PLUGIN_PANEL_INPUT_CODES.detached,
      retryable: false,
      status: "rejected",
    };
  }
  return invokeNativePluginPanelRunner({
    actionId: input.actionId,
    instance,
    isCurrent: input.isCurrent,
    ...(input.input === undefined ? {} : { input: input.input }),
  });
}
