# PiCode 原生插件页面：桌面 Main 交付

## 产品边界

- 本切片只交付桌面 Main 的一段协议处理器与一次性的 Host 资源通道：`packages/desktop/src/main/nativePluginPageProtocol.ts`。Host 侧路由、页面实例与授权（`nativePluginPageRoutes.ts`、`native-plugin-page.ts`）、共享协议与 UI 页面加载器由各自所有者维护，不在本文件范围内。
- Main 不解析安装包、不读插件文件、不缓存字节、不判定贡献或授权。它只做三件事：按 URL 选出唯一窗口、经该窗口的 Host 子进程取一次有界字节、给响应加固定安全头。
- 不新增 MCP 依赖，不引入与页面交付无关的 IPC、shell 或文件系统能力。本切片不含 HTTP Range、条件请求、目录索引、重定向或缓存清单。

## URL 形态

```text
picode-native-page://window-<webContentsId>/page/<generation>/<instanceId>/<token>/<relativePath>
```

- scheme 固定 `picode-native-page`。参考形态在外层文档里写作 `picode-native-page://page/page/<generation>/…`，其中 `page` 是占位 host；Main 只注册 scheme，不交付该 host（见「统一拒绝」）。
- 权威路由选择子是宿主窗口的 `webContents.id`，写成 `window-<id>` 子域。Main 不接受 `page`、`local`、空 host 或任何其它 host，也不按焦点窗口、发送方帧或 `Referer` 反推窗口。
- `<generation>` 是正整数十进制串（无前导零，最长 9 位），与 Host 打开的页面实例代次逐位相等。`<instanceId>`、`<token>`、`<relativePath>` 由共享 `zcodeNativePluginPageReadSchema` 校验（令牌为 43 字符 base64url，相对路径 ≤ 512 字符）。
- `<relativePath>` 可含多级目录，但每一段都必须非空、非 `.`/`..`、不含 `/`、`\`、NUL 或控制字符；百分号编码逐段解码一次后校验，不二次解码。
- 查询串、片段、用户名、密码、端口一旦出现即拒绝；URL 里不携带工作区路径、插件目录、配对 cookie 或任何可用于宿主 RPC 的凭据。

## 交付协议

```text
renderer iframe src = picode-native-page://window-<wcId>/page/<gen>/<instance>/<token>/<entry>
  → Main：GET、无 Range、URL 合法、窗口 URL 可得、该 wcId 有 Host 子进程
  → 新建 MessageChannelMain，postMessage(NativePluginPageResourceRequest, [port2]) 一次性交出
  → Host 按 delivery=desktop + generation + 实例令牌 + 包内相对路径复核并读包
  → port1 收到 {status:'resource'} 或 null（Host 只回一帧，随后关闭端口）
  → Main 复核同一 wcId 仍是同一个子进程、窗口 URL 未变
  → 200 + 字节 + 固定安全头；否则统一 404
```

- Main 发给 Host 的消息体固定为 `{ type: HostMessageTypes.NativePluginPageResourceRequest, delivery: "desktop", generation, request: { kind: "read", instanceId, token, relativePath } }`，第二参数传 `[port2]`。不接受其它 `request.kind`，也不把 URL 原文透传。
- 端口只用一次：收到一帧（成功或 `null`）即结算并关闭；Host 断开、端口关闭、超时都按失败处理，Main 不重试。
- `await` 之后必须复核 `windowHostProcessMap.get(wcId)` 与请求发起时是同一个子进程对象，且该窗口的 app URL 未变。子进程被替换、窗口关闭或导航换代后即使字节已到手也丢弃，与 Host「旧代次不交付」的语义对齐。
- 单窗口并发在途资源请求有上限（缺省 6）：超限直接拒绝，不排队、不等待。单请求有超时（缺省 20 s，覆盖 Host 侧 15 s 的 CLI 预算）；结算、超时、异常都在 `finally` 里释放计数并关闭本地端口，不残留监听器或定时器。
- 不记录完整 URL：诊断只用固定原因码与 `webContents.id`，不写令牌、实例 ID 或包内路径。

## 响应头与 CSP

成功响应固定头：

| 头                            | 值                                                       |
| ----------------------------- | -------------------------------------------------------- |
| `Content-Type`                | Host 返回并经共享 schema 校验的类型，Main 不再猜扩展名   |
| `Content-Length`              | 解码后字节长度（必须等于 Host 声明的 `contentLength`）   |
| `Cache-Control`               | `no-store`                                               |
| `X-Content-Type-Options`      | `nosniff`                                                |
| `Referrer-Policy`             | `no-referrer`                                            |
| `Access-Control-Allow-Origin` | `null`（只允许不透明沙箱页在持有实例令牌时加载包内模块） |
| `Content-Security-Policy`     | 见下                                                     |

CSP 缺省按包内资源最小化：

```text
default-src 'none'; script-src 'self' <资源 origin>; style-src 'self' <资源 origin>;
img-src 'self' <资源 origin> data:; font-src 'self' <资源 origin> data:;
media-src 'self' <资源 origin> data:; connect-src 'none'; frame-src 'none'; child-src 'none';
worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';
frame-ancestors <宿主窗口 origin>
```

- 不允许内联脚本或样式，也不允许 `fetch` 等连接。包内模块和样式仅允许从实际隔离 origin 加载；声明 origin 不替代每次读取时的实例授权。桌面这一侧的 `<资源 origin>` 就是 `picode-native-page://window-<wcId>`：`<iframe sandbox>` 不带 `allow-same-origin`，页面文档因此是不透明 origin，`'self'` 匹配不到自己的脚本，必须显式给出该隔离 origin，同时由 `corsEnabled` 让模块请求按 CORS 处理；响应的 `Access-Control-Allow-Origin: null` 只服务这一条路径。
- `frame-ancestors` 由**该窗口当前的 app URL**推导，不接受缺省或通配：`http:`/`https:` 时取精确 origin（含端口，拒绝带 userinfo 的 URL）；`file:` 时取 `file:`。窗口尚未导航、URL 为空、`about:blank`、`devtools:` 等一律拒绝交付。

## 统一拒绝

- 方法非 `GET`、带 `Range` 头、URL 不匹配上述形态（含 `page` 等占位 host）、`search`/`hash`/凭据/端口出现、路径段不安全、令牌或路径不合 schema、窗口不存在、窗口 app URL 不可用或不可安全推导、该 `wcId` 无 Host 子进程、并发超限、超时、Host 回 `null`、回包不合 schema、字节长度不符、子进程或窗口已换代：全部返回同一个 `404`。
- `404` 不带正文，也不区分拒绝原因；同样带 `Cache-Control: no-store`、`nosniff`、`no-referrer`、`Access-Control-Allow-Origin: null` 与 `default-src 'none'; frame-ancestors 'none'`，避免失败结果被缓存或被嵌入。
- scheme 只在既有的单次 `registerSchemesAsPrivileged` 调用里追加一项：`{ scheme: 'picode-native-page', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }`。不加 `bypassCSP`、`allowServiceWorkers`、`stream`、`codeCache`，也不放开任何 Chromium 权限。

## 验收

- URL 解析：合法形态可还原出 `(webContentsId, generation, instanceId, token, relativePath)`；占位 host、非法代次、缺段、空段、`..`、`%2e%2e`、查询串、片段、端口、凭据、错误令牌全部拒绝。
- 交付：真实 `windowHostProcessMap` 查表、一次性端口、Host 回包解码、`Content-Type` 取自 Host、固定头与 `frame-ancestors` 按窗口 URL 推导（dev 精确 HTTP(S) origin / 打包 `file:`）。
- 拒绝面：非 GET、带 `Range`、窗口缺失、URL 不可用、Host 缺失、Host 回 `null`、回包畸形、超时、并发超限、`await` 期间子进程替换与窗口换代，均为统一 `404`；在途计数在结算后释放。
- 测试：`npx vitest run packages/desktop/src/main/nativePluginPageProtocol.test.ts`。
- 未覆盖：真实 iframe 加载、`file:` 祖先的 `frame-ancestors` 实测与页面 bridge 由 UI 侧与 E2E 承担（见「已知风险」）。

## 已知风险

- Chromium 对 `file:` 文档按不透明 origin 序列化，`frame-ancestors file:` 是否在实际打包窗口里放行需要 E2E 实测；若被拒，需由页面加载器切片决定是否改为不带 `frame-ancestors` 的 file 分支，本切片不预先放宽。
- `webContents.id` 会随窗口销毁复用风险（Electron 保证单调递增不复用），因此子进程对象同一性复核是必要的第二道闸。
- 超时上限固定 20 s：CLI 侧在极端慢盘下可能超时，届时表现为统一 404 而不是部分内容，符合「不返回半成品」的既有约定。
