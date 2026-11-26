# native-plugin-gui 客户端模块边界

本模块实现 PiCode 统一原生插件 GUI 的单一目录订阅与四类通用容器：

1. `PluginGuiDirectoryStore`（`store/`）：按工作区与活跃会话唯一一次订阅 `nativePlugin/gui`，维护贡献目录、表面状态、有界流式缓冲区与断线水位恢复（`desktop-continuous` 实时事件 + `web-remote-replayable` 增量重放/快照回退）。
2. `<PluginPaneHost />`（`components/`）：承载 `panel` 挂载点（主视图、弹窗、左右底栏标签、设置页标签），支持 `native` 与隔离 `page`，并在 `< 768px` 窄屏将侧/底栏标签自动映射为全屏可关闭 Sheet。
3. `<PluginSectionHost />`（`components/`）：承载 `section` 挂载点（胶囊、页头、消息流内联、交互、自定义工具卡、输入区上下栏、Git/Todo/设置区块），支持 `native` 与隔离 `page`，零贡献时返回 `null`。
4. `<PluginActionItems />` 与 `<PluginMentionHost />`（`components/`）：承载 `action` 与 `mention` 挂载点，仅接受 `native` 元数据，在真实手势时刻冻结上下文（`frozenContext`），零贡献时返回 `null`。
