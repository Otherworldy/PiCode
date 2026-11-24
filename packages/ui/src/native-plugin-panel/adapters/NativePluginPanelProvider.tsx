import { createContext, useContext, type ReactNode } from "react";
import type { OpenNativePluginPanelSideTabRequest } from "../contract.js";

const OpenNativePluginPanelAction = createContext<
  ((request: OpenNativePluginPanelSideTabRequest) => void) | undefined
>(undefined);

/** Shell 在边界提供面板动作：中间布局组件只读上下文，不感知侧栏状态所有权。 */
export function NativePluginPanelProvider({
  onOpenSidePane,
  children,
}: {
  onOpenSidePane: (request: OpenNativePluginPanelSideTabRequest) => void;
  children: ReactNode;
}) {
  return (
    <OpenNativePluginPanelAction.Provider value={onOpenSidePane}>
      {children}
    </OpenNativePluginPanelAction.Provider>
  );
}

/** 未挂载 provider（web 无宿主能力或测试）时返回 undefined，入口不渲染。 */
export function useOpenNativePluginPanel() {
  return useContext(OpenNativePluginPanelAction);
}
