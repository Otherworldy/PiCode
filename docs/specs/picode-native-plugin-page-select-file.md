# 原生插件隔离页 select-file 端点：受信手势、单实例待处理与开投影

## 目的

OpenSpec `add-native-plugin-platform` 4.6 要求「接入受控资源打开、复制及文件选择，验证桌面选择与手机本地文件
转交的独立语义、取消及未配对请求」。此前各段已分别落地：共享契约与客户端适配
（[受控平台意图](picode-native-plugin-client-platform-intents.md)）、Host 引用所有者
（[受管文件引用](picode-native-plugin-host-file-references.md)）、一次性票据与私有交接
（[选择票据与交接](picode-native-plugin-platform-selection-handover.md)）以及每条附件的选择服务。
缺的是**隔离 `app.page` 唯一可用的入口**：页面怎么提出一次选择、宿主凭什么确认「这是用户刚做的动作」、
结果怎么只回到当前实例文档。

本条只接这一段，且不新增第二份身份或授权：

| 文件                                                                                                      | 职责                                                                   |
| --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `packages/shared/src/picode-protocol/native-plugin-page.ts`                                               | `open` 回执新增可选的 `scopedPlatformIntents` 投影字段                 |
| `apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-instances.ts`                  | 只在「该贡献自己声明 + 逐目标已授予 + 目录可用」时投影该字段           |
| `apps/picode-cli/packages/plugin-sdk/src/native-ui/parse.ts`                                              | 只对该能力放行：`app.page` 贡献可声明工作区级的 `platform.select-file` |
| `packages/ui/src/native-plugin-page/contract.ts`                                                          | 页面帧类型、请求 ID 形状、宿主执行器类型                               |
| `packages/ui/src/native-plugin-page/domain/channel.ts`                                                    | 请求受理（仅 requestId）、单实例待处理、结果帧构造                     |
| `packages/ui/src/native-plugin-page/domain/fileSelection.ts`                                              | 手势闸门、待处理复核、结果投递与结算                                   |
| `packages/ui/src/native-plugin-page/domain/filePicker.ts`                                                 | 浏览器 `<input type="file">` 单文件选择框（受信点击内同步打开）        |
| `packages/ui/src/native-plugin-page/components/NativePluginPageFileSelectionPrompt.tsx`                   | 宿主自己的确认/选择按钮与取消入口（展示组件）                          |
| `packages/ui/src/native-plugin-page/components/NativePluginPageFrame.tsx`                                 | 受理请求、渲染确认条、手势后投递结果帧                                 |
| `packages/ui/src/native-plugin-page/components/NativePluginPageView.tsx` / `NativePluginPageLauncher.tsx` | 透传执行器；按 `open` 投影接上 `executeNativePluginFileSelection`      |

`packages/ui/src/plugin-host-services/nativePluginFileSelection.ts` 是**可复用的选择器/票据交接适配器**，由
Main 侧持有：`executeNativePluginFileSelection({service, workspace, instance, clientKind, trusted, isCurrent,
selectWorkspaceFile?, selectClientFile?})` 在受信点击栈里打开选择框，然后申请一次性票据、一次读取（手机）并
交接。本切片只调用它，不改它的语义。

## 页面帧协议（`picode-native-plugin-page` v1 追加）

信封与既有 `ready` / `resize` / `close` 完全一致：`{protocol, version, channel, instanceId}` 必须逐项等于本实例的
值，`event.source` 必须是本次 iframe 窗口，`event.origin` 必须是 `"null"`。追加两种帧：

| 方向        | 类型                | 载荷                  | 约束                                                                                                                                            |
| ----------- | ------------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 页面 → 宿主 | `selectFileRequest` | `{requestId}`         | 六个键精确匹配；`requestId` 匹配 `^[A-Za-z0-9_-]{1,64}$`；无路径、base64、插件/实例身份、来源或目标                                             |
| 宿主 → 页面 | `selectFileResult`  | `{requestId, result}` | `result` 必须是共享 `select-file` 回执（`selected` / `cancelled` / `rejected` / `failed` / `unavailable`），没有 `detail`、路径、工作区键或票据 |

- 请求只在首个有效 `ready` 之后受理（否则 `not-ready`）；同一实例同时只允许一条待处理请求（否则
  `request-pending`）。`requestId` 只是该次请求的关联键，不参与身份判定：插件写不出第二个实例或另一条连接的请求。
- 每条请求传输恰好一个 `MessagePort`。宿主只在该端口回传结果并关闭它。iframe 导航会复用窗口代理，专用端口将结果
  绑定到发起请求的文档。通道关闭、后续文档加载或实例卸载时释放端口和待处理项，且无需信任文档自报的代次。
- 结果帧的载荷由共享 schema 复核后才构造；构造成功即消费待处理项（一次性），第二次构造返回 `null`。

## 手势与结算

```text
页面 selectFileRequest {requestId}
  → 通道受理（ready + 无待处理）→ 宿主渲染确认条
  → 用户点击宿主的「选择文件」按钮（React onClick）
       ├─ event.nativeEvent.isTrusted !== true → 不执行、不消费待处理项
       └─ true → executeNativePluginFileSelection({trusted:true, isCurrent, selectWorkspaceFile, selectClientFile})
            ├─ 选择框在同一个点击调用栈内打开（桌面 IPlatformService.selectFile / 浏览器 <input type=file>）
            ├─ 取消 → cancelled(selection)
            ├─ 选中 → 票据 → 交接 → selected/受管引用（桌面只传路径，手机先比 size 再读一次）
            └─ 失败 → file-selection-failed / file-handover-failed
  → isCurrent() 复核（通道、待处理项、文档）→ 构造并投递 selectFileResult
```

- 确认条是宿主自己的界面，不是页面的一部分：页面无法伪造点击，也无法直接打开选择框。脚本派发的点击
  （`isTrusted === false`）被静默忽略，待处理项保持，用户仍可真实点击。
- 取消入口由宿主提供（同样回 `cancelled(selection)`），因此一条待处理请求不会永久占住实例；通道关闭或文档替换也会
  释放它。
- 未被告知 `select-file` 可用的实例（见下节）收到的请求立刻结算 `unavailable` / `file-selection-unavailable`，
  不渲染任何确认条，也不调用适配器。

## `open` 回执的能力投影

`scopedPlatformIntents` 只在该实例的**同一条贡献**同时满足三件事时出现：

1. 这条 `app.page` 贡献自己的 `capabilities` 声明了 `platform.select-file`（别的贡献声明不算）。
   `app.page` 只接受 `app` 作用域，因此贡献声明校验只对这一条能力放行工作区级作用域：
   选择发生在页面所处的目标工作区，别的 app 作用域能力不借用这条例外；
2. 该能力在公开目录里 `supported: true`；
3. 按该附件工作区对这条贡献签发一次临时能力绑定并通过复核后立即归还（逐目标已授予，撤权/重装/换代即失败）。
   目标绑定与票据 `verify` 同口径（插件 + 工作区作用域），「声明在这条贡献上」由第 1 步的清单快照负责。

- 字段是追加的可选值：旧 Host 不给该字段时旧客户端行为不变；旧页面与旧帧也不受影响。
- 生产目录在 Electron 和配对 Web 完成 ZIP 验收后发布 `platform.select-file`。宿主仍按每个实例和工作区授权判断可用性。
- 投影与票据复核同源：投影为真时，`nativePlugin/selectionTicket` 的 `verify` 也通过（同一份绑定、同一份目录项）。

## 旧页面/旧帧兼容

- 既有入站类型、`accept` 校验顺序、设置事件端口与 `hostSettingsEventAck` 判定不变；新增类型只增加两个拒绝码
  （`not-ready`、`request-pending`）。
- 页面用一次窗口消息发送 `requestId` 并转交端口，结果由该端口返回。
- `NativePluginPageFrame` 在没有待处理请求时的 DOM 与既有输出一致（iframe 仍是 `allow-scripts`、`no-referrer`）。

## 状态所有者

| 状态                             | 所有者                                              | 说明                                    |
| -------------------------------- | --------------------------------------------------- | --------------------------------------- |
| 实例、令牌、绑定、能力授权、票据 | CLI / Host（既有所有者）                            | 本切片不新建表                          |
| 待处理 select-file 请求          | `createNativePluginPageChannel`（每个打开实例一个） | 仅 `requestId`，随通道关闭/文档替换清空 |
| 确认条与点击手势                 | `NativePluginPageFrame`（宿主 UI）                  | 不排队、不重试、不跨实例复用            |
| 选中项与交接                     | `executeNativePluginFileSelection`（Main）          | 本切片只注入端口                        |

## 验收

```bash
npx vitest run packages/ui/src/native-plugin-page
npx vitest run packages/shared/src/picode-protocol/native-plugin-page.test.ts
pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-instances.test.ts
npx tsc -b packages/ui packages/shared
npx oxlint packages/ui/src/native-plugin-page apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-instances.ts
```

覆盖项：

- 请求：只在 `ready` 后受理；只接受 `{requestId}`（多写 `path`/`base64`/`pluginId`/`instanceId`/`source` 一律
  `malformed`）；同一实例第二条待处理请求按 `request-pending` 拒绝且第一条不受影响。
- 结果：`requestId` 必须等于待处理项；共享回执经 schema 复核（非 base64url 引用、含分隔符展示名被拒）；成功即消费
  待处理项，第二次构造返回 `null`；`close()` 清空待处理项。
- 手势：`trusted=false` 不调用执行器、不投递；`trusted=true` 只调用一次；执行器抛错按
  `failed` / `file-selection-failed` 结算；执行期间文档被替换或通道关闭时不投递并释放待处理项。
- 投影：目录 `supported:false` 时恒不投影；`supported:true` 但未授予时不投影；同一贡献声明且授予后投影
  `["select-file"]`；未声明该能力的贡献即使被授予也不投影；旧 `opened` 回执（无该字段）仍通过共享 schema。
- 兼容：既有页面消息、设置事件与 `opened` 回执形状不变。
- 声明作用域：`app.page` 贡献可以声明 `platform.select-file`（只此一条），其它 app 作用域槽位仍按「声明作用域 =
  贡献作用域」拒绝；`session.row` 的既有会话作用域例外不变。
