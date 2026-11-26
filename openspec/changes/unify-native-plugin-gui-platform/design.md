# Design

## Context

动机见 `proposal.md - Why`。当前代码库的真实物理约束如下：

1. **双进程架构**：Electron 窗口级 Local Host（`packages/desktop/src/host` + `packages/services`）持有客户端附件（`desktop-continuous` 与配对手机 `web-remote-replayable`）、`TaskService`、`ProjectCatalog` 与 `SettingService`；CLI `app-server`（`apps/picode-cli`）通过 stdio 连接窗口 Host，持有插件库存锁（`withPluginStorageLock`）、不可变安装视图、能力授权代次（`ui.epoch`）、长驻子进程运行器（`NativePluginUiRunner`）以及 Pi `AgentSession`。
2. **Agent 能力唯一来源**：Pi（`ExtensionAPI`）唯一负责模型工具、生命周期钩子、子代理与代码型斜杠命令（见 `AGENTS.md` 与 `pi-host/SPEC.md`）。
3. **现存可复用资产与待清理碎片**：`native-plugin-page` 的隔离不透明 origin（桌面专用 scheme + 配对手机独立资源端口）、严格 CSP 与 `MessagePort` 通道已验证成熟；而 `nativePlugin/panel`（强制 `sessionId` 且无输出通道）、`native-plugin-sections`、独立 `session-menu` 以及 `local-ipc-v1` 进程私有管道属于互不兼容的碎片协议，外部尚无第三方插件包依赖。

## Goals / Non-Goals

**Goals:**

- 用**一套**统一协议（`nativePlugin/gui`）和 **4 个**前端通用容器承载全部 22 个前端挂载点，消除“每加一个扩展位新增一套 RPC 与 Provider”的膨胀。
- 让同一个 `.picode-plugin` 包既能向 `AgentSession` 注册标准 Pi Extension，又能让该扩展（或工作区/应用级长驻 runner）与桌面和配对手机上的动态组件及隔离 `page` 双向通信。
- 保证本地开发与市场 ZIP 分发 100% 同构，保留安装树摘要校验、`workspaceIdentity?.trim() || workspacePath` 隔离与 `ui.epoch` 即时撤权。

**Non-Goals:**

- 不在窗口 Host 或 CLI 主循环外另起第二套 Agent 工具加载器，不复刻 Cordis 跨插件 DI 容器。
- 不放开宿主同源 DOM 注入；`renderer: "page"` 继续强制运行于 `sandbox="allow-scripts"` 不透明 origin `iframe` 内。
- 不改变现有桌面本地 MCP Apps（`plugin-ui`）兼容路径与普通标准 `mcpServers` 行为。

## Decisions

### 1. 同包组合 Pi Extension，而非在窗口 Host 造 In-Process 插件内核

- **决策**：允许 `.picode-plugin/plugin.json` 声明 `piExtensions: string[]`（包内受管相对路径，经不可变安装视图校验无越界、无符号链接）。当插件在目标工作区启用时，`pi-host/src/pi-plugins.ts` 与 `session-resource-loader.ts` 将其纳入 `AgentSession` 的扩展计划，并通过受信桥接向该扩展注入绑定了 `{ pluginId, installViewId, workspaceKey, sessionId }` 的 `PluginGuiSessionHandle`（`publishState`、`pushStream`、`onCall`、`openSurface`、`requestInteraction`）。非会话级（`app` / `workspace` 作用域）逻辑继续运行于按租约保活的 `NativePluginUiRunner` 子进程，暴露完全同构的 `PluginGuiWorkspaceHandle`。
- **替代方案对比**：
  - *方案 A：在桌面窗口 Host 内 `in-process` 执行任意插件代码* — 否决。Node 单线程无法隔离同步死循环或内存泄漏，且窗口 Host 与 CLI `AgentSession` 跨进程分离，仍需 IPC 才能触达工具层，还会导致本地插件无法按市场 ZIP 模型安全撤权。
  - *方案 B：扩展旧 `ask`/`status` 子进程工具替代 Pi Extension* — 否决。违反 `AGENTS.md`“不要再给主路径加 PiCode 工具 handler”，且阉割了 Pi 完整的钩子与上下文能力。

### 2. 单一 Plugin GUI Bridge 协议与双端状态所有者

- **决策**：废弃 `nativePlugin/panel`、`nativePlugin/page` 中的分散 `Sections` 操作及 `nativePlugin/sessionMenu`，收敛为 `@picode/shared` 中严格校验的 `nativePlugin/gui` 协议族，包含五类核心操作：
  1. `listContributions({ scope, workspace?, sessionId?, slot? })`：按当前附件与安装代次返回有效贡献描述符（客户端按工作区/会话维度批量拉取后分发给 22 个挂载点，避免 22 个组件各自发列表 RPC）。
  2. `subscribeSurface` / `unsubscribeSurface`：订阅指定 `(pluginId, surfaceId, scopeTarget)` 的状态快照（`stateRevision`, `state`）与有界流缓冲（`streamId`, `chunks`, `watermark`）。
  3. `call({ pluginId, method, params, frozenContext? }) => { outcome: "ok" | "error" | "rejected", data?, code?, message? }`：带结构化返回值的双向调用。`frozenContext`（如 `filePath`、`selectedText`、`messageId`、`toolCallId`、`taskId`）由宿主 UI 在真实手势时刻捕获并由 Host 端口复核归属，插件载荷不得覆盖 `pluginId`、`workspace` 或 `sessionId`。
  4. `openSurface` / `closeSurface`：由插件后端或触发项发起客户端表面打开意图（仅作用于发起手势的附件，或广播为会话待处理 `session.interaction`）。
  5. `resolveInteraction`：结算底部 Dock 的阻塞式交互卡（唤醒挂起中的工具 Promise）。

```text
[插件后端：Pi Extension (会话内) / NativePluginUiRunner (工作区/应用级)]
   │  publishState(surfaceId, state) / pushStream(streamId, chunk)
   ▼
[CLI PluginGuiHub（权威状态与流环形缓冲所有者，持 installView + ui.epoch 复核）]
   │  stdio 私有帧（绑定 workspaceKey = workspaceIdentity?.trim() || workspacePath）
   ▼
[Desktop Window Host 附件路由器]
   ├──> desktop-continuous（Electron Renderer）：实时推送 stateRevision / stream chunk
   └──> web-remote-replayable（配对手机 Web）：按 attachment watermark 增量重放；断档/换代回退拉取完整快照

[用户手势（点击 / 右键 / 划词 / Cmd+K / Page MessagePort）]
   │  冻结目标上下文（filePath / selectedText / messageId / toolCallId）+ commandId
   ▼
[Window Host 注入已认证 attachmentId + workspaceRef] ──stdio──> [CLI PluginGuiHub]
   │  校验启用态 + 安装摘要；若调本插件 onCall 直接派发；若调宿主能力则逐次核验 capability grant & ui.epoch
   ▼
[返回结构化 JSON 结果 { outcome, data } 至发起附件]
```

### 3. 四类通用前端容器 × 22 个挂载点映射（全容器支持 `page`）

- **决策**：前端删除按扩展点硬写组件的模式，统一由 `packages/ui/src/native-plugin-gui/` 提供 4 个容器原语：
  1. **`<PluginPaneHost />`**（完整面板容器）：承载 `app.mainView`、`workspace.sidePane.tab`、`workspace.bottomPane.tab`、`app.dialog`、`settings.tab`。支持动态 `native` 视图（含复用终端渲染底座的有界 `<PluginLogStreamView />`）与隔离 origin `page` `iframe`。在 `< 768px` 窄屏视口下，`workspace.sidePane.tab` 与 `workspace.bottomPane.tab` 自动由该容器切换为全屏 Sheet 抽屉承载。
  2. **`<PluginSectionHost />`**（嵌入式区块与卡片容器）：承载 `session.capsule.section`、`session.header`、`session.tool.renderer`、`session.inline`、`session.interaction`、`session.composer.above`、`workspace.git.actions`、`workspace.todos.actions`、`workspace.files.actions`、`settings.section`。同样同时支持动态 `native` 视图与受高度预算约束的隔离 `page` `iframe`（通过既有 `resize` 消息自适应高度并加上限）。
  3. **`<PluginActionItems />`**（轻量触发与徽章原语，仅限 `native` 元数据描述，禁止 `iframe`）：承载 `app.sidebar.nav`、`app.commandPalette`、`workspace.header.actions`、`workspace.menu`、`session.menu`、`session.row.badge`、`workspace.files.menu`、`session.capsule.badge`、`session.tool.actions`、`session.message.actions`、`session.selection.actions`、`session.composer.toolbar`、`session.composer.actionMenu`、`session.composer.footer`。点击动作可配置直接 `call` 后端方法，或声明式打开指定 `Pane` / `Popover`。
  4. **`<PluginMentionHost />`**（输入上下文源，仅限 `native` 条目查询）：接入 `MentionPlugin.tsx` 与 `ConversationComposer` 顶部 Context Chip，承载 `session.composer.contextProvider`，选中时调插件 `resolveContext` 并在发送消息时作为结构化附件/上下文块提交。

- **动态原生视图数据绑定**：在 `@picode/plugin-sdk` 中提供轻量声明式绑定表达式（如从插件发布的 `state` 读取列表数组、`badgeText`、按钮禁用态与日志流 `streamId`）及 TypeScript 构建辅助函数 `definePluginGui()`，告别纯手工拼接静态 JSON。

### 4. 移除冗余内建入口与 `pi-processes` 纯插件化路径

- **清理内建入口**：
  - 从 `WorkspaceSidebar.tsx` 移除「项目目录」菜单项及 `ProjectCatalogDialog.tsx`、`ProjectCatalogMemberMenu.tsx`（保留 `packages/services/src/project-catalog` 领域服务与受控读写能力供插件调用）。
  - 从 `TaskActionMenuContent.tsx`、`workspace-grouped-tasks` 与 `Root.tsx` 移除无条件常驻的 `NativePluginSessionPanelMenuItem` 与 `NativePluginSessionPanelDialog`；冷/热会话的插件操作统一由动态 `session.menu` 按需呈现（零贡献时完全不渲染）。
- **`pi-processes` 终极验收架构（`picode-process` 独立工程）**：
  - 在外部独立仓库 `D:\Study\Code\Github\PiCode_Plugins\picode-process` 构建标准 `.picode-plugin` 包（对齐同级 `picode-ask-me` 的 `.picode-plugin/plugin.json`、`SPEC.md`、`src/`、`tests/` 结构）：包内 `extensions/processes.ts` 注册后台进程管理工具并管理子进程生命周期，通过注入的 `gui` 句柄向 `session.capsule.badge` / `session.capsule.section` 与 `workspace.bottomPane.tab` 实时发布进程列表及输出流，处理前端 `kill` 与 `logs` 调用；同时为进程启动工具声明 `session.tool.renderer` 展示实时状态卡。
  - 通过本地安装 / ZIP 导入接入 PiCode 完成双端验收后，直接删除主仓 `apps/picode-cli/packages/pi-host/src/pi-process-bridge.ts` 及其在 `session-factory.ts`、`session-registry.ts`、`projector.ts` 中的全部 `pi-process:` 前缀硬编码。

## Risks / Trade-offs

- **[同一屏幕挂载多个 `renderer: "page"` 导致内存与实例膨胀]** → 设置每窗口活跃隔离 `iframe` 软硬预算（例如可见区按需挂载、虚拟列表滚出视口即卸载 `iframe` 仅保留 `state` 快照、后台隐藏 Tab 支持 LRU 挂起），并严禁菜单项与高频行徽章使用 `page` 渲染器。
- **[22 个挂载点在打开会话时引发请求风暴]** → 客户端在工作区与活跃会话级通过单一 `PluginGuiDirectoryStore` 订阅一次贡献目录清单，22 个挂载组件纯内存选择器过滤，零贡献挂载点零额外 IPC。
- **[插件高频日志流阻塞对话主链路]** → `PluginGuiHub` 对 `pushStream` 实施每流环形字节上限（例如 64 KiB 驻留窗口）与 50ms 合并节流，慢消费配对手机端丢弃中间帧并按水位拉取最新窗口，与对话 V4 主投影队列隔离。
- **[同包 Pi Extension 崩溃影响当前会话]** → 与现有用户安装的 `~/.pi/agent/extensions` 风险等级完全一致，在安装审查页明确提示“包含 Agent 扩展（在会话进程内运行）”，而纯 GUI 插件仍运行在独立可 `SIGKILL` 的 `NativePluginUiRunner` 与隔离 `iframe` 中。

## Migration Plan

1. 在 `@picode/plugin-sdk`、`@picode/contracts` 与 `@picode/shared` 建立统一 `nativePlugin/gui` 契约与清单 schema，标记移除旧 `panel` / `sections` / `local-ipc-v1` / `process.*` 字段。
2. 在 CLI（`adapters`、`bootstrap`、`pi-host`）实现 `.picode-plugin` 包内 `piExtensions` 加载与 `PluginGuiHub`，接通桌面与配对手机附件传输及隔离页面 `MessagePort` 桥接。
3. 在 `packages/ui` 实现 4 个通用容器组件（遵守 `DESIGN.md` 的 `text-ui-*` 与 `text-mobile-input-safe` 规范），一次性接入全部 22 个挂载点并移除旧 `native-plugin-panel` / `native-plugin-sections`、`ProjectCatalogDialog` 与 `NativePluginSessionPanelDialog`。
4. 在 `D:\Study\Code\Github\PiCode_Plugins\picode-process` 实现并打包标准原生插件版 `picode-process`，经本地安装完成 Electron 与配对手机 Web 双端实机验证后，删除主仓 `pi-process-bridge.ts` 并同步更新 `docs/specs` 与开发指南。
