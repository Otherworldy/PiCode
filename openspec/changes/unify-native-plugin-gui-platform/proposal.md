# Proposal

## Why

Pi 插件系统（`ExtensionAPI`）已能完整提供 Agent 侧的工具、钩子与斜杠命令，但缺少面向 PiCode 桌面与配对手机的通用页面 GUI 扩展能力，迫使宿主为 `pi-processes` 等插件编写硬编码桥接（`pi-process-bridge.ts`）。同时，现行未归档的原生插件实现分化为 `panel`、`sections`、`page`、`session-menu`、`local-ipc-v1` 等多套互不兼容的半成品协议，视图静态死板且无动作返回值，还引入了「项目目录」「会话插件面板」等冗余宿主内建入口，无法让第三方开发者零宿主改动地构建完整的 GUI 插件。

## What Changes

- **同包组合 Pi Extension 与 GUI 贡献**：支持在 `.picode-plugin/plugin.json` 中直接声明并挂载包内 Pi Extension（`extensions/`），使同一插件包同时具备原生 Pi Agent 能力（模型工具、生命周期钩子、斜杠命令）与跨端 GUI 表面，不再重造第二套 Agent 工具协议。
- **BREAKING — 收敛为单一通用前后端通信桥（Plugin GUI Bridge）**：废弃并移除现行互不兼容的 `nativePlugin/panel`、`native-plugin-sections`、独立 `nativePlugin/sessionMenu` 以及为单一进程插件定制的 `backgroundProcessSnapshot` / `local-ipc-v1` / `process.stop` / `process.output` 后门协议，统一为单一 Surface + GUI Bridge 协议，提供后端主动推送（`publishState`、`pushStream`）、前端带结构化返回值的调用（`call`）及主动打开表面（`openSurface`），同构覆盖桌面 `desktop-continuous` 与配对手机 `web-remote-replayable`。
- **升级动态原生视图与全容器隔离页面（`renderer: "page"`）**：将声明式 `native` 视图升级为可绑定插件动态 `state` 与流式日志/终端原语的数据驱动组件；允许隔离 origin 的 HTML/React 页面（`renderer: "page"`）挂载在所有面板、弹窗、嵌入式区块及自定义工具卡容器中（仅菜单、按钮、徽章与 `@` 引用源限制为原生轻量描述），并在移动端窄屏自动将侧栏/底栏面板映射为全屏抽屉 Sheet。
- **一次性开放全界面 8 大区域 22 个挂载点**：系统化接入全局壳层与一级导航主视图、左侧栏与文件树菜单、右侧多标签栏（`SidePane`）、底部可折叠栏（与终端并排 Tab）、会话头与状态胶囊、消息流与自定义工具卡渲染器/划词菜单/阻塞交互卡、底部输入区（含 `@` 上下文数据源）及内置面板与设置页；所有挂载点严格执行「零贡献即不渲染」。
- **BREAKING — 移除冗余宿主内建入口与硬编码桥接**：删除侧栏 `+` 号菜单中的内建「项目目录」弹窗（`ProjectCatalogDialog`）和任务行右键菜单常驻的「会话插件面板」（`NativePluginSessionPanelMenuItem`），保留底层领域服务供公开受控宿主能力使用；在 22 个挂载点就绪后，于独立插件仓库 `D:\Study\Code\Github\PiCode_Plugins\picode-process` 将 `pi-processes` 重构为零宿主特判的标准原生插件 `picode-process`，并删除宿主内的 `pi-process-bridge.ts`。

## Capabilities

### New Capabilities

- `plugin-package-pi-extension`: `.picode-plugin` 统一包清单与生命周期，支持同包携带并按工作区/会话启停挂载 Pi Extension，并向扩展注入当前插件作用域的 GUI 通信句柄。
- `plugin-gui-bridge`: 插件自有前后端双向状态同步、流式输出、带返回值 RPC 调用、表面打开意图与手势上下文冻结协议，以及跨桌面与配对手机的双端投影与授权边界。
- `plugin-gui-containers`: 4 类通用前端宿主容器（面板、区块/卡片、动作触发项、`@` 上下文源），统一承载数据绑定动态原生视图、通用流式日志面板与全容器隔离 `page` 页面，并提供窄屏自适应承载。
- `plugin-gui-mount-points`: 覆盖 PiCode 8 大界面区域的 22 个标准挂载点契约、零贡献静默规则、冗余宿主入口移除及 `pi-processes` 纯插件化迁移验收。

### Modified Capabilities

<!-- OpenSpec 当前无已归档主规范（openspec/specs 为空）；实施时同步取代未归档的 add-native-plugin-platform 重叠切片并更新 docs/specs 现行文档。 -->

## Impact

- **契约与 SDK**：`apps/picode-cli/packages/plugin-sdk`、`apps/picode-cli/packages/contracts`、`packages/shared/src/picode-protocol`（新增统一 `native-plugin-gui` 协议，移除碎片化旧帧与 `process` 专属字段，提供作者侧 TypeScript `definePluginGui` 辅助 API）。
- **CLI 与 Pi Host 运行时**：`apps/picode-cli/packages/adapters`、`apps/picode-cli/packages/bootstrap`、`apps/picode-cli/packages/pi-host`（打通 `.picode-plugin` 包内 Pi Extension 加载、会话内 `ctx.gui` 与工作区级长驻 `NativePluginUiRunner` 路由，最终移除 `pi-process-bridge.ts`）。
- **服务与双端传输**：`packages/services`、`packages/desktop/src/host`、`packages/server`（统一附件投影、水位重放与隔离页面资源交付，保留 `project-catalog` 等领域服务并清理仅供内建弹窗使用的死入口）。
- **共享 UI 与双端壳层**：`packages/ui/src`（以 4 个通用容器替换 `native-plugin-panel` / `native-plugin-sections` 分散实现，接入 22 个挂载点，删除 `ProjectCatalogDialog` 与 `NativePluginSessionPanelDialog` 常驻入口）。
- **外部独立插件工程**：`D:\Study\Code\Github\PiCode_Plugins\picode-process`（存放纯插件化迁移后的 `picode-process` 独立包源码、测试与打包脚本，不在 PiCode 主仓内堆放该插件代码）。
