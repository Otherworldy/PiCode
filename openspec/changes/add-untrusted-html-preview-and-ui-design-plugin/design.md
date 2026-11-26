## Context

M1 已落地通用会话模式插件平台（声明式 `kind: "mode"`、`whenMode` + `readOnly` 动态 `toolPolicy`、`pi.gui` 模式同步与通用 `reviewHold`），并将计划模式迁出至独立插件 `picode-plan`。M2 需要解决三类问题：

1. **隔离审阅不可信 HTML 原型**：UI 设计模式的核心交互是在桌面与手机 Web 两端实时预览 AI 编写的自包含单文件 HTML（必然包含内联 `<style>` 与内联 `<script>`）并做元素级/文本级批注。现有插件隔离页的严格 CSP（`style-src 'self' <frameOrigin>`、`frame-src 'none'`）禁止内联样式与子框架，因此 `HtmlViewer` 默认的 `srcdoc` 路径直接不可行；同时严禁放宽插件页自身的 `script-src` / `style-src` / `connect-src`。
2. **双端一致与安全防外泄**：`@plannotator/ui` 的 `HtmlViewer` 会将用户批注高亮注入预览文档，且其链接导航 `servedFrameReloadUrl` 仅接受 `http:`/`https:` URL、链接守卫会附加 `?__pnk=<32hex>` 查询参数。如果桌面用自定义 scheme，会导致桌面与手机 Web 行为分裂；如果预览 CSP 允许 `https:` 图片/字体/样式，则不可信原型脚本可通过 URL 参数外泄批注文本。
3. **彻底清理主仓遗留特判与兼容旧数据**：主仓仍有 `ui-design-mode.ts`、全部 Plannotator 桥接代码与 `setUiDesignMode` V4 命令，且历史草稿（`uiDesignEnabled`）、历史 JSONL（`customType: "ui-design", display: false`、旧 `plannotator`/`annotate` 工具调用）必须继续无崩溃加载。

## Goals / Non-Goals

**Goals:**
- 以通用平台能力 `platform.untrusted-html-preview` 提供受控不可信 HTML 沙箱预览帧，不向宿主引入任何 Plannotator 或 UI 设计专有耦合。
- 桌面端与手机 Web 端采用完全对称的独立第三 HTTP Origin 预览服务与严格离线自包含 CSP，确保批注零外泄、支持 `frameUrl` + `bridgeScriptUrl` + `plannotator-frame-gone` 失效自愈。
- CLI Host 为预览字节与生命周期的唯一所有者；Main 进程只做受控请求转发、固定安全头封装与端口监听，不保存业务状态。
- 独立交付 `D:\Study\Code\Github\PiCode_Plugins\picode-ui-design` 插件，完整承接原 UI 设计模式行为并修补旧实现的 `codemode`/`node_repl`/`picode_subagent` 逃逸缺陷。
- 彻底移除主仓内置 UI 设计模式与全部剩余 Plannotator 桥接代码，保留通用 `embeddedBrowser.open` 通道及旧会话/旧草稿无崩溃兼容。

**Non-Goals:**
- 不在 M2 迁移 Goal 模式（留作任务 3 / M3）。
- 不允许预览沙箱访问外网 CDN（如远程 Tailwind CDN、远程图片/字体）；原型须自包含。
- 不向原生插件开放 `turnSignal` / `review` 声明式扩展或修改 `toolPolicy` 路径门禁豁免语义；续写与审阅回调由插件同包 `piExtensions` 实现，提交工具必须携带白名单 HTML 路径参数。
- 不在预览响应中放宽插件包 `<frameOrigin>` 的隔离边界（插件包 Origin 不得进入预览 CSP）。

## Decisions

### 1. 授权与声明形态：沿用 `PluginUiCapability` + `scopedPlatformIntents`
- 在 `@picode/plugin-sdk` / `@picode/contracts` 的 `native-ui/catalog.ts` 新增受控能力 `PLUGIN_UI_PLATFORM_UNTRUSTED_HTML_PREVIEW_CAPABILITY = "platform.untrusted-html-preview"`（`access: "read"`, `scope: "session"`, `supported: true`，并允许所有 `panel`/`section` 的 `renderer: "page"` 贡献在任意 `app`/`workspace`/`session` 作用域下声明）。
- 在 `page` 声明对象上新增可选白名单字段 `previewBridge?: string`（插件根内相对 `.js` 路径，禁止 `..` 与符号链接越界，且仅当 `capabilities` 包含 `platform.untrusted-html-preview` 时允许声明）。
- 授权判定遵循现有 `PluginCapabilityPanel` / `PluginInstallReviewDialog` 体系：安装审查清晰展示该能力，用户可逐项授予或撤销；运行期在 `NativePluginPageInstances` 中每次 `open`、`registerUntrustedHtmlPreview`、`read`、`readPreview` 均核对当前授权与绑定代次，撤销后立即生效。

### 2. 三方独立 Origin 与双端同构 HTTP 预览服务（`nativePluginPreviewServer.ts`）
```
                     ┌──────────────────────────────────────────────────────────┐
                     │ Desktop Main / Mobile Remote                             │
                     │   nativePluginPreviewServer (独立第三 HTTP Origin)       │
                     │   - Desktop: http://127.0.0.1:<port>                     │
                     │   - Mobile : http://<lan-ip>:<port>                      │
                     └───────────────┬──────────────────────────────────────────┘
                                     │ MessageChannelMain (复用 Host 通道)
                                     ▼
                     ┌──────────────────────────────────────────────────────────┐
                     │ Desktop Host (nativePluginPageRoutes) → CLI Host         │
                     │   NativePluginPageInstances (唯一字节与生命周期所有者)    │
                     │   - instance.token              (pageOrigin 资源)        │
                     │   - instance.previewBridgeToken (previewOrigin/bridge.js)│
                     │   - instance.previews Map<token, {html}> (≤4份, ≤2MiB)  │
                     └──────────────────────────────────────────────────────────┘
```
- **为什么两端都用独立 HTTP 监听器而非 Desktop 自定义 scheme**：
  1. `@plannotator/ui` 的 `servedFrameReloadUrl` 仅接受 `http:`/`https:`，自定义 scheme 会导致桌面静默丢弃页内重载而手机正常（违反双端同构）。
  2. 绑定 `127.0.0.1:0` 不触及公网接口、不新增 App 级 `registerSchemesAsPrivileged` scheme，并与手机端 `mobileRemoteNativePluginPages` 共享同一套监听与解析代码。
  3. 真正第三 Origin，与 PiCode App Origin、插件页 `<frameOrigin>` 均严格异源。
- **URL 路由与查询串策略**：
  - Desktop 路径：`/preview/window-<webContentsId>/<generation>/<instanceId>/<token>/(doc|bridge.js)`
  - Mobile 路径：`/preview/mobile/<generation>/<instanceId>/<token>/(doc|bridge.js)`
  - 自愈脚本路径：`/preview/gone.js`（固定 1 行静态 JS：`parent.postMessage({ type: "plannotator-frame-gone" }, "*");`）
  - 仅在 `doc` 路径允许 `?__pnk=...` / `?variant=...` 查询串（经路径分段严格校验，仅忽略 query，不参与任何文件系统解析）；`bridge.js` 与原有 `/page/...` 路由保持禁止 query。
- **三套能力令牌严格分离**：
  - `instance.token`：仅用于 `<frameOrigin>/page/...` 读取插件页静态资源；绝不传递到预览文档。
  - `instance.previewBridgeToken`：仅用于 `<previewOrigin>/.../bridge.js` 读取清单声明的唯一白名单 `page.previewBridge` 文件，在 `open` 返回（仅限已授权且声明 `previewBridge` 的实例），彻底消除 `HtmlViewer` 先构文档再调 `frameUrl` 的先有鸡还是先有蛋问题。
  - `previewToken`：每次 `registerUntrustedHtmlPreview` 签发的新 256-bit token，仅用于 `<previewOrigin>/.../doc` 读取该单份内存 HTML。

### 3. 五处 CSP 权威协同与严格离线自包含预览头
- **插件页自身 CSP（仅授权实例精确收窄 `frame-src`/`child-src`）**：
  - CLI Host 在 `read` 响应中仅当该实例当前仍持有 `platform.untrusted-html-preview` 授权时附带 `allowUntrustedHtmlPreview: true`。
  - Main（`nativePluginPageProtocol.ts` 与 `mobileRemoteNativePluginPages.ts`）与 UI（`packages/ui/src/native-plugin-page/domain/{csp,pageUrl,frameSource}.ts`）两边同步校验：仅当授权存在且 `previewOrigin` 为合法 `http:`/`https:` 裸 origin 且异于 `appOrigin` 和 `frameOrigin` 时，将 `frame-src` 和 `child-src` 设为 `<previewOrigin>`；其余全部指令（`script-src`、`style-src`、`img-src`、`font-src`、`media-src`、`connect-src 'none'`、`worker-src 'none'`、`object-src 'none'`、`base-uri 'none'`、`form-action 'none'`、`frame-ancestors`）**一字不改**。
  - 未授权插件页继续强制 `frame-src 'none'; child-src 'none'`。
- **预览文档响应头（严格离线自包含，零网络外泄）**：
  ```
  Cache-Control: no-store
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Content-Security-Policy: sandbox allow-scripts allow-modals; default-src 'none'; script-src 'unsafe-inline' <previewOrigin> data: blob:; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; worker-src 'none'; frame-src 'none'; child-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'
  ```
  - 绝不加 `allow-same-origin`，确保预览帧始终为不透明 origin。
  - 不设 `X-Frame-Options` 与 `frame-ancestors`（外层插件页本身是不透明 origin `"null"`，W3C CSP3 `frame-ancestors` 无法匹配不透明祖先；此为已知残余边界，由 256-bit 随机令牌、短生命周期淘汰、头级 `sandbox` 与严格离线无外泄兜底）。
  - `bridge.js` 响应设置 `Cross-Origin-Resource-Policy: cross-origin`、`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`、`Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`，确保不透明预览帧可加载经典 `<script src>`。
  - 过期/换代 `doc` 请求返回 `410` / `200` 极简自愈 HTML（`<!doctype html><script src="/preview/gone.js"></script>`，CSP `sandbox allow-scripts; default-src 'none'; script-src <previewOrigin>`），通知 `HtmlViewer` 重新调用 `frameUrl`。

### 4. `picode-ui-design` 的工具策略与生命周期设计
- **`toolPolicy` 零豁免闭环**：
  - `whenMode: "ui-design"`, `readOnly: true`, `denyShell: true`, `tools: ["write", "edit", "ui_design_submit"]`, `pathPatterns: ["designs/**/*.html", "designs/**/*.htm", "designs/**/*.HTML", "designs/**/*.HTM"]`。
  - `ui_design_submit({ path, title?, summary? })` 必须传入位于工作区 `designs/` 内的 `.html`/`.htm` 文件路径，既天然通过现有 `NativePluginCapabilityHost` 门禁（不改安全语义），又限制插件读取范围仅在 `designs/` 内。
  - 宿主现有 `NESTED_TOOL_ENTRIES` 自动阻断 `codemode`/`node_repl`/`js`/`picode_subagent` 等嵌套入口。
- **完整交互语义**：
  - 隐藏扩展 `extensions/ui-design.ts` 保留 `before_agent_start`（注入 `sections.picode_ui_design` 与 `customType: "picode-ui-design", display: false`）、`tool_result` 与 `turn_end`（最多自动续写 1 次 `NUDGE_LIMIT = 1`）。
  - `ui_design_submit` 将修订（`revision`、`filePath`、`title`、`html`、`status: "pending"`）写入 `pi.appendEntry("picode-ui-design", ...)`，调用 `gui.publishState`、`gui.beginReviewHold("ui-design-review", { modeId: "ui-design" })` 与 `gui.openSurface("ui-design-review")`。
  - 审阅页回调全部并发幂等（参考 `picode-plan` 的状态守卫）：`approve` 同步置 `approved` → 结算 hold → `gui.requestModeChange(null)` 自动退出 UI 设计模式（按需发送批准指令）；`requestChanges` 发送结构化元素批注 → 结算 hold 但保持 UI 设计模式；`dismiss` 仅结算 hold。

### 5. 主仓清理与向后兼容
- 删除全部内置 UI 设计与 Plannotator 专用文件及引用；`recommended-pi-plugins.ts` 改为基于 `.map(...)` 推导联合类型避免下标偏移遗漏 `pi-ask-me`。
- **保留** `embeddedBrowser.open` live delta 与 `packages/ui/src/v4/embeddedBrowserOpen.ts`（在 `pi-host/SPEC.md` 标明为当前无内置生产者的通用宿主打开通道）。
- **旧数据兼容**：
  - `composerDraftStore.ts` 反序列化剥离历史 `uiDesignEnabled` 字段不抛错；
  - `jsonl-history.ts` 与 `projector.ts` 保留 `display === false` 守卫；
  - `isControlCommandTitle` / `isBareSlashCommandTitle` 保留；
  - Goal 互斥测试从 `setUiDesignMode` 迁移至通用插件模式（`setPluginSessionMode`），不削弱互斥回归覆盖。

## Risks / Trade-offs

- **风险：Chromium Private Network Access（PNA）对自定义 scheme 嵌 `http://127.0.0.1` 的演进** → 缓解：在预览响应中按需附带合法回环隔离头，并在 Electron 打包态/无头 Chrome 探针中实测 `frameUrl`、`bridgeScriptUrl`、`applySharedAnnotations`、`onOpenLink`、`frame.reload` 与 `plannotator-frame-gone`。
- **取舍：严格离线自包含屏蔽了外链图片/CDN** → 缓解：在 `picode-ui-design` 系统提示中明确指示模型生成 100% 自包含 HTML（内联 CSS、SVG 图标、data URI），兼顾零批注外泄与离线/手机端稳定呈现。
- **取舍：`frame-ancestors` 在不透明插件页下无法限定具体祖先** → 缓解：通过 256-bit 随机短期 `previewToken`、头级 `sandbox allow-scripts allow-modals`、严格离线 `connect-src 'none'` 与实例关闭即回收降低残余面，并在 spec 显式记录。
- **风险：旧版 PiCode 加载带 `whenMode` 的新插件会把 `toolPolicy` 当全局常驻禁 shell** → 缓解：在 `picode-ui-design` 文档与 `README.md` 标注需支持 M1+ 会话模式平台的 PiCode 宿主版本。

## Migration Plan

1. 先升级 SDK / Contracts / Shared 协议与平台接口（`platform.untrusted-html-preview`、`page.previewBridge`、`registerUntrustedHtmlPreview`/`readPreview`、`resolveNativePluginPreviewOrigin`）。
2. 落地 CLI Host 内存预览注册表、Desktop Main 预览 HTTP 服务（桌面 + 手机双端）、Host 路由转发与 5 处 CSP 协同 + UI 帧桥接。
3. 清理 PiCode 主仓内置 UI 设计与全部 Plannotator 桥接代码，重构 Goal 互斥测试并验证旧会话/旧草稿兼容。
4. 搭建并打包 `D:\Study\Code\Github\PiCode_Plugins\picode-ui-design`，完成无头 Chrome 严格 CSP + `HtmlViewer` 端到端实测。
5. 重建 CLI `zcode.cjs` 并跑真实打包态双端冒烟，完成全仓 typecheck / architecture:check / lint / 构建与独立 `reviewer` 复核后原子提交两仓。
