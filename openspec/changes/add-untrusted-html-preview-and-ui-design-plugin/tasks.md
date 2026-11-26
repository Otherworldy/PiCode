## 1. SDK、协议与平台接口（受控不可信 HTML 预览能力）

- [x] 1.1 更新 `@picode/plugin-sdk` 与 `@picode/contracts`（`native-ui/catalog.ts`、`native-ui/wire.ts`、`native-ui/parse.ts`、`native-ui/parse-metadata.ts`、`index.ts`）：新增 `PLUGIN_UI_PLATFORM_UNTRUSTED_HTML_PREVIEW_CAPABILITY`（`"platform.untrusted-html-preview"`）、在 `page` 声明支持可选 `previewBridge` 相对 `.js` 路径校验，补充单测。
- [x] 1.2 更新 `packages/shared`（`picode-protocol/native-plugin-page.ts`、`validation.ts`、`platform.ts`）：扩展 `scopedPlatformIntents` 支持 `"untrusted-html-preview"`、`opened.instance.previewBridgeToken`、控制操作 `registerUntrustedHtmlPreview`、私有读操作 `readPreview`、`previewGone` 结果与 `resource.allowUntrustedHtmlPreview`，在 `IPlatformService` 新增 `resolveNativePluginPreviewOrigin`，同步测试。

## 2. CLI Host、Desktop Main / Host 与 UI 预览通道（5 处 CSP 协同）

- [x] 2.1 更新 `apps/picode-cli/packages/bootstrap`（`native-plugin-page-intents.ts`、`native-plugin-page-types.ts`、`native-plugin-page-helpers.ts`、`native-plugin-page-instances.ts`、`native-plugin-page.ts`）：实现 `untrusted-html-preview` 授权复核、每实例有界内存预览表（≤4 份 LRU / ≤2 MiB）、独立 `previewBridgeToken` / `previewToken` 签发、`registerUntrustedHtmlPreview`、`readPreview`（doc 失效返回 `previewGone`、bridge 严格按 `page.previewBridge` 白名单读取）、`read` 返回 `allowUntrustedHtmlPreview` 标记及单测。
- [x] 2.2 新增 `packages/desktop/src/main/nativePluginPreviewServer.ts`（桌面 `127.0.0.1:0` 与手机 LAN 共用，严格离线自包含预览 CSP、`/preview/gone.js` 零内联脚本自愈、`bridge.js` CORP 放行），接线 `nativePluginPageProtocol.ts`、`mobileRemoteNativePluginPages.ts`、`mobileRemotePairing.ts`、`mobileRemoteDesktop.ts`、`desktopHostProcess.ts`、`packages/desktop/src/main/index.ts`、`packages/desktop/src/host/{index,nativePluginPageRoutes}.ts`、`packages/services/src/picode-agent/nativePluginAttachment.ts`、`packages/desktop/src/renderer/src/{main,desktopPlatform}.ts`、`packages/web/src/main.tsx` 及测试。
- [x] 2.3 更新 `packages/ui/src/native-plugin-page/`（`domain/{csp,pageUrl,frameSource,channel}.ts`、`contract.page.ts`、`components/{NativePluginPageFrame,NativePluginEmbeddedPage,openNativePluginPageInstance,useNativePluginPageBridges}.tsx`）与设置页能力本地化文案：仅授权实例收窄 `frame-src`/`child-src` 至 `<previewOrigin>`，打通 `untrustedHtmlPreviewConfig` 与 `createUntrustedHtmlPreviewRequest/Result` 帧协议，补充单测。

## 3. 清除 PiCode 主仓内置 UI 设计与全部 Plannotator 桥接

- [x] 3.1 清理 `apps/picode-cli/packages/pi-host` 与 `bootstrap`：删除 `ui-design-mode.ts`、`plannotator-agent-tool.ts`、`plannotator-browser-redirect.ts`、`plan-review-signal.ts`、`tool-loadout.ts` 及对应测试；清理 `projector.ts`（`openReviewKind`/`holdDesignReview`/`finishOpenPlanReview`）、`session-factory.ts`、`session-registry.ts`、`command-bridge.ts`、`fake-session.ts`、`types.ts`、`server.ts`、`model-config.ts`、`goal-compact.ts`、`session-flow.ts`；将 Goal 互斥集成测试迁移至通用插件模式；更新 `pi-host/SPEC.md`。
- [x] 3.2 清理 `packages/shared`、`packages/desktop` 与 `packages/ui`：移除 `setUiDesignMode` V4 命令、`PlannotatorGlimpseClose` IPC 通道、`plannotatorGlimpseClose.ts`、`usePlannotatorGlimpseClose.ts`、`UnifiedBrowserView.tsx` 挂钩、Composer 内置 UI 设计控件与 `ExtensionChrome.tsx` `ui-design` 残留；修复 `recommended-pi-plugins.ts` 移除 `@plannotator/pi-extension` 并改 `.map(...)` 推导类型，清理市场卡片与 i18n；`composerDraftStore.ts` 兼容剥离旧 `uiDesignEnabled`；保留 `embeddedBrowser.open` 并更新过时注释与测试。

## 4. `picode-ui-design` 独立原生插件工程（含无头 Chrome 严格 CSP 实测）

- [x] 4.1 在 `D:\Study\Code\Github\PiCode_Plugins\picode-ui-design` 搭建标准插件工程（`.picode-plugin/plugin.json` 全量双语、`SPEC.md`、`README.md`、`src/ui-design-state.mjs`、`extensions/ui-design.ts`、`scripts/pack.py`），落地动态 `designs/` HTML 白名单 `toolPolicy`、`before_agent_start`/`turn_end`（`NUDGE_LIMIT = 1`）、`ui_design_submit`、`pi.appendEntry` 与并发幂等 `approve`/`requestChanges`/`dismiss`。
- [x] 4.2 实现基于 `@plannotator/ui` `HtmlViewer`（`frameUrl` + `bridgeScriptUrl`）与 `AnnotationToolstrip` / `exportAnnotations` 的静态审阅页 `ui-src/` → `ui/`（输出静态 `bridge-script.asset.js`，零内联样式/脚本），编写 `manifest` / `extension` / 无头 Chrome 严格 CSP 双层 iframe 实测（含预览渲染、元素批注、反馈导出、离线屏蔽、`plannotator-frame-gone` 恢复）与打包测试，产出 `dist/picode-ui-design-0.1.0.zip`。

## 5. 全链路验证、独立复核、文档同步与原子提交

- [x] 5.1 重建 CLI 打包产物 `zcode.cjs` 并运行真实打包态冒烟（安装授权 `picode-ui-design` → 激活 `ui-design` 模式 → 验证 `designs/*.html` 白名单与写源码/Shell/`picode_subagent` 拦截 → 校验 `open` 下发 `untrusted-html-preview` intent 与 `previewBridgeToken` → 注册预览并读取 `doc`/`bridge.js` 与过期 `previewGone` → 审批退出恢复写权限 → 双端快照一致）。
- [x] 5.2 同步中英文开发文档与 `plugin-sdk/README.md`；运行 `pnpm typecheck`、`pnpm architecture:check`、`pnpm verify:pre-push`、Web/Desktop/CLI 构建与定向测试；安排独立 `reviewer` 复核并修复所有发现后原子提交两仓。
