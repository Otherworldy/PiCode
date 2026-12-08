# Tasks

## 1. 建立回归基线

- [x] 1.1 运行 `node scripts/check-workspace-freshness.mjs` 和 `pnpm architecture:check --changed`，读取目标模块的架构上下文，记录当前基线结果。
- [x] 1.2 参照 `packages/desktop/scripts/workspace-plugin-no-session-e2e.mjs`，用 `playwright-core` 启动独立配置的 Windows PiCode，增加普通浏览器全屏回归。用本地测试页验证首屏自动请求，记录修复前的原生窗口全屏、宿主 `fullscreenElement` 和地址栏点击结果。

## 2. 限制原生全屏

- [x] 2.1 在 `packages/desktop/src/main/index.ts` 的浏览器 Session 初始化处安装 `fullscreen` 权限处理。在 `desktopWindowChrome.ts` 的创建期校验普通 guest 生效的分区和 preload。测试启动时机、权限回调及 Coding Plan 和插件沙箱的分区归属。
- [x] 2.2 用真实 PiCode 回归手动页签和 Agent 页签的加载期请求，以及子框架和未接管的原生全屏入口。以窗口状态、宿主 DOM 和实际点击结果验证隔离，记录未接管入口的 Promise 行为。另用应用菜单验证原生全屏进出、用网页请求验证已经处于原生全屏的窗口仍由应用命令退出。

## 3. 实现页签内全屏及退出

- [x] 3.1 从 `packages/desktop/src/preload/embeddedBrowserJavaScriptDialog.ts` 安装顶层文档的全屏适配。用普通元素和播放中的视频验证 Promise、页面初始化时的 `fullscreenEnabled`、`fullscreenElement`、视口尺寸、`fullscreenchange` 及原位复原。测试策略禁止、目标失效或移除及重复请求。
- [x] 3.2 在 `packages/shared/src/channels.ts`、`packages/ui/src/electron-webview.d.ts` 和 `UnifiedBrowserView` 接入类型化的 webview 全屏消息和文档绑定，复用已选中、可见、当前会话和就绪状态。测试后台请求、切回页签或会话、面板重新展开后的新请求，以及跨文档导航、关闭、挂起恢复、崩溃重绑时迟到的回执和其他窗口的回执。
- [x] 3.3 在 `packages/ui/src/EmbeddedBrowserPaneParts.tsx` 的工具栏提供退出控件和中英文文案，接入浏览器获得焦点时的 `Esc`。交互测试覆盖网页退出、按钮退出、工具栏与 guest 获得焦点时的 `Esc`，以及自动呈现时地址栏继续接受输入。

## 4. 集成验证

- [x] 4.1 在 Windows Electron 41.0.3 上跑完整实机回归，确认页签全屏与现有自由尺寸、截图准备及页签恢复协作。远控触发的浏览器操作若使用同一桌面 guest，纳入同一全屏隔离断言。
- [x] 4.2 执行现有弹窗回归 `node packages/desktop/scripts/browser-dialog-isolation-probe.mjs`、`pnpm typecheck`、`pnpm lint` 和 `pnpm architecture:check --changed`，记录结果及其他平台的验证范围。

## 验收记录

- 旧 Windows 安装包在首屏没有用户激活时进入原生全屏，宿主全屏元素变为 `WEBVIEW`，地址栏点击超时。修复后的 Windows Electron 41.0.3 构建通过 `node packages/desktop/scripts/embedded-browser-fullscreen-e2e.mjs --regression --from-build`。首屏标准请求以 `TypeError` 结束，宿主保持窗口模式，地址栏可点击。未接管的 iframe 原生请求在观察期内仍等待结算，宿主保持可操作。
- 桌面回归覆盖普通页签、应用原生全屏、视频播放、退出入口、前台切换、导航取消、恢复历史、自由尺寸和通过生产 IPC 驱动的后台 Agent 截图表面及挂起恢复。Agent 首屏导航另由 `browser-fullscreen-agent-probe.mjs` 通过真实 Electron 和 `BrowserGuestManager` 测试，覆盖桌面与手机远控的两种客户端模式，使用测试宿主验证原生和 DOM 全屏状态、控件命中与焦点。
- 两组定向单测共 14 项通过，覆盖 Session 和挂载分区、旧文档与其他窗口的回执及挂载换代。页内全屏 preload 与原有弹窗探针通过。类型检查、桌面构建和架构检查通过，Lint 有 92 条警告、0 个错误。实机范围为 Windows，macOS 和 Linux 待实机验证。
