# native-plugin-page

原生插件包内隔离页面的客户端宿主。层序 `domain → components`；公开入口是 `index.ts` 与 `contract.ts`。

与 MCP Apps 完全独立：不导入 `@picode/shared/mcp-apps`，不用 JSON-RPC 或 MCP 凭证，
也不复用 `plugin-ui`（MCP 面板）与 `plugin-sandbox`（MCP 沙箱）的任何登记。原生页面走自己的协议
`picode-native-plugin-page` v1。

## 隔离边界

- **只挂载宿主交付的隔离 origin 文档。** `NativePluginPageFrameSource` 由宿主提供：`origin` 必须与宿主应用
  不同源，`url` 必须与 `origin` 同源，`csp` 必须通过 `assertNativePluginPageCsp`。任一项不满足就不渲染 iframe，
  只显示不可用诊断。会话观察的挂载回调属于受信宿主：iframe 验证通过并进入 DOM 后才登记，拒绝、加载占位、服务端渲染都不登记；移出即归还。
- **没有同源、内联或 blob 回退。** 不使用 `srcdoc`、`blob:`、`data:` 文档，也不把插件 HTML 注入宿主 DOM：
  这些做法要么让插件文档变成宿主同源，要么留下顶层导航与 `window.open` 逃逸面。宿主没有可用隔离 origin 时
  客户端明确报 `unavailable`。
- **sandbox 令牌是固定集合**（只有 `allow-scripts`），不由宿主或页面传入。没有 `allow-same-origin` 时帧文档永远是
  不透明 origin：页面把自己导航到宿主应用 origin 之后依然不与宿主同源，`parent.document` 与宿主存储仍不可访问。
  加 `allow-same-origin` 等于把自导航后的文档变成宿主同源文档，隔离边界因此不能靠「交付 origin 与宿主不同源」来维持。
  身份改由本次 iframe 的窗口代理（`event.source`）与每实例令牌承担：`MessageEvent.origin` 必须是 `"null"`
  （`NATIVE_PLUGIN_PAGE_OPAQUE_ORIGIN`），出现真实 origin 说明 sandbox 没生效，宿主按 `origin-mismatch` 拒绝。
- **隔离交付要接受不透明 origin 取自己的资源。** 帧是不透明 origin，`type="module"` 脚本按 CORS 取回，隔离交付端
  必须回 `Access-Control-Allow-Origin: null`（只交付本实例令牌路径下的包资源，路径不可猜）；经典 `<script src>`、
  样式与图片不走 CORS。交付端只服务该安装代次与令牌的页面资源，其余路径 404。
- **CSP 默认拒绝。** `buildNativePluginPageCsp` 产出 `default-src 'none'`，只放行帧自身 origin 的脚本与样式，
  `connect-src`／`frame-src`／`worker-src`／`object-src`／`form-action`／`base-uri` 全为 `'none'`。
  `assertNativePluginPageCsp` 拒绝 `'unsafe-inline'`、`'unsafe-eval'`、`'wasm-unsafe-eval'`、通配、外部 origin、
  `data:`／`blob:` 脚本、放宽的连接指令、`frame-ancestors` 通配或 `'none'`，以及未审阅的新指令。
  页面要内联脚本就得放宽整条指令，这里明确不接受：宿主必须先审阅新的放宽项。

## 调用绑定答题页

受信外框通过已打开的页面实例读取声明，按字段维护本端临时草稿。隔离页端口只读声明、更新文本和选择、定位本机文件输入或请求展示摘要，不能获得确认凭据、读图或写入正式答案。确认只从宿主按钮通过 V4 提交；上传复用分片事务，图片不进入普通 GUI 调用或聊天输入。

## 暂存导航入口

由 `nativePlugin/gui` 统一目录容器（`PluginActionItems`、`PluginPaneHost`、`PluginSectionHost`）承载面板打开与目标跳转，详情见 `openspec/changes/unify-native-plugin-gui-platform/`。

## 统一 GUI Bridge（`guiBridge`）

隔离页面在发送首个有效 `ready` 时可同时携带 `guiBridge: true` 并随 `MessageChannel` 转移一个 `MessagePort`（见 `domain/guiBridge.ts` 与 `contract.page.ts`）：

- 宿主按同一顺序校验来源窗口、不透明 origin、协议、令牌与实例后接管 `port1` 并绑定工作区、会话与冻结上下文（页面无法篡改或扩大权限）；
- 页面通过该端口发送 `guiSubscribe`、`guiCall`、`guiOpenSurface`，并接收宿主推送的 `guiState`、`guiStream` 与 `guiCallResult`。状态按绑定面板独立；有界日志沿用插件、工作区及会话的流作用域，不按面板隔离。
- `page.queryApi({ kind, id, versions })` 只查本贡献，目标来自已打开的页面。会话挂载 A、B 用不同实例，静态资产仍可共用。`guiQueryApi` / `guiQueryApiResult` 在已协商的端口传递；CLI 读取当前授权，客户端只能按实际已挂载的端口缩小可用范围。无现成页面所有者不创建运行时，断线或关页后不采纳迟到结果。`gesture_required` 不提供手势或执行权。只在同一贡献、附件与安装的 runner 确实接通该能力且动作要求都获权时，Host 才能用 runner 动作为可用性依据。工作区页可按打开时的聊天区分扩展派发上下文，但不因此成为会话能力目标；同名扩展回调仍优先。
- `@picode/plugin-sdk/page` 的 `connectPage()` 随首次 `guiSubscribe` 发送可选 `includePageFeatures: true`；仅对此已选择协商的端口，快照附带 `pageFeatures.jobs`，表示页面桥处理作业帧而不是授予动作权限。未协商的手写页面回执不变。SDK 不从超时推断写入失败，也不自动重发。

## 已安装详情设置页

设置详情使用专用 `listSettingsPages` / `openSettingsPage` 按插件 ID、贡献 ID 和安装视图冻结选择。设置页复用帧、资源位置和一次性 `close`，不予装配平台执行器或偏好订阅。`configureSettingsPage` 是受信宿主 UI 的人类控制命令，作用域来自现有设置选择，安装锁内按实例重新复核。详情外层组件持有配置控件和草稿，iframe 通道不承载配置。

## 通道

- 每个页面实例一个通道令牌：32 字节 CSPRNG → 43 字符 base64url。产品链路以 CLI 签发的令牌为准：帧组件使用同一个令牌解析文档 URL 和校验消息，不生成第二份。独立测试宿主仍可在创建帧时生成令牌。页面从 URL 的路径段读回并原样回显；令牌不额外传输。没有安全随机源时抛错，不回退 `Math.random`。
- `accept` 的校验顺序固定：通道是否已关闭 → 消息是否来自本次 iframe 窗口（`event.source`）→ `event.origin`
  是否是不透明值 `"null"` → 协议与版本 → 令牌 → 实例 ID → 消息类型与载荷。任何一步失败都不改变状态、不回调宿主。
  伪造来源在这里被拦：宿主窗口或另一实例即使拿到令牌，`event.source` 也对不上本次 `contentWindow`；页面把自己
  导航到别处后窗口代理不变，但拿不到本次令牌，同关卡的令牌校验仍会拒绝。
- 页面主动 `close` 或组件卸载即关闭通道，之后同令牌的迟到帧一律按 `channel-closed` 丢弃。
  安装代次变化由宿主换新绑定与令牌，旧实例的通道随组件卸载失效。
- 设置事件使用首个有效 `ready { hostSettingsEvents: true }` 转移的**唯一**浏览器 `MessagePort`。宿主先按既有顺序
  校验该 ready 的来源窗口、不透明 origin、协议、令牌与实例，通过后才接管 `event.ports[0]`；没有端口、端口数量不为 1
  或宿主没有设置服务时设置交付保持不可用，展示行为不变。重复 ready 或迟到消息携带的端口直接关闭，**不替换**
  已接管的端口。
- 设置事件只用 `port.postMessage` 下行，ACK 只从同一端口接收并复核精确信封（协议、版本、令牌、实例、类型、
  仅六个字段）与正安全整数序号；窗口消息继续只承载 `ready|resize|close`，ACK 不经窗口通道。端口 ACK 的载荷校验
  复用通道领域原语，窗口控制帧仍必须通过完整来源与不透明 origin 校验。
- 设置事件面由宿主服务可选提供：`requestSettings(target)` 申请、回执或释放租约，`onHostSettings(instanceId)` 订阅
  当前实例的交付或关闭事件。必须先注册监听再请求 `subscribe`；交付回调不等待异步结果，Renderer 不缓存授权、
  不排队事件、不重试，也不为同一实例开第二份租约。页面关闭、实例换代、组件卸载或传输关闭/错误时关闭端口、
  退订并交还租约一次。详见 [隔离页设置事件契约](../../../../docs/specs/picode-native-plugin-page-settings-events.md)。
- 页面自报高度只接受有限数，负数与 `NaN` 判为畸形，超 `NATIVE_PLUGIN_PAGE_MAX_HEIGHT_PX` 截断。

## 资源桥

`createNativePluginPageAssetBridge` 是宿主侧有界原语，供真正交付页面资源的端点使用（桌面协议处理器、
Web 资源路由、配对手机的既有链路），本模块自己不发起网络或文件 IO。

- 字节只能来自注入的 `NativePluginPageAssetPort`；端口按 `binding`（插件、贡献、安装代次、作用域）授权，
  页面无法用路径或消息换成别的插件。
- 路径在到达端口前归一：拒绝绝对路径、`..`、`.` 段、反斜杠、百分号编码、查询、片段、盘符、控制字符与超长值；
  未登记扩展名直接判为 `unsupported-type`，类型表由 `NATIVE_PLUGIN_PAGE_ASSET_CONTENT_TYPES` 单点维护。
- 拿回字节后再核对路径、类型、单份大小与实例累计额度；端口返回 `null`、抛错或返回与请求不符的资源
  对调用方都是同一个 `unavailable`，因此页面无法用失败码探测某个路径是否存在。
- 失败请求也计数，页面不能靠反复失败绕过请求上限。

## 本期边界（待决）

真实渲染需要一个由宿主提供的隔离 origin：桌面侧是独立的私有 scheme（不复用 `zcode-sandbox` 的 MCP 分区、
权限与凭证），Web／配对手机侧是一个只服务页面资源的独立 origin 与有界代理。该 origin 的签发方、
安装代次路由与配对链路缓存失效规则尚未定案，因此本模块只交付客户端基础与有界资源原语；
没有隔离 origin 的宿主会得到 `unavailable`，而不是降级到同源文档。

## 页面开发示例

宿主交付的最小文档（`index.html` + `page.js` + `page.css`，全部在插件根内）：

```html
<!doctype html>
<meta charset="utf-8" />
<link rel="stylesheet" href="./page.css" />
<div id="root"></div>
<script type="module" src="./page.js"></script>
```

页面脚本从自己的 URL 读出实例路径里的令牌，回显到每条消息：

```js
// URL 形状由宿主决定，约定 `/page/<installGeneration>/<instanceId>/<channelToken>/index.html`。
const [, , , instanceId, channel] = location.pathname.split("/");
const send = (message) =>
  parent.postMessage(
    { protocol: "picode-native-plugin-page", version: 1, channel, instanceId, ...message },
    "*",
  );

send({ type: "ready" });
new ResizeObserver(() => send({ type: "resize", height: document.body.scrollHeight })).observe(
  document.body,
);
```

要点：

- 页面不能假设自己同源：宿主 DOM、宿主存储、宿主 `window` 都不可访问，脚本只能用自己的 origin 资源。
- 页面是不透明 origin：`window.origin` 是 `"null"`，`location.origin` 仍显示交付 origin，不能用它判断自己的身份；
  实例身份以 URL 里的实例段与令牌为准。
- 不要内联 `<script>`／`style`：CSP 不允许 `'unsafe-inline'`，请放进 `.js`／`.css` 文件。
- 不要联网：`connect-src 'none'`。数据经宿主通过 `guiBridge` `MessagePort` 注入的订阅/动作通道取得，不自己 fetch。
- `parent.postMessage` 的 `targetOrigin` 由宿主 origin 决定；宿主只按 `event.source` 与实例令牌接受消息，
  页面无法通过改 `targetOrigin` 扩大权限。
- 页面侧不需要、也拿不到通道令牌以外的凭据。

## 文件选择端点

隔离页只有一条选择入口，且全部由宿主裁决（细节见 [隔离页 select-file 端点](../../../../docs/specs/picode-native-plugin-page-select-file.md)）：

- 页面发 `selectFileRequest { requestId }`：六个键精确匹配、`requestId` 是 base64url 关联号，没有路径、字节、来源或
  身份字段；只在首个有效 `ready` 之后受理，同一实例同时只保留一条待处理请求（`request-pending`）。
- 宿主自己的确认条负责手势：确认按钮只在 `event.nativeEvent.isTrusted` 为真时调用注入的执行器（产品入口接入
  `executeNativePluginFileSelection`），选择框在同一次点击的调用栈里打开；没有宣告该能力的实例直接结算
  `unavailable` / `file-selection-unavailable`。
- 每条请求转交一个 `MessagePort`。宿主验证信封与待处理号后只用该端口返回一次 `selectFileResult { requestId, result }`。
  实例关闭或 iframe 后续文档加载会释放端口与待处理项。
- `open` 回执里的 `scopedPlatformIntents: ["select-file"]` 是唯一入口宣告，缺失时不渲染确认条、也不调用适配器。

## 复制文本端点

复制是隔离页的第二条平台入口，同样全部由宿主裁决（细节见
[隔离页 copy-text 端点](../../../../docs/specs/picode-native-plugin-page-copy-text.md)）：

- 页面发 `copyTextRequest { requestId, text }`：七个键精确匹配、`requestId` 是 base64url 关联号，`text` 长度
  1..64000（超限与空文本按 `malformed` 拒绝，不截断）；只在首个有效 `ready` 之后受理，同一实例只保留一条待处理
  复制请求（`request-pending`，与选择请求的待处理项互不共用）。
- 宿主先做一次活体授权复核，通过后才渲染带文本预览的确认条；复核不通过结算 `rejected` / `intent-unsupported`，
  不渲染确认条、也不写剪贴板。复核本身就是页面控制面的只读操作
  `control({kind: "recheckCopyText", workspace, instanceId})` → `{status: "copyTextRecheck", authorized}`：
  只有当前实例（同附件、同连接代次、同工作区、页面实例）且目录可用、贡献声明、逐目标授予都成立才回 `true`，
  其余（含关闭、换代、撤权、超时与抛错）一律 `false`。复核期间请求被释放、文档替换或通道关闭时结论直接丢弃，
  不渲染确认条也不发帧。同一条复核在点击写入时再问一次（字节交付前）：确认条显示后也可能撤权。
- 确认按钮只在 `event.nativeEvent.isTrusted` 为真时执行，且 `clipboard.write([new ClipboardItem(...)])` 与点击在同一个
  任务里（中间没有 await）：浏览器只允许在用户激活里开始剪贴板写入。字节由表示 promise 延迟提供，该 promise 在交出
  字节前再问一次 `authorize()` 并复核 `isCurrent()`：确认条显示后撤权或换代时表示被拒，平台拿不到可写内容，回执是
  `rejected` / `intent-unsupported`；平台自己的写入失败才是 `failed` / `clipboard-write-failed`。取消结算
  `rejected` / `gesture-missing`。
- 每条请求转交一个 `MessagePort`，结果只经该端口回 `copyTextResult { requestId, result }`；实例关闭或 iframe 后续
  文档加载会释放端口与待处理项。
- 可用性由 `open` 回执的 `scopedPlatformIntents: ["copy-text"]` **与**本机安全上下文共同决定：`clipboard.write`
  与 `ClipboardItem` 都只在安全上下文存在，缺任一项就失败关闭，所以配对的 LAN HTTP 控制端拿不到端口，请求结算
  `unavailable` / `clipboard-unavailable`。仓库没有 `document.execCommand("copy")` 回退，也没有 `writeText` 回退
  （它无法携带延迟表示，会把授权复核退回「只在显示确认条之前」），也不会为了非安全上下文新增一条写入路径。

答题页面使用调用级桥：只订阅该实例的草稿，不订阅 GUI 日志或作业；页面可发起核对，不能确认、读取宿主票据或传输图片。客户端丢失草稿时显示重选提示。桌面和配对 Web 的分片上传都保留独立 SHA-256 校验，包括没有 `crypto.subtle` 的局域网 HTTP 客户端。

资源交接：隔离页只提出读取/定位请求；外层确认控件在当前页面实例内展示宿主核实的目标，真实点击后复核，执行只使用当前客户端注入的位置打开器。换工作区、连接换代、撤权或实例卸载使迟到结果作废。自动化复用同样的宿主确认，但调用独立写权和领域回执，不借导航权限。
