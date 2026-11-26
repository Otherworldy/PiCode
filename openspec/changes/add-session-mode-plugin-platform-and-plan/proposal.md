# Proposal: 通用会话模式插件平台与 `picode-plan` 计划模式插件（任务 1 / M1）

## Why

PiCode 当前的会话模式（Plan、UI 设计、Goal）全部硬编码在宿主协议、Pi Host、Bootstrap 与 Composer UI 中，且现行 Plan 模式虽已半外部化到 `@plannotator/pi-extension`，却在主仓堆积了大量脆弱特判（命令字符串匹配、英文通知文案正则、进度挂件硬编码过滤、桌面内置浏览器关闭脚本注入等），并且配对手机 Web 端无法直接审阅和批准计划。

随着统一原生插件 GUI 平台（`unify-native-plugin-gui-platform`）已经落地，我们应当把会话模式抽象为开放的通用插件平台能力，按三个独立任务依次将 Plan、UI 设计、Goal 迁出为 `PiCode_Plugins` 下的标准原生插件。本变更作为 **任务 1（M1）**，聚焦建立通用模式宿主原语、以 `picode-plan` 完成端到端验收，并清除主仓内置 Plan 模式硬编码。

## What Changes

1. **通用「会话模式插件平台」（PiCode 主仓 4 项最小宿主原语）**：
   - **宿主裁决的声明式 `mode` 贡献（`kind: "mode"`）**：支持多语言标题/描述、图标、互斥组（`exclusiveGroup`）、可选斜杠触发词；由宿主维护每会话唯一的 `activePluginMode: { pluginId, modeId } | null`，新增 V4 命令 `setPluginSessionMode` 与 `createSession.config.activePluginMode`（支持新任务草稿态预选与首发原子带入），并在 `nativePlugin/gui` `listContributions` 响应中投影当前可用 `modes[]`。
   - **按模式动态生效的声明式 `toolPolicy`（`whenMode` / `readOnly`）+ 子代理防逃逸**：升级 `NativePluginCapabilityHost` 支持绑定到插件 `modeId` 动态启停；新增只读工具策略语义；将 `picode_subagent` / `subagent` 纳入 `NESTED_TOOL_ENTRIES` 并将活跃模式策略下传子会话权限闸，消除嵌套工具与子代理绕过风险。
   - **宿主 → 同包 Pi Extension 模式同步通道**：在 `PluginGuiSessionHandle`（`pi.gui`）新增 `getActiveMode()`、`onModeChange()`、`requestModeChange()`，让宿主在串行命令边界内统一切换模式并通知插件与双端（桌面 `desktop-continuous` + 配对手机 `web-remote-replayable`）。
   - **通用非阻塞审查挂起原语**：在 `PluginGuiSessionHandle` 新增 `beginReviewHold()` / `settleReviewHold()`，在 `ConversationProjector` 用通用 hold 表替代硬编码的 `openPlanReviewTurnId` / `plannotator_submit_plan` 工具名检测。
   - **Composer 通用插件模式区**：`V4ComposerModeControls` 动态渲染已启用插件的 `mode` 贡献项与激活态收口标签；无启用模式插件时不渲染多余分组；与 M2/M3 暂留的内置 UI 设计 / Goal 模式保持严格互斥。

2. **首个标准模式原生插件 `picode-plan`（独立插件仓库 `D:\Study\Code\Github\PiCode_Plugins\picode-plan`）**：
   - 声明 `mode: "plan"`、`toolPolicy`（`whenMode: "plan"`, `readOnly: true`, `denyShell: true`）、同包 `piExtensions`（`extensions/plan.ts`）、中英文 `displayNameI18n`/`descriptionI18n`/`toolLabels`/`titleI18n`。
   - 注册 `plan_submit` 与 `plan_progress` 工具，持久化计划与步骤到 Pi JSONL `appendEntry`，通过 `gui.beginReviewHold` + `gui.openSurface("plan-review")` 打开审查页。
   - `plan-review` 页面（`workspace.sidePane.tab`, `renderer: "page"`）复用 Apache-2.0 `@plannotator/ui` 的 Markdown `Viewer` + `AnnotationToolstrip`（关闭 `showHelpLink` 与 `/api/doc/exists` 联网校验）并配自建双语 Approve / Request Changes / Dismiss 操作栏，严守 `native-plugin-page` CSP；桌面端与配对手机 Web 端同构可用。
   - `plan-progress`（`session.capsule.section`）与 `plan-review-trigger`（`session.composer.toolbar`）零数据时静默。

3. **主仓 Plan 模式硬编码清理**：
   - 移除主仓内置 Plan 模式开关与 `/plannotator-plan-mode` 命令特判、`ExtensionChrome.tsx` 与 `conversationStatusPanelModel.ts` 中的 `plannotator` / `plannotator-progress` 过滤、`projector.ts` 中的 `plannotator_submit_plan` 工具名特判、`plan-review-signal.ts` 中的 Plan 决定匹配、`PlanDetailSidePane.tsx`，以及相关硬编码引用。
   - **暂留边界**：`ui-design-mode.ts` 及其短期依赖的 Plannotator 审查重定向/工具启用辅助代码留待任务 2（M2）一并清理，确保任务 1 交付态中现有 UI 设计模式与 Goal 模式零回归；旧会话中残留的 `ExitPlanMode` / `EnterPlanMode` / `planEnabled` 数据保证只读无崩溃打开。

## Capabilities

### New Capabilities
- `session-mode-platform`: 声明式插件会话模式目录、宿主唯一裁决状态、草稿预选与首发原子带入、互斥仲裁、Composer 动态渲染与双端投影。
- `dynamic-mode-tool-policy`: 绑定 `modeId` 动态启停的宿主声明式 `toolPolicy`（含 `readOnly` 策略与子代理/嵌套工具防逃逸）。
- `plugin-mode-review-hold`: 同包 Pi Extension 模式同步 API（`getActiveMode`/`onModeChange`/`requestModeChange`）与通用非阻塞审查挂起原语（`beginReviewHold`/`settleReviewHold`）。
- `picode-plan-plugin`: `PiCode_Plugins/picode-plan` 标准模式插件（`@plannotator/ui` Markdown 批注页 + 只读门禁 + 双端审批与进度投影）及主仓 Plan 特判清理。

### Modified Capabilities
- `plugin-gui-bridge`: `nativePlugin/gui` `listContributions` 返回可选 `modes[]` 元数据列表，供客户端 Composer 与目录 store 消费。

## Impact

- **SDK 与共享协议**：`apps/picode-cli/packages/plugin-sdk`、`apps/picode-cli/packages/contracts`、`packages/shared/src/picode-protocol/native-plugin-gui.ts`、`packages/shared/src/picode-protocol-v4/{session-config,command,snapshot,delta}.ts`
- **Host 与 Bootstrap**：`apps/picode-cli/packages/pi-host/src/{native-plugin-capabilities,plugin-gui-handles,plugin-gui-hub,projector,session-factory,session-registry,command-bridge,host-capabilities,types}.ts`、`apps/picode-cli/packages/bootstrap/src/{picode-protocol/native-plugin-gui,picode-protocol-v4/commands/handlers/model-config}.ts`
- **UI**：`packages/ui/src/native-plugin-gui/**`、`packages/ui/src/v4/{SessionPane,ConversationComposer,ConversationStatusPanel,ExtensionChrome,slashCommands,conversationStatusPanelModel}.tsx`、`packages/ui/src/v4/composer/{V4ComposerModeControls,V4ComposerToolbar,composerDraftStore,useDraftConfigControl,newTaskDraft}.ts(x)`、移除 `packages/ui/src/app-shell/PlanDetailSidePane.tsx`
- **外部插件仓库**：新建 `D:\Study\Code\Github\PiCode_Plugins\picode-plan`
