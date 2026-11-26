## ADDED Requirements

### Requirement: 声明与授权受控不可信 HTML 预览能力
系统 SHALL 在原生插件 UI 目录中提供 `platform.untrusted-html-preview` 能力，并允许 `renderer: "page"` 贡献在声明该能力时于 `page.previewBridge` 指定单个包内 `.js` 桥脚本相对路径。

#### Scenario: 已声明能力与合法桥脚本通过清单校验
- **WHEN** 插件清单的 `kind: "ui"`（`renderer: "page"`）条目声明 `capabilities: ["platform.untrusted-html-preview"]` 与 `page: { entry: "ui/index.html", previewBridge: "ui/bridge-script.asset.js" }`
- **THEN** 清单校验通过，`PluginInstallReview` 将该能力投影供用户审阅与授予

#### Scenario: 未声明能力时拒绝 `page.previewBridge` 或越界路径
- **WHEN** 条目未声明 `platform.untrusted-html-preview` 却提供 `page.previewBridge`，或 `page.previewBridge` 包含 `..` / 非 `.js` 后缀
- **THEN** 清单解析报错并拒绝该条目

#### Scenario: 未获授权或撤销授权时拒绝预览能力
- **WHEN** 页面实例未获授 `platform.untrusted-html-preview` 或用户撤销该授权
- **THEN** `open` 回执不包含 `"untrusted-html-preview"` intent，页面响应保持 `frame-src 'none'; child-src 'none'`，任何预览注册或预览读取请求均被拒绝

### Requirement: 独立第三 Origin 预览服务与五处 CSP 权威协同
系统 SHALL 为桌面端（`http://127.0.0.1:<port>`）与配对手机 Web 端（`http://<lan-ip>:<port>`）提供统一的独立第三 HTTP Origin 预览服务，并仅对持有 `"untrusted-html-preview"` 授权的插件页将 `frame-src` 与 `child-src` 收窄为 `<previewOrigin>`。

#### Scenario: 仅授权插件页精确收窄 `frame-src` 与 `child-src`
- **WHEN** 已授权页面实例加载文档且宿主提供合法且异于 `appOrigin` 和 `frameOrigin` 的 `previewOrigin`
- **THEN** Main 响应头与 UI 客户端 `assertNativePluginPageCsp` 仅将 `frame-src` 与 `child-src` 设为 `<previewOrigin>`，插件页的 `script-src`、`style-src`、`connect-src`、`worker-src`、`object-src`、`base-uri` 与 `form-action` 保持零放宽

#### Scenario: 普通插件页保持绝对禁止子框架
- **WHEN** 未声明或未获授 `platform.untrusted-html-preview` 的插件页加载文档
- **THEN** Main 响应头与 UI 断言器强制要求 `frame-src 'none'; child-src 'none'`，任何放宽均被客户端拒绝挂载

### Requirement: CLI Host 有界内存持有、三令牌隔离与严格离线自包含预览响应
CLI Host SHALL 作为预览 HTML 字节与生命周期的唯一所有者，按页面实例维护有界内存注册表，以三套独立 256-bit 令牌隔离页面资产、白名单桥脚本与预览文档，并以严格离线自包含头级 CSP 提供预览文档。

#### Scenario: 严格离线自包含预览文档响应头
- **WHEN** 预览服务返回已注册的预览文档 `/preview/.../<previewToken>/doc`（允许 `?__pnk=...` 等查询参数）
- **THEN** 响应携带 `Cache-Control: no-store`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer` 与头级 CSP `sandbox allow-scripts allow-modals; default-src 'none'; script-src 'unsafe-inline' <previewOrigin> data: blob:; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; worker-src 'none'; frame-src 'none'; child-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`，且绝不包含 `allow-same-origin` 或 `<pluginFrameOrigin>`

#### Scenario: 桥脚本仅按清单白名单在预览 Origin 上提供
- **WHEN** 预览文档加载 `/preview/.../<previewBridgeToken>/bridge.js`
- **THEN** CLI Host 仅读取该贡献 `page.previewBridge` 声明的单个包内文件，拒绝使用页面 `token` 或读取任意其他路径，响应携带 `Cross-Origin-Resource-Policy: cross-origin`

#### Scenario: 有界内存淘汰、实例回收与失效自愈
- **WHEN** 同一实例注册超过上限（4 份）或单份超过上限（2 MiB），或页面实例关闭/插件换代/附件接管
- **THEN** 超体积注册被拒绝、超数量按 LRU 淘汰、实例失效时立即清空全部预览条目；对已失效 `doc` 令牌的请求返回无内联脚本的自愈页加载 `/preview/gone.js` 向父帧发送 `plannotator-frame-gone`
