# 任务行的会话插件面板入口

> **已替代（历史切片记录）**：无条件「会话插件面板」入口与 `nativePlugin/panel` 已在 OpenSpec `unify-native-plugin-gui-platform` 中移除，改由 `session.menu` 等按需挂载点与统一 `nativePlugin/gui` 承载。最新开发指南见 [PiCode 原生插件开发指南](../picode-native-plugin-capabilities.md)。

本规范覆盖 OpenSpec `add-native-plugin-platform` 3.3 的产品入口切片：任务行菜单里的「会话插件面板」。它让已存（冷）会话不必先被打开，就能按该行显式会话读取已授权贡献的静态面板。

## 产品边界

- 对话框先 `list`，用户点击贡献后通过 `session.panel` 端口发送 `open`，附带 `displayOnly: true`。Host 对活会话也只返回声明视图与禁用动作，因此对话框和侧栏执行实例的生命周期独立。冷会话历史仍由 `coldHistoryAvailable` 提供 `readHistory`。整个入口保持会话选中项不变，也不调用 `getTaskSnapshot`／`resumeTaskSnapshot`。
- 冷会话的静态快照由 Host 的存储会话只读作用域承担（见 [存储会话只读作用域](picode-native-plugin-stored-session-scope.md) 与 [冷会话历史直读](picode-native-plugin-cold-session-history.md)）。本层不复制该判定，也不缓存快照、授权、附件、代次或会话状态。
- 目标在菜单手势那一刻冻结：工作区路径、工作区身份、远端连接 ID、会话 ID 与展示标题。对话框不读当前选中行，也不跟随活动会话变化；之后切换选中行、刷新列表或会话被真正打开都不改目标。关闭对话框即卸载全部读取。
- 可用范围与既有面板路径一致：只在本窗口 Host 的本地作用域（无远端连接、无远端工作区身份）出现。远端行不显示该动作，因为面板端口对该作用域一律 `unsupported-scope`；判定函数由 hook 与菜单共用，避免第二套 local/remote 规则。

## 入口

- 挂载点：任务行既有的右键菜单。分组视图用 `GroupedTaskContextMenuContent`，列表视图（工作区列表、置顶区、时间线）用 `TaskListItemContextMenuContent` → `TaskActionMenuContent`。两处渲染同一个 `NativePluginSessionPanelMenuItem`，标签走同一条 i18n key。
- 桌面用右键打开菜单，触屏用 Radix 上下文菜单的 700ms 长按打开；入口不新增手势。菜单项不依赖 hover，也不改变行内 action 槽。
- 菜单项不预先发请求：列举发生在对话框挂载后，因此打开菜单不产生面板 RPC。

```text
任务行（显式工作区 + 会话）→ 右键 / 长按菜单 → 冻结目标（workspace、identity、remoteSessionId、sessionId）
  → 对话框挂载 → list(session.panel) → 选中贡献 → open(冻结目标 + 贡献) → 静态快照 / 冷读入口
  → 关闭对话框 → 卸载只读快照
```

## 对话框

- 单实例宿主挂在根节点（`RootShell`），目标由 UI store 持有；重复打开替换目标并重置选中贡献。迟到的关闭请求按 requestId 判定，不会关掉后来打开的另一个会话。
- 标题与会话说明取自冻结目标。列表按宿主回报的标题与插件 ID 呈现。加载、成功空列表与不可用各有独立状态。
- 选中贡献后挂载只读 `NativePluginPanelPane`。会话、工作区、身份、远端连接、插件与贡献均取自冻结目标。选中贡献消失时回到列表等待手势。
- 空列表、加载、成功三种状态都有稳定 `data-testid`，供桌面与手机验收取证；入口菜单项同样带稳定 `data-testid`。

## 验收

- `packages/ui/src/native-plugin-panel/domain/sessionPanelEntry.test.ts`：目标冻结（含空白身份／标题丢弃、远端身份原样保留）、跨插件同贡献 ID 的选择键、空列表与未知选择回落。
- `packages/ui/src/native-plugin-panel/app/sessionPanelDialogStore.test.ts`：打开时复制目标、重复打开替换、迟到关闭不误关、关闭清空。
- `packages/ui/src/native-plugin-panel/domain/panelRequest.test.ts`：菜单与 hook 共用的 local/remote 判定（远端连接、远端身份不可用；空白身份按本地）。
- `packages/ui/src/native-plugin-panel/components/NativePluginSessionPanelMenuItem.test.tsx`：本地行渲染一次动作并只把冻结目标交给对话框、远端目标不渲染、未调用任务服务（不触发快照／恢复）。
- `packages/ui/src/native-plugin-panel/components/NativePluginSessionPanelDialog.test.tsx`：列表读取使用冻结目标、加载／空态、多个贡献的选择键，面板只按冻结目标挂载。
- `packages/ui/src/TaskActionMenuContent.sessionPanel.test.tsx` 与 `packages/ui/src/workspace-grouped-tasks/task-context-menu-content.test.tsx`：两处行菜单都出现同一动作，远端行不出现。

Electron 与配对手机浏览器结果见 OpenSpec 的会话历史验收文档。
