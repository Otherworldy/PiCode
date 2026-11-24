# PiCode 原生插件页面资源交付

## 产品边界

- 本期只交付 Host 侧可复用的页面资源解析器：`apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-assets.ts`。不实现 Electron scheme、配对 HTTP 端口、页面加载器或 UI。
- 隔离页面的文档、脚本与样式只能经宿主从当前绑定的不可变安装副本读取。解析器不提供目录列表、任意文件读取、写入、重命名、范围请求或文件监听。
- 桌面专用方案与配对手机独立端口后续都必须调用同一解析器；传输层只负责认证、URL 映射和响应头，不自行拼路径、不自行读盘、不扩大资源范围。
- 设计依据见 `openspec/changes/add-native-plugin-platform/design.md` 第 5 节。

## 输入与输出

```text
NativePluginRuntimeAuthority（附件 + 绑定 + 作用域 + 当前装配代次）
  → NativePluginPageAssetResolver.read({ binding, contributionId, relativePath, scope?, signal? })
  → 路径与内容类型判定（不读盘）
  → 当前代次核对
  → runtime.readAsset：授权复核 → 不可变副本读取 → 授权复核
  → 交付前再核对绑定、附件与代次 → 字节预算与内容签名
  → { bytes, contentType, contentLength }
```

- `binding` 只能由 Host 装配阶段签发；插件页面、插件子进程和远端请求都不能自报 `pluginId`、工作区、会话、附件或安装目录。
- 解析器不解析 URL，也不接收页面自报的令牌或页面实例 ID：传输层先用实例令牌定位 Host 持有的绑定，再把绑定交给解析器。跨插件、跨贡献或跨附件的绑定不能互相读取资源。
- `contributionId` 必须对应清单里声明的 `kind: "ui"` 页面贡献；只有该贡献声明的页面入口及其所在目录属于可交付范围。
- `relativePath` 是已经过 URL 解码的包内相对路径；解析器仍会重新归一化，不信任传输层。
- `scope` 是可选的请求选择器：给出时必须与绑定作用域逐字段一致，缺省字段不会按绑定回填。

## 路径与内容类型

- 路径先经既有 `normalizePluginAssetPath` 归一：只接受 `/` 分隔、留在包内的相对路径；绝对路径、盘符路径、`..`、NUL、空路径一律拒绝。
- 归一后的路径不得超过 512 个字符，且不得包含查询串、片段或控制字符。
- 内容类型由最后一个路径段的扩展名决定，只接受下表；无扩展名、未知扩展名和大小写变体以外的别名都拒绝。

| 扩展名           | `contentType`                     |
| ---------------- | --------------------------------- |
| `.html` / `.htm` | `text/html; charset=utf-8`        |
| `.js` / `.mjs`   | `text/javascript; charset=utf-8`  |
| `.css`           | `text/css; charset=utf-8`         |
| `.json`          | `application/json; charset=utf-8` |
| `.svg`           | `image/svg+xml`                   |
| `.png`           | `image/png`                       |
| `.jpg` / `.jpeg` | `image/jpeg`                      |
| `.gif`           | `image/gif`                       |
| `.webp`          | `image/webp`                      |
| `.woff`          | `font/woff`                       |
| `.woff2`         | `font/woff2`                      |
| `.wasm`          | `application/wasm`                |

- 文本类型必须是合法 UTF-8 且不含 NUL；HTML 必须以 `<` 开头，JSON 必须可解析，SVG 必须是 `<svg`、`<?xml`、`<!doctype svg` 或注释开头。
- 二进制类型核对文件签名：PNG、JPEG、GIF、WebP、WOFF、WOFF2、Wasm。扩展名与内容签名不一致时拒绝，不能靠扩展名把任意字节交给页面。

## 限额与统一拒绝

- 单次响应默认最多 4 MiB；调用方只能收紧，不能放宽。解析器和安装视图都执行该请求预算。快照条目已超限时不读盘；读取阶段只读快照字节数加一个哨兵字节，拒绝读盘中增长或被改写的内容。路径长度上限 512 个字符固定。
- 单次交付超限、请求取消和未证实副本变化的瞬时 I/O 错误不退休共享副本。复用热副本仍须核对取得请求的安装树预算；预算不足只拒绝本次取得。
- 除调用方主动取消（保留 `AbortError`）外，所有失败都返回同一个结构化错误：`code: "plugin_page_asset_denied"`，固定文案，不携带相对路径、插件 ID、安装目录、代次或底层错误。
- 统一拒绝覆盖：未知/未声明的贡献、越界路径、包内未知资源、错误内容类型、内容签名不符、超限、绑定未签发、附件换代、作用域不匹配、撤权、重装、会话重载与安装副本失效。
- 资源范围以 SDK 按扩展点声明的渲染器集合协商后的页面入口为准。主声明可用且为原生渲染时，不允许读取未选中的页面降级项。成功匹配资源范围不等于产品已开放该扩展点；附件实例仍单独验证可用性与授权。
- 解析器不区分「不存在」与「无权」给调用方；诊断信息只能由 Host 内部日志记录，不能进入响应。

## 复核与失效

- 读取前核对 `generationSnapshotForBinding(binding)` 的 `viewId`、`installIdentity` 与 `installDigest` 和绑定一致；不一致直接拒绝。
- 读取经 `NativePluginRuntimeAuthority.readAsset`：它先复核绑定与作用域，再从绑定时捕获的私有安装副本读取，交付前再复核一次。解析器随后再次调用 `verifyBinding` 并核对代次快照，覆盖读取期间发生的撤权、附件 detach/重连、owner 租约换代与重新装配。
- 解码和内容签名在交付前检查；字节预算在读盘前和交付前检查。失败不返回部分内容。
- 已捕获副本不随安装树就地改写而改变；同版本重导入、撤权、卸载或会话重载使旧绑定失效，旧 URL 即使仍在客户端也不再交付。
- 响应头（`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、CSP）属于传输层，但必须由调用方按设计第 5 节设置；解析器只返回类型、长度与字节。

## 页面实例（Host）

- 已认证本机附件才可列出、打开或关闭 `app.page` 实例。Host 用附件 ID、连接代次和工作区身份找到装配，按当前清单与 `app.client.read` 授权签发绑定，不接受插件自报授权。
- 资源读取只接受 Host 为该实例随机签发的令牌；再按绑定检查安装代次、包内页面范围和字节限额。关闭或附件换代使旧令牌失效，撤权或重装后不交付在途字节。
- CLI 持有绑定和实例，不生成 URL、不提供 HTTP 服务、不启动 runner 或 MCP。窗口 Host 通过私有 stdio `nativePlugin/page` 转发列表、打开、关闭；控制帧携带该端口签发的连接和代次。资源请求在同一私有方法上只传实例 ID、令牌和包内相对路径，成功回包包含类型、长度和有界 base64。资源读独立于普通命令队列，关闭可立即作废在途交付；并发读超过上限时直接拒绝。专用桌面 scheme 与配对 Web 资源端口另行接入。
- 窗口 Host 的控制入口只接受严格的 `list/open/close` 及工作区目标。`list/open` 复用该端口的附件登记；`close` 和独立的内部资源入口只查已登记的工作区 owner，不登记附件，不发起运行时启动。后者由宿主交付路由提供工作区，不从 URL 提取身份。
- 窗口 Host 不缓存资源或安装代次。CLI 始终是实例、绑定与授权的唯一所有者；端口关闭或实际 CLI owner 变化后，Host 不交付在途的旧回执。格式错误、远端目标、缺失 owner 与私有协议失败均向调用方报告页面不可用，不透传底层载荷。
- 应用客户端只在已配置交付入口的本机窗口连接上取得页面控制代理。代理严格校验 `list/open/close` 入参和对应结果，不提供资源读取，也不在未配置的连接上探测页面频道。交付地址通过平台接口发现：桌面 Main 的窗口启动参数只给该窗口的专用 scheme origin；配对手机以同源认证请求获得当前监听器的公开 origin，不发送或接收实例令牌。不可用时 UI 不打开实例；普通 Web 与远程工作区不探测。
- 窗口 Host 只记录有界的交付路由：打开成功后，把 CLI 实例 ID、绑定代次与签发端口关联。资源入口必须匹配交付类型（桌面或配对手机）、实例、代次与令牌，且始终使用打开时的工作区。配对请求还必须匹配 Main 当前手机连接的附件 ID；这个 ID 不进 URL，Main 在回复前再次确认连接未换代。`close` 先摘除路由再转发；端口断开摘除该端口全部路由；两种情况均在资源回执到达后再次复核。新实例替换同端口、同工作区、同贡献的旧路由；没有路由的请求不得枚举其他 CLI。

```text
已认证端口 → 附件登记 → 同一工作区 CLI → 页面实例
独立资源入口 → 已登记工作区 owner → 实例令牌校验 → 安装副本 → 交付前复核
关闭或换代 → 丢弃旧回执（桌面与配对 Web 均不重放）
```

## 已知缺口

- 本期不含 HTTP Range、条件请求、目录索引、重定向或缓存失效列表；这些都不能扩大可交付资源集合。

## 验收

- 真实安装记录、真实授权库存与真实私有安装视图下，声明页面的 HTML/JS/CSS/JSON/SVG/PNG/WOFF2/Wasm 可按类型交付，安装树就地改写不影响已捕获副本。
- 越界路径、绝对/盘符路径、NUL、查询串、片段、超长路径、未知扩展名、包外资源、未声明贡献、错误作用域、伪造绑定、跨贡献/跨附件绑定、撤权、重装、附件换代与内容伪装全部返回同一拒绝码。
- 读取完成后才发生的附件 detach 或代次变化不会交付在途字节；主动取消保留 `AbortError`。
- 测试：`pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-assets.test.ts`。
