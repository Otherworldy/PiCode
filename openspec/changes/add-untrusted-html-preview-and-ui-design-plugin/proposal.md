## Why

在任务 1（M1）建成通用会话模式插件平台并迁出计划模式（`picode-plan`）后，PiCode 主仓仍保留了一套内置的 UI 设计模式实现（`ui-design-mode.ts`、`setUiDesignMode`、Composer 内置 UI 设计勾选）以及一整套面向第三方 `@plannotator/pi-extension` 的桥接代码（进程内 `child_process.spawn` 拦截、`PLANNOTATOR_AGENT_TOOL` / `PLANNOTATOR_GLIMPSE` 环境变量写入、`plannotator-browser-redirect.ts`、`plan-review-signal.ts`、`tool-loadout.ts`、`window.glimpse` 关闭注入、推荐插件卡片）。这套机制不仅在主仓耦合了具体模式与第三方插件假设、使配对手机 Web 端无法进行 HTML 原型审阅，而且旧 `uiDesignToolDecision` 漏拦 `codemode`、`node_repl` 与 `picode_subagent` 等嵌套入口。

另一方面，UI 设计模式需要在桌面端与配对手机 Web 端隔离审阅 AI 生成的不可信单文件 HTML 原型并进行元素级/文本级批注。现有原生插件隔离页严格要求 `frame-src 'none'` 且禁止 `'unsafe-inline'`，无法通过 `srcdoc` 渲染带内联样式与脚本的 HTML 原型，也不应为了某个插件放宽插件页自身的 `script-src` / `style-src` / `connect-src`。

## What Changes

- **新增通用宿主能力「受控不可信 HTML 沙箱预览帧」**：
  - 在 `@picode/plugin-sdk` / `@picode/contracts` 的原生插件 UI 目录中新增受控能力 `platform.untrusted-html-preview`（支持在 `renderer: "page"` 贡献的 `page.previewBridge` 声明单路径白名单桥脚本）。
  - 在 `nativePlugin/page` 协议与 CLI Host（`NativePluginPageInstances`）中新增每实例有界内存预览注册表（`registerUntrustedHtmlPreview` / `readPreview`，单文档上限 2 MiB、每实例上限 4 份 LRU、随实例关闭/代次失效/附件切换同钟清空），使用三套彼此独立的 256-bit 能力令牌（页面资源 `token`、桥脚本 `previewBridgeToken`、单次文档 `previewToken`）。
  - 在 Desktop Main 中新增桌面与配对手机 Web 共用的受控 HTTP 预览监听器（`nativePluginPreviewServer.ts`：桌面绑定 `127.0.0.1:0`，手机绑定 LAN 随机端口），作为独立于宿主应用与插件页的**第三 Origin** 提供预览 HTML 与白名单 `bridge.js`；预览文档采用**严格离线自包含**头级 CSP（`sandbox allow-scripts allow-modals`，禁止所有外部网络资源与 `connect-src`，保证批注文本零外泄），过期文档返回无内联脚本的自愈页触发 `plannotator-frame-gone` 重建。
  - 仅当页面实例获授 `platform.untrusted-html-preview`（`scopedPlatformIntents` 包含 `"untrusted-html-preview"`）时，Main 与 UI 两侧的 CSP 生成器与断言器才将该插件页的 `frame-src` / `child-src` 精确收窄至 `<previewOrigin>`；插件页自身的 `script-src` / `style-src` / `connect-src` / `worker-src` / `object-src` 与未授权插件页的 `frame-src 'none'` 均保持零放宽。
- **新建独立原生插件工程 `picode-ui-design`**（位于 `D:\Study\Code\Github\PiCode_Plugins\picode-ui-design`）：
  - 声明标准 `kind: "mode"`（`modeId: "ui-design"`、`slashCommand: "ui-design"`、中英双语）、`kind: "toolPolicy"`（`whenMode: "ui-design"`、`readOnly: true`、`denyShell: true`、`tools: ["write", "edit", "ui_design_submit"]`、`pathPatterns` 仅放行工作区 `designs/` 下 `.html`/`.htm`），彻底封堵旧实现的 `codemode`/`node_repl`/`picode_subagent` 逃逸口。
  - 通过同包 `piExtensions`（`extensions/ui-design.ts`）完整承接原 UI 设计系统提示约束、隐藏轮次提示与至多 1 次自动续写（`NUDGE_LIMIT = 1`）、`ui_design_submit` 工具、`pi.appendEntry` 分支持久化、非阻塞 `beginReviewHold`/`settleReviewHold` 及双端并发幂等审批（`requestChanges` / `approve` 自动退出模式 / `dismiss`）。
  - 审阅页复用 Apache-2.0 `@plannotator/ui` 的 `HtmlViewer`（`frameUrl` + `bridgeScriptUrl`）与 `AnnotationToolstrip` / `exportAnnotations`，打包为严苛 CSP 本地静态资产并产出 `dist/picode-ui-design-0.1.0.zip`。
- **移除 PiCode 主仓全部内置 UI 设计与剩余 Plannotator 桥接代码**：
  - 删除 `ui-design-mode.ts`、`plannotator-agent-tool.ts`、`plannotator-browser-redirect.ts`、`plan-review-signal.ts`、`tool-loadout.ts`、`plannotatorGlimpseClose.ts`、`usePlannotatorGlimpseClose.ts`、`PlannotatorGlimpseClose` IPC 通道、`setUiDesignMode` V4 命令及 Composer 内置 UI 设计控件与 `recommended-pi-plugins.ts` 中的 `@plannotator/pi-extension` 推荐项（同步修复推荐源数组下标硬编码）。
  - **保留**通用 V4 live delta `embeddedBrowser.open` 通道，仅删除其 Plannotator 生产者与过期注释，并在规范中标注为当前无内置生产者的通用宿主能力。
  - 确保含历史 `uiDesignEnabled` 草稿、历史 `customType: "ui-design"`（`display: false`）与历史 `plannotator`/`annotate` 工具调用的旧会话均可安全打开且不崩溃。

## Capabilities

### New Capabilities
- `untrusted-html-preview-frame`: 面向已授权原生插件隔离页的通用受控不可信 HTML 沙箱预览帧端点（独立第三 HTTP Origin、严格离线自包含 CSP、白名单 `bridge.js`、CLI Host 有界内存持有与失效自愈）。
- `picode-ui-design-plugin`: 独立原生 UI 设计模式插件 `picode-ui-design`（动态 HTML 路径白名单策略、同包 Pi 扩展续写与审批闭环、双端同构 `@plannotator/ui` HtmlViewer 批注审阅页）。
- `remove-builtin-ui-design-and-plannotator`: 移除 PiCode 主仓内置 UI 设计模式与全部剩余 Plannotator 桥接代码，保留通用 `embeddedBrowser.open` 通道与旧会话/旧草稿无崩溃兼容。

### Modified Capabilities
- （无现有主规范增量，均以新能力规范交付）

## Impact

- **SDK 与共享协议**：`apps/picode-cli/packages/plugin-sdk`、`apps/picode-cli/packages/contracts`、`packages/shared/src/platform.ts`、`packages/shared/src/channels.ts`、`packages/shared/src/recommended-pi-plugins.ts`、`packages/shared/src/picode-protocol/native-plugin-page.ts`、`packages/shared/src/validation.ts`、`packages/shared/src/picode-protocol-v4/{command,delta}.ts`。
- **CLI Host 与 Bootstrap**：`apps/picode-cli/packages/pi-host`（移除内置 UI 设计与 Plannotator 模块及 `projector.ts` `openReviewKind`）、`apps/picode-cli/packages/bootstrap`（`native-plugin-page*.ts` 新增预览注册/读取与 `untrusted-html-preview` intent；`model-config.ts` / `goal-compact.ts` / `command-bridge` 等移除 `setUiDesignMode` 与 Plannotator 接线）。
- **Desktop Main / Preload / Host / Web / Client / Services**：新增 `packages/desktop/src/main/nativePluginPreviewServer.ts`，接入 `desktopHostProcess.ts`、`index.ts`、`mobileRemotePairing.ts`、`mobileRemoteDesktop.ts`、`nativePluginPageProtocol.ts`、`mobileRemoteNativePluginPages.ts`、`nativePluginPageRoutes.ts`、`nativePluginAttachment.ts`、`remoteServiceAccess.ts`、`packages/web/src/main.tsx`；移除 `plannotatorGlimpseClose.ts` 及预加载钩子。
- **UI**：`packages/ui/src/native-plugin-page/`（CSP/URL/通道/桥接支持 `untrusted-html-preview`）、`packages/ui/src/v4/`（移除内置 UI 设计控件与 `usePlannotatorGlimpseClose`，草稿反序列化兼容忽略旧 `uiDesignEnabled`）、`packages/ui/src/settings/` 与 i18n（新增 `platform.untrusted-html-preview` 文案，移除 Plannotator 推荐卡片）。
- **独立插件仓库**：新建 `D:\Study\Code\Github\PiCode_Plugins\picode-ui-design`。
- **宿主零硬编码约束**：PiCode 主仓不引入任何 `@plannotator/*` 依赖，也不硬编码引用 `picode-ui-design` 的插件 ID、模式 ID、工具名、表面 ID 或通知文案。
