# native-plugin-gui 客户端模块边界

本模块实现 PiCode 统一原生插件 GUI 的单一目录订阅与四类通用容器：

会话表面的真实挂载（包括徽标和消息卡）以 Host 私有的 `observeSessionSurface` 登记和释放；不把目录、快照或恢复轮询当成挂载。窗口只报告自己的挂载，授权、共享的 runner 和历史序号仍归 CLI。旧 Host 不支持此方法时保持原有展示，不用动作试探。

1. `PluginGuiDirectoryStore`（`store/`）：按工作区与活跃会话唯一一次订阅 `nativePlugin/gui`，维护贡献目录、表面状态、有界流式缓冲区与断线水位恢复（`desktop-continuous` 实时事件 + `web-remote-replayable` 增量重放/快照回退）。
   工作区 Host 预热和界面读取共用 CLI 中的装配。客户端目录是工作区和附件服务绑定的显示副本。桌面非当前项目菜单可临时观察行自己的目录，菜单关闭即卸载。行目录不接管 Host 推送的打开表面事件，显式手势转交壳层并携带目标工作区。部分装配失败时保留已校验的贡献，同时设置目录失败状态，让现有刷新入口能够重试。
2. `<PluginPaneHost />`（`components/`）：承载 `panel` 挂载点（主视图、弹窗、左右底栏标签、设置页标签），支持 `native` 与隔离 `page`，并在 `< 768px` 窄屏将侧/底栏标签自动映射为全屏可关闭 Sheet。
3. `<PluginSectionHost />`（`components/`）：承载 `section` 挂载点（胶囊、页头、消息流内联、交互、自定义工具卡、输入区上下栏、Git/设置区块），支持 `native` 与隔离 `page`，零贡献时返回 `null`。
4. `<PluginActionItems />` 与 `<PluginMentionHost />`（`components/`）：承载 `action` 与 `mention` 挂载点，仅接受 `native` 元数据，在真实手势时刻冻结上下文（`frozenContext`），零贡献时返回 `null`。
   `session.composer.modelMenu`（完整菜单）与 `session.composer.modelPopup`（紧凑弹窗模型行下方）分别展示工作区级和会话级动作，使用当前 Composer 的工作区身份和显式会话 ID。草稿使用显式 `null`，避免继承目录的活跃会话。弹窗按钮的选中标记由 Composer 传入，插件 GUI 只负责展示和手势派发。详见 [模型菜单挂载点](../../../../docs/specs/picode-native-plugin-composer-model-menu.md)。

目录读取通过 `includeModelPopup: true` 表明支持新槽位。旧版本兼容仅限只读目录协商，不重放动作。
