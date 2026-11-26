# Tasks

## 1. 统一契约、SDK 与移除旧碎片协议

- [x] 1.1 在 `@picode/plugin-sdk` 与 `@picode/contracts` 中定义 22 个标准挂载点目录、容器类型约束（面板/区块允许 `native` 与 `page`，触发项/徽章/`@` 源仅允许 `native`）、动态状态绑定表达式、同包 `piExtensions` 清单字段及 `definePluginGui` 辅助 API；移除 `backgroundProcessSnapshot`、`local-ipc-v1`、`process.stop`、`process.output`，运行包单测验证合法清单通过、越界或非法渲染器组合报错。
- [x] 1.2 在 `@picode/shared` 中新增严格校验的 `nativePlugin/gui` 协议 schema（`listContributions`、`subscribeSurface`、`call`、`openSurface`、`resolveInteraction` 及手势 `frozenContext`），移除旧 `nativePlugin/panel`、分散 `Sections` 与独立 `nativePlugin/sessionMenu` 帧定义，运行 `@picode/shared` 单测与 `pnpm typecheck` 验证协议边界与保留字段拒绝逻辑。
- [x] 1.3 更新 `docs/picode-native-plugin-capabilities.md` 与契约规范文档，删除已废弃进程私有管道说明并记录统一清单、22 个挂载点与 `definePluginGui` 用法，检查文档链接与示例清单均能通过 SDK 校验器。

## 2. 同包 Pi Extension 装配与双端 GUI Bridge 运行时

- [x] 2.1 在 `apps/picode-cli/packages/adapters` 与 `pi-host` 中接入 `.picode-plugin` 包内 `piExtensions` 的不可变安装视图校验、工作区启用态过滤与会话重载生命周期，并向扩展注入绑定当前 `{ pluginId, workspaceKey, sessionId }` 的 `PluginGuiSessionHandle`；编写单测验证启用加载、越界/符号链接拒绝及禁用重载卸载。
- [x] 2.2 在 CLI `bootstrap` 与 `pi-host` 中实现 `PluginGuiHub`，统一汇聚会话内扩展句柄与工作区/应用级长驻 `NativePluginUiRunner` 的 `publishState`、`pushStream`（含环形字节上限与合并节流）、带结构化返回值的 `call` 及 `openSurface` / `resolveInteraction`，并对宿主领域读写逐次复核 `ui.epoch`；通过运行时集成测试验证自通信免额外业务权限及撤权即时阻断宿主数据读取。
- [x] 2.3 在 `packages/services`、`packages/desktop/src/host` 与配对 Web 服务层打通 `nativePlugin/gui` 的附件路由，区分桌面 `desktop-continuous` 实时推送与配对手机 `web-remote-replayable` 水位重放/断档快照回退，同时将隔离页面 `MessagePort` 接入同一 `call` / `state` 通道；编写双端传输测试验证同路径不同 `workspaceIdentity` 隔离、手势上下文冻结与断线恢复。

## 3. 四类前端通用容器与全容器 Page 承载

- [x] 3.1 在 `packages/ui/src/native-plugin-gui` 实现单一 `PluginGuiDirectoryStore`（按工作区与活跃会话批量订阅贡献清单）及数据驱动动态原生渲染器（支持绑定插件 `state` 渲染徽章、列表、表格、表单、按钮与复用终端底座的有界流式日志组件 `<PluginLogStreamView />`），全部排版遵守 `DESIGN.md` 的 `text-ui-*` 规范并通过组件单测。
- [x] 3.2 实现 `<PluginPaneHost />` 与 `<PluginSectionHost />`，在所有面板、弹窗、嵌入式区块及工具卡容器中统一支持动态 `native` 视图与隔离不透明 origin 的 `renderer: "page"` `iframe`（含活跃实例预算、滚出视口卸载与 `< 768px` 窄屏视口将右/底栏标签自动映射为全屏 Sheet 抽屉），编写桌面与窄屏视口组件测试验证渲染、高度限额与抽屉关闭释放。
- [x] 3.3 实现 `<PluginActionItems />` 与 `<PluginMentionHost />`（严格执行 `0 贡献 = 渲染 null`、真实手势冻结目标上下文、`@` 条目检索及输入框 Context Chip 结构化提交），并删除旧 `native-plugin-panel` 与 `native-plugin-sections` 分散目录，运行 `pnpm architecture:check --changed` 与 UI 单测验证无跨层违规与残留引用。

## 4. 一次性接入全界面 8 大区域 22 个挂载点并清理冗余内建 UI

- [x] 4.1 接入全局壳层、导航与多标签工作台挂载点：`app.sidebar.nav` + `app.mainView`（`WorkspaceSidebar` 一级入口与 `WorkspaceShellLayout` 主视图切换）、`app.commandPalette`（`CommandCenterDialog` `Cmd+K`）、`app.dialog`（`RootShell`）、`workspace.header.actions`（`WorkspaceHeaderActionSection`）、`workspace.sidePane.tab`（`AnimatedSidePanePanel` 标签栏、`+` 菜单与拖拽排序）及 `workspace.bottomPane.tab`（`AnimatedTerminalPanel` 与终端并列 Tab）；编写 UI 集成测试验证零贡献静默与多标签切换。
- [x] 4.2 接入左侧树菜单、内置视图与设置页挂载点：`workspace.menu`（`WorkspaceSidebarItem` 更多菜单）、`session.menu` 与 `session.row.badge`（任务列表与分组视图行/右键菜单）、`workspace.files.actions` 与 `workspace.files.menu`（`WorkspaceFileTree` 顶部与文件行右键冻结 `filePath`）、`workspace.git.actions`（`GitPane`）、`workspace.todos.actions`（`TodoListPane`）、`settings.tab` 与 `settings.section`（`SettingsPage` 与插件详情）；同步移除 `WorkspaceSidebar` 的内建「项目目录」入口（`ProjectCatalogDialog` / `ProjectCatalogMemberMenu`）及任务右键常驻的「会话插件面板」（`NativePluginSessionPanelMenuItem` / `NativePluginSessionPanelDialog`），通过测试验证未装插件时菜单零残留。
- [x] 4.3 接入会话流、工具卡、划词与输入区挂载点：`session.header`、`session.capsule.badge` 与 `session.capsule.section`（`ConversationStatusPanel`）、`session.tool.renderer` 与 `session.tool.actions`（`ToolCallBlocks/resolveRenderer`）、`session.message.actions`、`session.selection.actions`（`ConversationSelectionTooltip` 冻结 `selectedText`）、`session.inline`、`session.interaction`（`V4InteractionDialogs` 阻塞交互结算）、`session.composer.above`、`session.composer.toolbar`、`session.composer.actionMenu`、`session.composer.contextProvider` 与 `session.composer.footer`（`ConversationComposer`）；编写测试验证自定义工具卡渲染、划词上下文传递与移动端 `text-mobile-input-safe` 合规。

## 5. `pi-processes` 纯插件化迁移与双端终极验收

- [x] 5.1 在独立仓库 `D:\Study\Code\Github\PiCode_Plugins\picode-process` 中使用新统一插件包契约构建标准原生插件 `picode-process`（包含 `.picode-plugin/plugin.json`、`SPEC.md`、包内 Pi Extension 进程管理工具，挂载 `session.capsule.badge` / `session.capsule.section`、`workspace.bottomPane.tab` 流式日志面板与 `session.tool.renderer` 自定义工具卡），不依赖任何宿主专属字段或私有命名管道，通过该仓库自身的包校验、单测与 ZIP 打包脚本验证。
- [x] 5.2 删除 PiCode 主仓内的硬编码桥接 `apps/picode-cli/packages/pi-host/src/pi-process-bridge.ts` 及其在 `session-factory.ts`、`session-registry.ts`、`projector.ts` 中的 `pi-process:` 特判逻辑，更新相关单测并确认无死代码残留。
- [x] 5.3 执行全链路验证：运行 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`，并在桌面端/配对 Web 构筑与自动化端到端测试中验证本地 ZIP 导入/安装 `D:\Study\Code\Github\PiCode_Plugins\picode-process` 打包产物及含 `renderer: "page"` 的多挂载点样包，验证启动后台进程、实时日志流、单进程停止不中断当前对话、窄屏抽屉自适应及零插件零空入口，同步更新 `docs/specs` 验收记录。（注：以上全部由自动化集成与生产打包验证通过；交互式 Electron 窗口与配对手机真机点按可在 `pnpm dev:desktop` 下随时复验。）

## Workflow follow-up

- 在全部任务与双端实机验收完成后，审阅并归档本次变更，同时清理已被本变更完整取代的未归档 `add-native-plugin-platform` 旧草案。
