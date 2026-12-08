# Design

## Context

普通内置浏览器的手动和 Agent 页签共用 `UnifiedBrowserView`。`BrowserViewportSurface` 挂载 `persist:zcode-embedded-browser` 分区的 `<webview>`，`desktopWindowChrome.ts` 在创建时配置 guest。Electron 41.0.3 在处理 HTML 全屏时会同步外层宿主。此版本的隔离探针拒绝 `fullscreen` 权限后，宿主原生与 DOM 全屏均未触发，原生请求的 Promise 在观察期内仍处于等待状态。[Electron 权限接口](https://github.com/electron/electron/blob/v41.0.3/docs/api/session.md) · [全屏实现](https://github.com/electron/electron/blob/v41.0.3/shell/browser/api/electron_api_web_contents.cc#L1551) · [宿主传播补丁](https://github.com/electron/electron/blob/v41.0.3/patches/chromium/webview_fullscreen.patch)

## Goals / Non-Goals

- 权限在 guest 首次导航前生效，页面展示使用现有 `<webview>` 和网页视口。
- 展示状态随当前文档销毁。它属于桌面页签交互，页签恢复只恢复原有浏览数据。
- 兼容范围限定为顶层文档的标准 API 及规格列出的页面可观察行为。验收以实际 PiCode 窗口和明确的网页场景为准。

## Decisions

### 在浏览器专用 Session 拒绝原生全屏

在 `packages/desktop/src/main/index.ts` 的浏览器恢复协议初始化附近，为普通浏览器分区安装一次 `fullscreen` 请求处理器。对其余权限按 Electron 的现有默认行为处理。`desktopWindowChrome.ts` 的 `will-attach-webview` 校验普通浏览器 guest 实际生效的 Session 与固定 preload，在首个文档加载前确定归属。Coding Plan 和插件沙箱走各自的挂载分支，网页重定向沿用创建时的 guest 身份。

`disableHtmlFullscreenWindowResize` 仅控制窗口是否调整尺寸，HTML 全屏状态同步使用独立路径。`enter-html-full-screen` 是进入后的通知。权限处理点在 Electron 设置原生全屏之前。对未接管的原生入口验收宿主状态和实际交互，记录请求在当前 Electron 版本上的结算表现。对已接管的标准 API 验收 Promise 的成功与拒绝结果。[Electron 的全屏状态同步](https://github.com/electron/electron/blob/v41.0.3/shell/browser/api/electron_api_web_contents.cc#L4476)

### 在普通 guest 的顶层文档呈现全屏元素

从 `packages/desktop/src/preload/embeddedBrowserJavaScriptDialog.ts` 的固定入口安装一个全屏适配模块。它在网页脚本前接管顶层文档的标准方法，对照文档原有策略和前台资格，校验目标元素仍连接到该文档。适配层成功呈现后更新 `fullscreenElement` 并发出 `fullscreenchange`。`fullscreenEnabled` 在网页初始化时即可反映顶层文档的适配能力和策略。收到请求后再检查就绪状态和前台资格。

采用文档内的顶层呈现，使媒体元素在原 DOM 位置占满 guest 的网页视口。实现可用手动 popover 和受控样式，使目标元素脱离父容器的裁剪。进入前记录由适配层接管的属性与布局，退出时移除这些改动。与现有 popover 或网页布局冲突时，撤回局部改动并拒绝请求。重复进入同一元素复用当前呈现，同一文档中的另一元素须等当前呈现结束再申请。[Popover API](https://developer.mozilla.org/en-US/docs/Web/API/HTMLElement/showPopover)

### 用当前 webview 与文档关联资格和退出操作

固定 preload 是当前展示元素和状态的唯一所有者。`UnifiedBrowserView` 用已有的选中、可见、会话归属和 guest 就绪状态确定展示资格。在同一个实际 `<webview>` 上复用现有 `sendToHost` 和 `ipc-message` 模式，并通过 `webview.send` 下发绑定、资格和退出指令。频道只承载类型化的全屏消息。渲染器以 webview 的 `did-start-navigation` 识别顶层跨文档导航并撤销旧绑定，在文档就绪后向当前节点发起绑定。已完成首个文档的 guest 在加载停止时可以补发绑定，处理导航取消和没有再次触发 `dom-ready` 的历史返回。顶层 preload 以本次文档标识响应，后续消息关联当前节点、文档标识和资格代次。工具栏根据当前绑定的状态回执呈现退出按钮。工具栏获得焦点时由面板接收 `Esc`。网页获得焦点时由普通 guest 的 `before-input-event` 转发 `Esc` 到该 guest 的顶层 preload。各入口执行当前文档的同一退出操作。

```text
主进程的浏览器 Session --> 拒绝网页的原生全屏权限

UnifiedBrowserView --> 当前 webview 的顶层 preload --> 页内元素呈现
      资格与退出            当前文档与呈现状态             |
         ^                                                |
         +---------------- 当前文档的状态回执 <------------+
```

跨文档导航、切换页签或会话、收起面板、关闭、挂起与 guest 换代使旧资格失效。渲染器先撤销工具栏投影，并向仍存活的文档发送资格撤销。preload 将撤销资格和结束呈现作为同一次更新处理。切回页签、会话或重新展开面板时，渲染器给仍就绪的当前文档发放新一代资格，等待该文档的新请求。preload 应用新一代资格前清理上一代呈现，双方丢弃来自旧节点、文档或资格代次的消息。目标元素移除或文档离开时，preload 清理展示状态。历史恢复重新绑定。重复退出只复原一次，退出和焦点处理限定在当前浏览器面板。

## Risks / Trade-offs

- Electron 权限处理和 DOM 全屏使用不同路径。Windows 上用真实 PiCode 验证原生窗口状态、宿主 DOM 和实际点击，并覆盖适配未接管的请求。
- 页内呈现只承诺规格列出的标准 API 行为。用普通元素和视频控件验证元素尺寸、播放、事件和复原。验证自动请求时地址栏的焦点，以及自由尺寸与截图期间的视口表现。
- 同一 guest 可以经历多次文档导航，隐藏页签也可能保持挂载。用文档标识和资格代次覆盖迟到回执、挂起恢复及多窗口场景。
