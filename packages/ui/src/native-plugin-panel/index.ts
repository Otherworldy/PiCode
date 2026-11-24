/**
 * 原生插件会话面板：会话级入口 + 侧栏面板挂载。
 * 只经公开服务读取已授权快照，开合状态由本客户端侧栏持有；
 * 声明 `runner` 的面板由宿主签发实例句柄，客户端只转发真实手势的一次调用。
 *
 * 会话状态胶囊（`session.capsule.entry` / `session.capsule.body`）复用同一份快照生命周期
 * 与原生渲染器，入口与正文分别挂在状态胶囊的收起态与展开态。
 *
 * 会话页头与输入工具栏（`session.header` / `session.composer.toolbar`）只挂入口组：
 * 点击才打开一次浮层快照，开合属于本客户端。
 *
 * 会话消息操作栏（`session.message.actions`）挂在真实消息操作行里，打开时另外冻结手势那一刻的
 * `messageId`；Host 每次都重新证明这条消息属于同一会话，插件侧没有该身份的入口。
 */
export { NativePluginPanelProvider } from "./adapters/NativePluginPanelProvider.js";
export { NativePluginCapsuleBody } from "./components/NativePluginCapsuleBody.js";
export { NativePluginCapsuleEntryItems } from "./components/NativePluginCapsuleEntryItems.js";
export {
  NativePluginMessageActionsProvider,
  useNativePluginMessageActionEntries,
} from "./components/NativePluginMessageActionsProvider.js";
export { NativePluginMessageActionItems } from "./components/NativePluginMessageActionItems.js";
export { NativePluginPanelLauncherItems } from "./components/NativePluginPanelLauncherItems.js";
export { NativePluginPanelPane } from "./components/NativePluginPanelPane.js";
export {
  NativePluginComposerToolbarItems,
  NativePluginSessionHeaderItems,
} from "./components/NativePluginSessionSlotItems.js";
export { NativePluginSessionPanelDialog } from "./components/NativePluginSessionPanelDialog.js";
export {
  NativePluginSessionPanelMenuItem,
  TID_NATIVE_PLUGIN_SESSION_PANEL_MENU_ITEM,
} from "./components/NativePluginSessionPanelMenuItem.js";
export {
  buildNativePluginCapsuleEntryId,
  resolveNativePluginCapsuleBodyRef,
} from "./domain/capsule.js";
export { buildNativePluginSessionMountEntryId } from "./domain/sessionSlot.js";
export { openNativePluginPanelSidePane } from "./sidePane/nativePluginPanelSidePaneTab.js";
