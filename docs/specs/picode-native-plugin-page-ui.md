# PiCode 原生插件页面：产品入口与隔离全内容视图

> **已替代（历史切片记录）**：原 `app.page` 入口已扩展为统一 `nativePlugin/gui` 的全区 `renderer: "page"`（`app.mainView`、`workspace.sidePane.tab`、`workspace.bottomPane.tab`、`app.dialog`、`settings.tab` 及所有 `section` 槽位）与 `guiBridge` `MessagePort`。最新契约见 [native-plugin-page CONTRACT](../../packages/ui/src/native-plugin-page/CONTRACT.md) 与 [PiCode 原生插件开发指南](../picode-native-plugin-capabilities.md)。

## 产品边界

- 本切片只交付客户端（`packages/ui/src/native-plugin-page/**`）的两块界面：`app.page` 的**产品入口**（列表 + 打开）
  与**隔离全内容视图**（全屏挂载宿主交付的隔离 origin 文档）。桌面与配对窄屏 Web 共用同一份组件与同一套语义。
- 宿主侧页面实例、安装代次、令牌、资源字节与授权由既有所有者维护：CLI 的 `nativePluginPage` 帧、
  Electron Main 的 `picode-native-page://window-<id>` 协议处理器、Host 的 `nativePluginPageRoutes`。
  本切片不解析安装包、不读插件文件、不缓存字节、不判定贡献或授权。
- 客户端只经公开服务说话：`IServiceAccessor.nativePluginPageService.control(target)`（`listWithNavigation` / `list` / `open` / `close`）
  与 `IPlatformService.resolveNativePluginPageOrigin()`。不新增 IPC、不新增 channel、不引入 MCP。
- 非目标：开合状态持久化（刷新即丢失，属各客户端瞬时 UI）、会话级面板（属 `native-plugin-panel`）、
  动作/数据订阅（属后续任务）、远端工作区、任何写操作与自动重试。

## 状态所有者

| 状态 | 所有者 | 说明 |
| --- | --- | --- |
| 页面实例、安装代次、通道令牌、资源授权 | 宿主（CLI / Host / Main） | 客户端只持有 `open` 回执返回的句柄，不拼造 |
| 入口列表、加载/失败态 | 本组件（`NativePluginPageLauncher`） | 每次打开菜单按需重取，不跨作用域复用 |
| 当前已打开的页面、其隔离帧来源 | 本组件 | 作用域（工作区 + 连接端口）变化即释放 |
| 通道是否关闭、消息校验 | `NativePluginPageFrame` / `createNativePluginPageChannel` | 已交付，不再改动 |
| 开合与焦点 | 每个客户端各自持有 | 不跨端同步，不写入任何存储 |

```text
用户点击入口图标 → control(listWithNavigation, workspace) → 同一回执的页面与导航元数据
               → 旧 Host 回退 control(list, workspace) → 只显示页面
用户选中条目   → platform.resolveNativePluginPageOrigin() → 隔离 origin
               → control(open, workspace, pluginId, contributionId)
               → 回执句柄 { generation, instanceId, token, entry }
               → 本地拼 `${origin}/page/<gen>/<instance>/<token>/<entry>`
               → 全内容视图挂载 iframe（sandbox 只有 allow-scripts）
用户关闭 ×/页面自报 close/卸载/作用域变化 → control(close, workspace, instanceId) **恰好一次**
```

- 请求只由事件处理器发起：列表在菜单打开的处理器里发，打开/关闭在用户手势与生命周期释放里发。
  没有“挂载即请求”的 effect，因此不会因为重渲染重复列举或重复打开。
- `open` 与 `close` 都是不可重试的调用：失败只给中性文案，不自动重发，也不替换目标。

## 精确目标身份

- `workspace` 只由调用处的工作区事实拼装：`workspacePath` 必填，`workspaceIdentity` 有值才带上，
  `remoteSessionId` 只可能出现在远端工作区——因此**远端会话与远端身份直接判为不支持**：不拼 target、不发请求、
  不渲染入口。与 Host 侧 `nativePluginAttachment` 的 `unsupported-scope` 判定同源。
- `listWithNavigation` 与旧 `list` 的 target 都只有 `{ kind, workspace }`；`open` 追加 `pluginId` 与 `contributionId`（都取自该列表条目）；
  `close` 只有 `{ kind, workspace, instanceId }`，`instanceId` 只来自 `open` 回执。工作区、插件、贡献与实例之间
  不做任何跨条目的拼接。
- `open` 回执的 `pluginId` / `contributionId` 必须与本次请求一致，否则不渲染，并按同一句柄释放一次。

## 隔离帧来源

- `origin` 只来自 `IPlatformService.resolveNativePluginPageOrigin()`：桌面是 Main 按窗口 `webContents.id` 指派的
  `picode-native-page://window-<id>`，配对手机是同一配对控制器管理的独立 HTTP(S) origin。客户端不从插件声明、
  资源 URL、`Referer` 或任何其它输入派生 origin，也不接受调用方传入的 origin。
- 文档 URL 固定形状，不额外加查询串或片段：

  ```text
  <origin>/page/<generation>/<instanceId>/<token>/<entry>
  ```

  `generation` 是 1..999999999 的十进制整数；`instanceId`、`token`、`entry` 逐段 `encodeURIComponent`，`entry`
  保留 `/` 分隔但每段都必须非空、非 `.`/`..`、不含反斜杠、NUL 或控制字符；`token` 必须是 43 字符 base64url。
  任一段不合格即视为无可用帧来源，不尝试修补。
- 允许的帧 scheme 固定为 `https`、`http` 与桌面私有 `picode-native-page`；`origin` 仍必须通过既有
  `resolveNativePluginPageFrameSource`（与宿主应用不同源、URL 与 origin 同源、CSP 未放宽）后才挂载。
- CSP 由本模块的严格生成器产出，不信任宿主自报值：`default-src 'none'`、只放行帧自身 origin 的脚本与样式、
  `connect-src` / `frame-src` / `worker-src` / `object-src` 全为 `'none'`、`frame-ancestors` 只含宿主应用的
  frame 祖先。
- `frame-ancestors` 的宿主祖先只有两种合法来源：`http:`/`https:` 应用取精确 origin；**打包 Electron 只有
  `location.protocol === "file:"` 时取 `file:`**。`"null"` 或其它不透明应用 origin 一律判为不可用，
  不用 `*`、`'none'` 或不猜的 origin 兜底。
- `file:` 祖先只在这条路径上产生，函数签名要求调用方显式传入“应用位置”，因此不会因为某个页面或插件的值
  意外放宽；桌面私有 scheme 与配对 HTTP(S) origin 走的都是精确 origin 分支。

## 关闭与释放

- 以下四条路径共用同一个幂等释放：
  1. 用户点视图内的关闭按钮；
  2. 页面自报 `close`（`NativePluginPageFrame` 先关闭通道，再回调宿主）；
  3. 视图卸载（切换工作区、组件被移除）；
  4. 作用域变化导致在途 `open` 变为迟到结果。
- 每个句柄恰好 `control(close)` 一次：释放用捕获的 `services`、`workspace` 与 `instanceId`，不重算作用域，
  因此即使当前工作区已经切换，也释放最初打开它的那个实例。释放不重试、不等待、失败只留诊断日志。
- 页面自报 `close` 之后同实例的迟到帧已由通道按 `channel-closed` 丢弃（既有行为），不会再触发第二次释放。

## 迟到结果与切换

- 每次 `list` / `open` 都取一个递增序号，并捕获当时的“作用域身份”：`workspaceIdentity?.trim() || workspacePath`、
  `remoteSessionId`、连接端口实例标识（`services` 对象身份）与工作区路径。回执到达时若序号已过期或作用域身份
  已变化，结果一律丢弃。
- 组件卸载时同时失效列表和打开请求。若 origin 尚未返回，不再发出旧 `open`；若 Host 已收到 `open` 并随后返回句柄，使用原端口释放一次，不重新挂载页面。
- 作用域变化、连接换代（桌面 Host 重连 / 配对手机重新附着）都会推进端口标识，因此旧端口的结果不会渲染到
  新连接上；本视图不做增量回放，也不重放已发出的请求。

## 用户反馈（中性）

- 入口不可用（没有页面服务、平台不提供隔离 origin、远端工作区）时**不渲染入口**，不显示半可用按钮。
- 旧列表回退仍失败时，菜单内一行中性说明（“插件页面暂时不可用”），不显示错误码、不再重试。
- 打开失败、回执目标不一致、无可用帧来源：菜单内一行中性说明（“无法打开该插件页面”），不留下空视图。
- 帧级不可用（宿主没有交付可校验的隔离文档）继续用既有 `pluginUi.page.unavailable` 诊断块，附原因码。

## 界面与可达性

- 入口是一个图标按钮 + 下拉菜单，复用 `components/ui/button` 与 `components/ui/dropdown-menu`；与工作区头其它
  图标按钮同一尺寸与 `no-drag` 区域，窄屏（配对手机）保留该入口，不隐藏在 `simplifyForNarrowRemote` 分支里。
- 全内容视图是覆盖视口的独立表面（`fixed inset-0`，`role="dialog"`、`aria-modal`、标题可读），沿用既有
  “内嵌网页全屏视图”的做法：不进入宿主 DOM 结构、不使用同源文档；`Esc` 与关闭按钮走同一条释放路径。
- 文案全部经 `intl`；图标按钮都有 `aria-label`；菜单条目显示宿主给的标题与插件 ID，客户端不自造名称。
- 打字约束遵循 `DESIGN.md`（只用 `text-ui-*`），不新增字号体系。

## 验收

单测（`npx vitest run` 指定文件）：

- `domain/pageUrl.test.ts`：URL 形状与逐段编码（`..`、绝对路径、反斜杠、控制字符、超长、错误令牌、非法代次、
  带路径或凭据的 origin 全部拒绝）；`file:` 祖先只在 `location.protocol === "file:"` 时产生，`"null"`/opaque
  origin 与普通 http(s) 都不产生；生成帧来源后 CSP 通过严格校验。
- `domain/csp.test.ts`（扩展）：`file:` 祖先可生成也可校验；`'none'`、`*`、其它未声明 origin 继续被拒。
- `domain/launchTarget.test.ts`：本地/远端工作区的 target 形状；作用域身份与端口标识；请求序号失效。
- `components/NativePluginPageView.test.tsx`：全内容视图标记（`role="dialog"`、关闭按钮、iframe、
  `sandbox="allow-scripts"`、精确 `src`），页面自报 `close` 与 UI 关闭都只回调一次。
- `components/NativePluginPageLauncher.test.tsx`：没有服务/平台能力/远端工作区时不渲染入口；有贡献时渲染入口。

隔离帧回归入口为 `node packages/ui/test/native-plugin-page-browser.mjs`。实际产品的安装、桌面和配对 Web 导航见
[ZIP 独立页验收记录](../../openspec/changes/add-native-plugin-platform/app-page-acceptance.md)。

## 支持范围

- 桌面与配对 LAN Web 都已接入隔离交付，HTTP(S) relay 与远端工作区未接入。
- 菜单只显示宿主实际列出的页面，以及指向同一次列表中同插件页面的导航投影。列表每次打开菜单时重取，不订阅、不跨端缓存；插件启停或撤权后的列表变化在重新打开菜单时可见。