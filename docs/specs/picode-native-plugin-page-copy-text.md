# 原生插件隔离页 copy-text 端点：受信手势、授权复核与同步剪贴板写入

## 目的

OpenSpec `add-native-plugin-platform` 4.6 要求「接入受控资源打开、复制及文件选择」。共享契约
（[受控平台意图](picode-native-plugin-client-platform-intents.md)）与客户端执行端口已经把 `copy-text` 描述成
「Host 解析后的有界文本 + 客户端设备剪贴板」，文件选择则已接到隔离 `app.page` 的唯一入口
（[隔离页 select-file 端点](picode-native-plugin-page-select-file.md)）。缺的是**复制文本的同一入口**：页面怎么提出
一次复制、宿主凭什么确认「这是用户刚点的」、文本凭什么在浏览器允许的时机真正写进剪贴板。

本条只交付**隔离页复制文本这一段**，不新建身份、授权或第二套传输：

| 文件                                                                                     | 职责                                                                |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `packages/shared/src/picode-protocol/native-plugin-page.ts`                              | `open` 回执的 `scopedPlatformIntents` 追加可选的 `"copy-text"`      |
| `apps/picode-cli/packages/plugin-sdk/src/native-ui/catalog.ts`                           | 发布 `platform.copy-text`（`app` 作用域）                         |
| `apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-instances.ts` | 只在「该贡献自己声明 + 目录可用 + 逐目标已授予」时投影该意图        |
| `packages/ui/src/native-plugin-page/contract.copyText.ts`                                | 复制请求/结果帧形状、执行器与通道控制面类型                         |
| `packages/ui/src/native-plugin-page/contract.page.ts`                                    | 入站类型增加 `copyTextRequest`（信封不变）                          |
| `packages/ui/src/native-plugin-page/domain/channel.ts`                                   | 受理（仅 `requestId` + 有界文本）、单实例待处理、结果帧构造         |
| `packages/ui/src/native-plugin-page/domain/copyText.ts`                                  | 手势闸门、待处理复核、同步写入的执行顺序与结算                      |
| `packages/ui/src/native-plugin-page/components/NativePluginPageCopyTextPrompt.tsx`       | 宿主自己的确认/取消按钮与文本预览（展示组件）                       |
| `packages/ui/src/native-plugin-page/components/nativePluginPageCopyTextExecutor.ts`      | 可用性探测（安全上下文）＋延迟表示 `write` 执行器＋复核端口         |
| `packages/ui/src/native-plugin-page/components/NativePluginPageFrame.tsx`                | 受理请求、授权复核、渲染确认条、手势后投递结果帧                    |
| `packages/ui/src/native-plugin-page/components/useNativePluginPageCopyText.ts`           | 专用端口、待处理项、授权复核与一次性结算的状态机                    |
| `packages/ui/src/native-plugin-page/components/NativePluginPageLauncher.tsx`             | 产品入口：按 `open` 投影注入执行器与复核端口                        |
| `packages/shared/src/picode-protocol/native-plugin-page.ts`                              | `nativePlugin/page` 追加只读控制操作 `recheckCopyText`              |
| `apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-instances.ts` | `recheckCopyText()`：复用实例、绑定、授权与安装代次的同一份复核     |
| `packages/desktop/src/host/nativePluginPageRoutes.ts`                                    | 只放行本窗口登记过的同一工作区页面实例                              |

文本上限、稳定结果码与「意图 × 客户端 → 设备」表仍只有一份：全部来自 `@picode/shared` 的
`plugin-scoped-platform-intents`（`PLUGIN_SCOPED_PLATFORM_CLIPBOARD_MAX_CHARS`、`pluginScopedPlatformIntentResultSchema`）。
剪贴板端口类型与 `navigator.clipboard` 探测复用客户端适配层（`PluginScopedPlatformClipboardPort`、
`resolveNavigatorClipboard`），不另写一份。

## 为什么用延迟表示的 `clipboard.write()`，以及为什么写前还要复核一次

`run()` 在写剪贴板前先 `await consumeUserGesture()`，随后才 `await clipboard.writeText(text)`。浏览器只允许在
**用户激活的任务**里开始剪贴板写入，把写入推迟到一次异步往返之后就会让 `writeText` 落到激活已经结束的时机
（Safari 直接拒绝，Chromium 只是靠瞬态激活的时限侥幸通过）。

但「在点击任务里同步写完」只是把写入固定到点击那一刻，它同时把**授权复核固定在显示确认条之前**：确认条一旦
渲染，撤权、换代与连接失效都可能发生在用户点击之前，而 `writeText` 会照旧把文本写进剪贴板。这两条约束只能用
延迟表示同时满足：`Clipboard.prototype.write` 接受 `ClipboardItem`，每个表示是 `Promise<Blob|DOMString>`
（[W3C Clipboard API](https://www.w3.org/TR/clipboard-apis/#dom-clipboard-write)），调用本身必须在用户激活里发生，
表示可以在之后才结算（[WebKit Async Clipboard API](https://webkit.org/blog/10855/async-clipboard-api/)）。于是
「开始写入」与「交付字节」被拆开：前者同步发生在受信点击任务里，后者等第二次活体复核。

```text
受信点击（React onClick，event.nativeEvent.isTrusted === true）
  → 同步：内存里已有本次文本 + 已受理的 requestId
  → 同步：clipboard.write([new ClipboardItem({"text/plain": representation})])   ← 与点击同一个任务，没有 await
  → 表示 promise：再问一次同一实例的 authorize()（同一条只读复核 RPC）+ isCurrent()
       ├─ 仍授权且仍是当前项 → 解析为 Blob("text/plain", 文本)
       └─ 撤权 / 换代 / 实例或文档失效 → reject（平台拿不到任何表示，剪贴板不写入）
  → 异步：只等待 write() 自己的 promise 结算
  → 结算：completed / rejected(intent-unsupported) / failed(clipboard-write-failed)
```

领域辅助函数 `runNativePluginPageCopyText` 因此**不是** `async`：它在返回 promise 之前就同步调用执行器，测试可以
在还没有 `await` 的时候断言 `write` 已经被调用。执行器同样承诺「先同步开始写、再等表示与写入结算」。

两种失败必须分开：表示 promise 被拒（撤权、换代、实例/文档失效）说明**意图不再成立**，结算
`rejected` / `intent-unsupported`；`write()` 因权限、焦点、平台编码等原因失败才是
`failed` / `clipboard-write-failed`。W3C 算法规定表示被拒时 `write()` 同样以 `NotAllowedError` 失败，因此不能按
错误类型区分：执行器在拒绝表示之前置一个本地标记，`write()` 失败时只看这个标记。

## 页面帧协议（`picode-native-plugin-page` v1 追加）

信封与既有 `ready` / `resize` / `close` / `selectFileRequest` 完全一致：`{protocol, version, channel, instanceId}`
必须逐项等于本实例的值，`event.source` 必须是本次 iframe 窗口，`event.origin` 必须是 `"null"`。追加两种帧：

| 方向        | 类型              | 载荷                  | 约束                                                                                                                                            |
| ----------- | ----------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 页面 → 宿主 | `copyTextRequest` | `{requestId, text}`   | 七个键精确匹配；`requestId` 匹配 `^[A-Za-z0-9_-]{1,64}$`；`text` 长度 1..`PLUGIN_SCOPED_PLATFORM_CLIPBOARD_MAX_CHARS`；无设备、来源、目标或身份 |
| 宿主 → 页面 | `copyTextResult`  | `{requestId, result}` | `result` 必须是共享 `copy-text` 回执（`completed` / `rejected` / `failed` / `unavailable`），没有 `detail` 与任何路径                           |

- 与 `select-file` 共用「首个有效 `ready` 之后受理 + 同一实例同时一条待处理」的通道语义，但**各有一份待处理项**：
  复制请求不会顶掉在途的选择请求，反之亦然。第二条同类型请求仍按 `request-pending` 拒绝。
- 每条 `copyTextRequest` 恰好转交一个 `MessagePort`；宿主只在该端口回传结果并关闭它。iframe 导航会复用窗口代理，
  专用端口把结果绑定到发起请求的文档；通道关闭、后续文档加载或实例卸载时释放端口与待处理项。
- 文本只走请求帧（插件自己的内容，长度有界）；结果帧永远不带文本、`detail` 或客户端诊断。

## 授权：投影与显示确认条前的复核

复制文本是客户端设备动作，与目标工作区无关，因此 `platform.copy-text` 是 `app` 作用域的读授权：
`app.page` 贡献的声明作用域与它一致，不需要 `platform.select-file` 那条例外。`open` 回执只有在同一条贡献同时满足
三件事时才投影 `"copy-text"`：

1. 这条 `app.page` 贡献自己的 `capabilities` 声明了 `platform.copy-text`（别的贡献声明不算）；
2. 公开目录里该能力 `supported: true`；
3. 按该附件签发一次 `app` 作用域的目标绑定并通过复核后立即归还（逐目标已授予，撤权/重装/换代即失败）。

客户端还有第二道闸门：**显示确认条之前**必须调用注入的 `authorize()` 活体复核。投影只是打开那一刻的事实，
撤权、换代与连接失效都可能发生在请求到达之前；`authorize()` 返回 `false` 或抛错时立刻结算
`rejected` / `intent-unsupported`，不渲染任何确认条，也不写剪贴板。

这道复核**不是**最后一道：确认条显示后、用户点击前同样可能撤权或换代，所以点击写入时还要用同一个
`authorize()` 再问一次，并把结论作为表示 promise 的前置条件（见上文与「待确认条的失效」）。两道闸门之间没有
缓存，也不新增第二份授权判定。

`authorize()` 的产品实现是一条**只读控制操作**（下节），不是新帧、新连接或第二份授权表：它走与 `open`/`close`
同一条 `nativePlugin/page` 控制面、同一附件与工作区，只回答「这个页面实例此刻是否仍然授权复制」。

```text
页面 copyTextRequest {requestId, text}
  → 通道受理（ready + 无同类型待处理 + 文本有界）→ 绑定专用端口
  → 没有注入执行器（未宣告 / 非安全上下文）→ unavailable(clipboard-unavailable)，不渲染确认条
  → authorize()（活体复核，异步）
       ├─ 期间请求被结算/替换、通道关闭、文档替换 → 丢弃，不发帧
       ├─ false 或抛错 → rejected(intent-unsupported)
       └─ true → 渲染宿主确认条（含文本预览与取消）
  → 用户点击宿主的「复制」按钮（React onClick）
       ├─ event.nativeEvent.isTrusted !== true → 不写、不结算，待处理项保持
       └─ true → 同一点击任务里 clipboard.write([ClipboardItem])（没有 await）
            → 表示 promise：authorize() 再问一次 + isCurrent()
                 ├─ 仍授权且仍是当前项 → 交出 Blob(text/plain)
                 └─ 否则 reject → write() 失败且没有表示 → rejected(intent-unsupported)
            ├─ write() 解析 → completed
            └─ write() 拒绝且不是表示被拒 → failed(clipboard-write-failed)
  → isCurrent() 复核（通道、待处理项、文档）→ 经专用端口投递 copyTextResult
```

- 确认条是宿主自己的界面，页面无法伪造点击；脚本派发的点击（`isTrusted === false`）被静默忽略。
- 取消入口由宿主提供，回执 `rejected` / `gesture-missing`：共享契约没有 `copy-text` 的 `cancelled` 终态，取消等于
  「没有接纳到手势」，不是失败也不是成功。
- 结算一次性：结果帧构造成功即消费待处理项，重复结算不会发出第二帧。

## 可用性：只在安全上下文写剪贴板

客户端端口用 `navigator.clipboard.write([new ClipboardItem(...)])`：`resolveNavigatorDeferredClipboard` 保留
clipboard 接收者，每次写入自己构造 `ClipboardItem`，不接受调用方传进来的构造器。两项都是安全上下文 API，
且缺一不可，因此：

| 客户端                                        | `clipboard.write` + `ClipboardItem` | 结论                                                  |
| --------------------------------------------- | ----------------------------------- | ----------------------------------------------------- |
| 桌面（Electron `file:` 渲染进程）             | 有                                  | 可写；仍要注入 `authorize()` 才注入执行器             |
| 独立 Web（https 或 `localhost`）              | 有                                  | 可写（同上）                                          |
| 配对手机（LAN `http://<lan-ip>:<port>`）      | 无                                  | `unavailable` / `clipboard-unavailable`，不渲染确认条 |
| 只有 `writeText`、没有 `ClipboardItem` 的环境 | 无                                  | 同上（失败关闭，不退到 `writeText`）                  |
| 任何 `navigator.clipboard` 缺失的环境         | 无                                  | 同上                                                  |

能力探测是**失败关闭**：只要 `clipboard.write` 或 `ClipboardItem` 任一不可用，执行器就不注入，页面请求直接结算
`unavailable` / `clipboard-unavailable`，不渲染确认条，也不会换一条写入路径继续。LAN HTTP 控制端本来就没有
`navigator.clipboard`，因此行为与之前完全一致。

本条**不引入 `document.execCommand("copy")` 回退**，也不保留 `writeText` 回退：仓库当前没有维护中的
`document.execCommand("copy")` 实现（隐藏 textarea + 选区 + 命令），而 `writeText` 无法携带延迟表示，
用它就会把授权复核退回「只在显示确认条之前」的旧语义。没有可用 API 时如实报告不可用，比偷偷降级更容易被
用户理解。

## 旧页面/旧帧兼容

- 既有入站类型、`accept` 校验顺序、设置事件端口与 `hostSettingsEventAck` 判定不变；新增类型只增加一个受理分支。
- `scopedPlatformIntents` 是追加的可选值：旧 Host 不给字段、只给 `["select-file"]` 时旧客户端行为不变。
- `NativePluginPageFrame` 在没有 `copy-text` 执行器时 DOM 与既有输出一致（仍然只有 `allow-scripts`、`no-referrer`）。

## 状态所有者

| 状态                       | 所有者                                        | 说明                                        |
| -------------------------- | --------------------------------------------- | ------------------------------------------- |
| 实例、令牌、绑定、能力授权 | CLI / Host（既有所有者）                      | 本切片不新建表                              |
| 待处理 copy-text 请求      | `createNativePluginPageChannel`（每实例一个） | 只有 `requestId` 与有界文本，随通道关闭清空 |
| 确认条、点击手势与写入     | `NativePluginPageFrame`（宿主 UI）            | 不排队、不重试、不跨实例复用                |
| 授权复核（`authorize()`）  | 注入端口（产品入口 / 夹具）                   | 产品实现走 `recheckCopyText`，无缓存        |
| 活体复核结论（只读）       | CLI `NativePluginPageInstances`               | 每次请求重算，不落表、不缓存                |

## 活体复核 RPC（`nativePlugin/page` 的只读控制操作）

复核不新开通道：它就是页面控制面多出来的一个 `kind`，与 `open`/`close` 共用同一附件、同一工作区、同一条
已认证连接与同一个实例注册表。请求只有「哪个实例」，没有令牌、文本、路径、设备或第二份身份：

| 方向           | 形状                                                                          | 约束                                                   |
| -------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------ |
| 渲染进程       | `control({kind: "recheckCopyText", workspace, instanceId})`                   | 严格四键；工作区是本窗口打开该实例时冻结的那一份       |
| Main → CLI     | `{kind, workspace, instanceId, connectionAttachmentId, connectionGeneration}` | 连接身份由端口 facade 填，调用方没有可覆盖的位置       |
| CLI → 渲染进程 | `{status: "copyTextRecheck", authorized: boolean}`                            | 只有布尔结论；没有原因码、绑定、令牌、目录项或实例句柄 |

```text
页面 copyTextRequest → 宿主 accept()
  → authorize()（产品实现：buildNativePluginPageCopyTextAuthorizer）
       → services.nativePluginPageService.control({kind:"recheckCopyText", workspace, instanceId})
       → Main 窗口路由：本窗口登记过该实例 + 同一工作区 + 页面实例（非区块）
       → 该窗口 Host facade.requestPage()：只带附件 id 与连接代次，**不登记新附件**
       → CLI nativePlugin/page
            ├─ readOwner：认证附件 + 活动连接代次 + 工作区（既有入口）
            ├─ 实例仍属同一附件/工作区/连接代次、仍是页面实例、`isLive()`（展示绑定与安装代次）
            └─ copyTextIntents()：目录 available + 本贡献自己声明 + `app` 作用域临时绑定复核后立即归还
  → authorized === true → 渲染确认条；其余（含抛错、超时、协议拒绝）一律不授权
```

- **只读**：不签发实例令牌、不改实例、不排队、不消费任何配额、不登记或换代附件。唯一的写入是临时目标绑定的
  签发与归还，与 `open` 投影用的是同一份复核（`copyTextIntents`），所以「投影通过」与「复核通过」永远是同一套判据。
- **同一实例权威**：实例身份、安装代次与逐目标授予仍只有 CLI 一份。Main 只做本窗口路由（登记过、同工作区、
  页面实例），不缓存授权结论、不做第二次判定。
- **失败即不授权**：实例已关闭、附件/连接代次换代、工作区不符、被撤权、装配换代、目录未开放、协议形状不符、
  请求超时或抛错，全部收敛成 `authorized: false`；客户端没有第二条补救路径。

## 待确认条的失效

授权复核是异步的，点击与 `write()` 的**调用**又必须留在同一个用户激活任务里，所以失效判定分两层：
**复核结论只对「此刻仍是当前待处理项」的请求生效**（确认条），**字节只对「此刻仍授权且仍是当前项」的请求交付**
（表示）。

```text
accept() → authorize()（异步）
  ├─ 期间请求被释放、文档被替换、通道关闭 → 丢弃结论：不渲染确认条、不发帧、不写剪贴板
  ├─ authorized === false → 结算 rejected(intent-unsupported)，同样不渲染确认条
  └─ authorized === true 且仍是当前项 → 渲染确认条（`applyNativePluginPageCopyTextAuthorization`）
确认条已渲染 → 点击（同步开始 write）
  ├─ 第二次 authorize() === false 或抛错 → 表示 promise 拒绝 → write() 失败且无表示 → rejected(intent-unsupported)
  ├─ isCurrent() 为 false（通道/待处理项/文档） → 同上：表示 promise 拒绝，不发帧
  └─ 仍授权且仍是当前项 → 交出字节；write() 结算 completed 或 failed(clipboard-write-failed)
通道关闭、文档替换、实例卸载 → 释放端口与待处理项，确认条消失，不发帧
```

- 确认条一旦显示，点击就只在同一点击任务里同步**开始**写入，不再为「是否允许开始」等任何 RPC；但字节必须等
  第二次复核：撤权发生在确认条之后时，平台只会得到一个被拒的表示，剪贴板不变，页面收到
  `rejected` / `intent-unsupported` 而不是 `completed`。
- 第二次复核与第一次是**同一个** `authorize()`（同一条只读控制操作、同一实例），没有缓存、没有新表、没有定时器
  或订阅：它只在点击任务里发起，结论只用于本次表示。
- 交付前仍用 `isCurrent()` 复核通道、待处理项与文档，避免把旧文档的回执发到新文档。

## 验收

单测与类型检查（`vitest` 的 `@/` 别名只在包内生效，所以前两条要先切到包目录）：

```bash
(cd packages/ui && npx vitest run src/native-plugin-page)
(cd packages/shared && npx vitest run src/picode-protocol/native-plugin-page.test.ts)
(cd packages/desktop && npx vitest run src/host/nativePluginPageRoutes.test.ts)
pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-instances.test.ts
pnpm exec tsx --test apps/picode-cli/packages/plugin-sdk/src/native-ui/catalog.test.ts
pnpm exec tsx --test apps/picode-cli/packages/plugin-sdk/src/native-ui/parse.test.ts
pnpm typecheck
pnpm lint
```

隔离页的真实浏览器回归（Electron 渲染进程 + 两个本地 origin + 真实 `MessagePort` 与真实点击；
复制场景在 `packages/ui/test/native-plugin-page-browser/copy-text-scenario.mjs`）：

```bash
node packages/ui/test/native-plugin-page-browser.mjs
```

它覆盖的四个阶段：`copy-text recheck before the confirmation bar`（未授权不渲染确认条、不写、结果
`rejected`/`intent-unsupported`）、`copy-text trusted click`（预览可见 → 脚本点击无效 → 真实点击只写一次
→ 结果只经专用端口回到请求文档）、`copy-text revocation after the confirmation bar`（确认条显示后撤权 →
真实点击不产生任何表示、剪贴板不变、结果 `rejected`/`intent-unsupported`）、`copy-text without an executor`
（未宣告或非安全上下文 → `unavailable`/`clipboard-unavailable`）。

同一脚本里还有一段**真实引擎**探测：在 Electron 渲染进程里用真实 `ClipboardItem` 接受一个延迟
`Promise<Blob>`，确认 `types` / `getType` 拿到字节，并在窗口聚焦时尝试一次真实 `navigator.clipboard.write`。

覆盖项：

- 请求：只在 `ready` 后受理；只接受 `{requestId, text}`（多写 `device`/`source`/`target`/`path` 一律 `malformed`）；
  空文本与超上限文本按 `malformed` 拒绝且不占待处理项；第二条同类型请求 `request-pending`，选择请求不受影响。
- 结果：`requestId` 必须等于待处理项；只接受 `copy-text` 回执；带 `detail` 的结果被 schema 拒绝；成功即消费
  待处理项，第二次构造返回 `null`；`close()` 清空待处理项与端口。
- 手势与顺序：`trusted=false` 不调用执行器、不投递；`trusted=true` 时 `write` 在**返回 promise 之前**已被调用
  （测试在 `await` 之前断言 `write` 已发生）；`write` 同步抛错或平台拒绝按 `failed` / `clipboard-write-failed` 结算。
- 写入前复核：表示 promise 交付字节前再调用一次 `authorize()` 并复核 `isCurrent()`；授权或实例失效时表示被拒、
  平台拿不到任何表示，结果 `rejected` / `intent-unsupported`，与平台写入失败分开（不按错误类型区分）。
- 撤权时机：确认条显示**前**撤权 → 不渲染确认条、不调用 `write`；确认条显示**后**撤权 → 真实点击会同步
  开始 `write`，但表示 promise 被拒，剪贴板没有写入，结果 `rejected` / `intent-unsupported`。
- 授权：`authorize()` 之前不渲染确认条；返回 `false`/抛错 → `rejected` / `intent-unsupported` 且不写剪贴板；
  复核期间文档被替换或通道关闭时不投递。
- 可用性：`navigator.clipboard` 或 `ClipboardItem` 缺失（LAN HTTP、只有 `writeText` 的旧实现）时执行器不注入，
  请求结算 `unavailable` / `clipboard-unavailable`；有 `write` 但没有 `authorize()` 时同样不注入。
- 投影：目录 `supported:false` 时恒不投影；`supported:true` 但未授予时不投影；同一贡献声明且授予后投影
  `"copy-text"`；未声明该能力的贡献即使被授予也不投影；旧 `opened` 回执（无该字段）仍通过共享 schema。
- 复核 RPC：严格四键（多写 `token`/`text`/`hostId` 直接拒绝）；未打开过的实例、区块实例、关闭后的实例、
  换附件/连接代次/工作区的实例都回 `authorized:false`；目录 `supported:false` 时即使已授予也回 `false`；
  撤权与装配换代后同一实例回 `false`；全部成立才回 `true`，且调用不消耗实例额度、不改实例状态。
- 复核接线：执行器只在投影宣告、复核端口与安全上下文剪贴板都齐备时注入；控制面只发
  `{kind:"recheckCopyText", workspace, instanceId}`；任何非 `copyTextRecheck`/非 `authorized` 的回执（含抛错）
  都不授权。
- 失效：复核返回时请求已不是当前待处理项（被释放、文档替换、通道关闭）→ 不渲染确认条、不发帧；
  已渲染的确认条随通道关闭/文档替换/卸载消失，之后不再有任何写入。

## ZIP 验收

通过 Windows Electron 插件商店安装 `native-copy-text-probe` v1.0.2 无 MCP ZIP，并用同一窗口 Host 连接窄屏 Chrome 配对 Web。夹具位于 [native-copy-text](../../openspec/changes/add-native-plugin-platform/fixtures/native-copy-text/plugin.json)。

| 场景 | 实测结果 |
| --- | --- |
| Electron，已授予 | 确认条展示预览。脚本点击保留剪贴板原值。真实点击写入系统剪贴板，`completed` 只到达请求端口。 |
| Electron，取消确认 | `rejected` / `gesture-missing`，剪贴板保留原值。 |
| Electron，撤权后重开 | `unavailable` / `clipboard-unavailable`，剪贴板保留原值。 |
| 配对 LAN HTTP Web | 浏览器未公开剪贴板 API。回执为 `unavailable` / `clipboard-unavailable`。 |

确认条已显示时撤权、关闭及文档换代由真实浏览器回归和控制面测试覆盖。

搭配浏览器回归的观察点：`recheckCopyText` 在确认条出现前就已返回（确认条不会因为复核而出现两次）；确认条出现后
没有轮询、订阅或定时器，只有点击那一刻的第二次复核请求与同一个任务里的同步 `write`；关闭视图或换代文档后待处理项
与端口都释放。
