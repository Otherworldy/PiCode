## 1. SDK 与共享协议（Mode 贡献、动态 ToolPolicy、V4 会话模式与 GUI 协议）

- [x] 1.1 更新 `@picode/plugin-sdk`（`contract.ts`、`contributions/parse.ts`、`gui.ts`、`manifest.ts`、`native-ui/parse-metadata.ts`）：完善 `PluginModeContribution`（多语言、icon、exclusiveGroup、slashCommand、可选 promptSection）、将 `"mode"` 加入 `PLUGIN_CONTRIBUTION_HOST_READY`；扩展 `PluginToolPolicyContribution`（`whenMode`、`readOnly`）；扩展 `PluginGuiSessionHandle`（`getActiveMode`、`onModeChange`、`requestModeChange`、`beginReviewHold`、`settleReviewHold`）并补充单测。
- [x] 1.2 更新 `packages/shared`：在 `native-plugin-gui.ts` 新增 `ZCodeNativePluginModeDescriptor` 并扩展 `listContributions` 响应 `modes`；在 `picode-protocol-v4/{session-config,command}.ts` 新增 `activePluginMode` 投影字段、`setPluginSessionMode` CAS 命令与 `createSession.config.activePluginMode`，同步 `packages/shared/src/picode-protocol-v4/` 测试。

## 2. Pi Host 与 Bootstrap（动态 ToolPolicy、模式仲裁、ReviewHold 与协议接线）

- [x] 2.1 升级 `apps/picode-cli/packages/pi-host/src/native-plugin-capabilities.ts` 与 `host-capabilities.ts`：支持 `setActiveMode()` 按 `whenMode` 动态启停策略，支持 `readOnly` 只读门禁，补齐 `picode_subagent`/`subagent` 进入 `NESTED_TOOL_ENTRIES` 并将活跃权限闸下传子代理；补充单元与集成测试。
- [x] 2.2 升级 `PluginGuiHub` / `plugin-gui-handles.ts`、`ConversationProjector`（通用 `activeReviewHolds` 替代 `plannotator_submit_plan` 工具名硬编码）、`session-factory.ts`、`session-registry.ts` 与 `command-bridge.ts`：落地 `setPluginSessionMode`、`getPluginSessionMode`、与暂留内置 `ui-design`/Goal 的互斥仲裁、同包 `piExtensions` 模式同步与通用 `reviewHold` 自动结算；补充 `pi-host` 测试。
- [x] 2.3 更新 `bootstrap`（`native-plugin-gui.ts`、`native-plugin-runtime-generations.ts`、`v4/commands/handlers/model-config.ts`）：在 `listContributions` 返回 `modes[]`；处理 V4 `setPluginSessionMode` 与 `createSession.config.activePluginMode`；补充协议与命令测试。

## 3. UI 容器、Composer 动态模式菜单与主仓 Plan 硬编码清理

- [x] 3.1 更新 `packages/ui/src/native-plugin-gui/`（`contract.ts`、`directoryState.ts`、`localizeContribution.ts`、`PluginGuiDirectoryStore.tsx`、`pluginGuiDirectoryContext.ts`）：接入并暴露多语言本地化后的 `modes[]`；确保 `openSurface` 可稳定在桌面侧栏 Tab 与手机全屏 Sheet 中打开面板。
- [x] 3.2 重构 `V4ComposerModeControls.tsx`、`ConversationComposer.tsx`、`SessionPane.tsx`、`composerDraftStore.ts`、`useDraftConfigControl.ts`、`newTaskDraft.ts`、`slashCommands.ts`：动态渲染插件模式勾选与激活收口标签（零模式插件时无占位）、接入 `setPluginSessionMode` 与草稿 `activePluginMode`、支持插件 `slashCommand` 快捷解析，移除主仓硬编码 Plan 模式开关与 `/plannotator-plan-mode` 字符串转换。
- [x] 3.3 清除主仓 Plan 特判：`ExtensionChrome.tsx`、`conversationStatusPanelModel.ts`、`PlanDetailSidePane.tsx` 及引用、`pi-plugins.ts`（`isPlannotatorPiExtension`）、`plan-review-signal.ts` 中的 Plan 决定匹配；确保旧会话（含历史 `planEnabled`/`ExitPlanMode`）打开不崩溃，且暂留的内置 UI 设计与 Goal 模式回归正常；补充 UI 测试。

## 4. `picode-plan` 独立原生插件工程（含 `@plannotator/ui` CSP 实测）

- [x] 4.1 在 `D:\Study\Code\Github\PiCode_Plugins\picode-plan` 建立标准插件工程（对齐 `picode-process`），先做 `@plannotator/ui`（`Viewer` + `AnnotationToolstrip`，`showHelpLink={false}`）静态打包与严格 `native-plugin-page` CSP（`assertNativePluginPageCsp` + 浏览器检查）实测验证。
- [x] 4.2 实现 `picode-plan` 的 `.picode-plugin/plugin.json`（全量中英双语）、`extensions/plan.ts`（模式提示词、`plan_submit`/`plan_progress` 工具、`appendEntry` 持久化、`beginReviewHold`/`settleReviewHold`、`approve`/`requestChanges`/`dismiss` 回调）、`ui/` 审阅应用（对接 `guiBridge` `MessagePort`、划词/块级批注导出、双语操作栏）与 `scripts/pack.py`。
- [x] 4.3 编写 `picode-plan` 自动化测试（manifest 校验、extension 模式切换/审批/修订/关闭闭环、打包测试）并产出 `dist/picode-plan-0.1.0.zip`。

## 5. 全链路验证、架构复核与文档同步

- [x] 5.1 重建 CLI 打包产物 `zcode.cjs` 并运行真实打包态冒烟（安装启用 `picode-plan` → 校验 `modes[]` 投影 → `createSession` 原子激活 Plan 模式 → 验证只读 `toolPolicy` 拦截写工具与子代理 → `plan_submit` 触发 `reviewHold` 与 `openSurface` → `approve` 退出模式并恢复写权限）。
- [x] 5.2 运行 `pnpm typecheck`、`pnpm architecture:check`、`pnpm lint`、定向 Vitest / `node:test`、Web & Desktop 构建校验；更新相关开发文档与 spec，安排独立 `reviewer` 复核后原子提交两仓。
