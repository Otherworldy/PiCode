# PiCode 原生插件会话内容读取派发

## 产品边界

- 本期交付 OpenSpec `add-native-plugin-platform` 3.4「Live session updates and attachments」的**授权派发地基与生产接线**：派发器是 `apps/picode-cli/packages/bootstrap/src/picode-protocol-v4/native-plugin-content-dispatch.ts`，生产入口是会话面板 runner 的 `hostRead`（见「生产接线」）。附件元数据、预览、字节、工具元数据、工具参数、工具结果的可见性、截断、大小上限与引用解析仍归 `plugin-session-content.ts`（`plugin-session-content-shared.ts` / `-attachments.ts` / `-tools.ts` / `-refs.ts`），本层不复制 DTO、不新增读取路径。
- 六个读授权在公开目录中可用。面板 runner 按「插件声明 + 用户已授予 + 本实例已签发绑定」验权。验收覆盖 Windows Electron 与配对 Web 各自的真实动作及权限撤销、恢复。
- 派发不启动进程或运行时。会话归属取自 `SessionStorePort.getSession`，正文读口由 `plugin-session-content-source.ts` 提供（见「内容源」）；不 resume Agent、不建 runtime record、不读物理路径、不转发内部分发帧。面板 runner 只经既有 `hostRead` 帧进入本派发器，不新增协议方法、页面通道或第二份会话读口。
- 设计依据见 `openspec/changes/add-native-plugin-platform/design.md` 第 2、10 节与同目录 `specs/native-plugin-projects-sessions/spec.md`「Live session updates and attachments」。

## 内容源

- 会话归属、工作区 key 与 rewind 事实只来自 `SessionStorePort.getSession`（与 3.3 历史同一表达式）。内容源是 `plugin-session-content-source.ts` 的 `createSessionContentSource`，派发器只把它当作 `PersistedSessionHistorySource`（`getSession` + `messages`）使用，不知道底层是谁。
- 内容源优先级与 3.3 历史逐条一致：会话有 rewind 事实，或持久消息里已有导入转录（`metadata.migrationSource`）时，以持久消息（`SessionStorePort.messages`）为准；否则以工作区限定的 Pi JSONL 为准。Pi 原生会话在 SQLite 里只有会话元数据（Host 落盘只写 `createSession`），真实 transcript 归 Pi JSONL 所有。
- Pi 转录只经 `HostSessionRegistry.readScopedSessionHistory` 读取：工作区命名空间目录与 header `cwd` 双重证明归属，不回落全库查找。远端工作区身份不读本地转录，按「该会话没有可见内容」结束。读失败不降级成空内容：IO 错误原样上抛，由 Host 按其稳定错误码收口，不把读不到当成没有。
- 内容源只投影内容部件（附件的 `FilePart`、工具的 `ToolPart`），不复制可见正文；正文只由 3.3 历史交付。因此 3.4 的结果里没有消息正文、`<zcode-file>` 块、图片提示或工具 `details`。
- 消息身份就是 Pi JSONL 的 entry id，也就是 3.3 历史发布给插件的 `entityId`：`session.read` 给出的消息 id 可以直接用于 `attachment-metadata` / `tool-metadata`。引用仍按投影身份编码（会话 + 消息 + 部件 + 序号），读取时从当前转录重新证明来源。
- 活跃分支只取 Pi JSONL 树从叶节点回溯到根的路径（`readPiJsonl` 的活跃条目）；被放弃分支的 entry id 不在投影里，旧 `attachmentId` / `toolCallId` 因此按 `content_reference_not_bound` 拒绝。
- 附件元数据只来自用户消息的 `picodeInput.attachments`（`ref` / `fileName` / `mime` / `bytes`）；`ref` 只交给内容资产端口，不进 DTO。工具结果里的内联图片没有可读的资产引用，Pi 会话不发布这类附件（持久消息路径仍按原规则发布）。
- 附件与工具部件 id 由（消息 entry id，部件序号 / 工具 call id）确定性派生：同一转录重复读取得到同一 `attachmentId` / `toolCallId`，转录变化后旧引用自然失配。

### 已知边界

- 已发布但尚未落盘的最后一条 Pi 消息读不到：内容源以 JSONL 为权威，内存中的流式增量不参与。
- `session.read` 不发布没有可见正文的消息，因此只有附件、没有正文的用户消息无法只靠历史发现消息 id。
- 扩展输出的 `custom_message`（工具/子代理结算通知等）在历史里是助手正文行、也带 entry id，但它不是 transcript 消息：内容源对它没有部件，读它会得到 `content_message_not_found`（这类条目本身没有附件或工具内容）。
- Pi 会话结果里的 `branchGeneration` 为 0：该字段由 `SessionInfo.revert` 推导，而 Pi rewind 直接改写 JSONL 不写 rewind 事实。分支正确性由 entry id 集合保证（旧 id 不在新分支即拒绝）。
- 工具结果按 Pi 记录的文本交付；Pi JSONL 里的图片块与结构化 `details` 不进入结果。
- 每次内容读取都重新经工作区限定读口读入并重放整份转录（与 3.3 历史同一读口、同一成本），不缓存转录；字节分片读取也不做缓存。

## 身份与授权

```text
Host 装配（真实连接 + 真实会话 + 授权库存）
  → NativePluginAuthority：附件 → owner 租约 → issueBinding（单项内容读能力 / 作用域 session）
  → Host 从同一授权库存推导本次绑定的读授权子集（六选 N）
  → 本派发器：绑定 = 唯一身份来源；载荷只描述操作与内容选择器
  → 解析严格载荷 → 作用域/授权门禁 → verifyBinding（读取前）
  → seam（getSession → 投影 → 内容投影/资产读取）每处检查点复核绑定
  → deliver（读取后、交付前再复核）→ 有界结果交回 Host 通道
```

- 入参是已经签发的 `NativePluginBinding`。插件、会话与工作区只从绑定推导：目标会话是 `scope.sessionId`，工作区是 `scope.workspaceKey`，插件身份是 `binding.pluginId`（只用于放行该插件自己的 `metadata.pluginPrivate[pluginId]` 切片）。
- 绑定目标必须与该操作的能力 ID 和公开目录中的 `contractVersion` 完全一致，`family` 为 `capability`，作用域为带非空 `sessionId` 与非空 `workspaceKey` 的 `session`。
- 六个读授权彼此独立，ID 就是 `plugin-session-content-shared.ts` 里 `PluginSessionContentTarget["kind"]` 已有的六个值（恒等映射，不另造一套名字）：

| 操作 `kind`           | 读授权 ID             | seam 入口                             | 返回                       |
| --------------------- | --------------------- | ------------------------------------- | -------------------------- |
| `attachment-metadata` | `attachment-metadata` | `listPluginSessionMessageAttachments` | 附件元数据列表             |
| `attachment-preview`  | `attachment-preview`  | `readPluginSessionAttachmentPreview`  | 有界 base64 分片           |
| `attachment-bytes`    | `attachment-bytes`    | `readPluginSessionAttachmentBytes`    | 有界 base64 分片           |
| `tool-metadata`       | `tool-metadata`       | `listPluginSessionMessageToolCalls`   | 工具调用元数据列表         |
| `tool-input`          | `tool-input`          | `readPluginSessionToolInput`          | 工具参数（超限时只有前缀） |
| `tool-result`         | `tool-result`         | `readPluginSessionToolResult`         | 工具结果（超限截断）       |

- 每次派发携带该操作自己的绑定。能力 ID 不匹配时返回 `content_capability_invalid`，会话读口和资产端口均不调用。撤权由绑定复核体现。
- 授权复核复用既有 `NativePluginAuthority.verifyBinding` 与 `deliver`（由调用方注入，不新建第二份授权状态）：派发前复核一次，`deliver` 在读取前后各复核两次；此外每个 seam 的 `authorize` 检查点（读取前、投影后、异步字节读取后）都重跑 `verifyBinding`。撤权、重装、安装副本换代、客户端附件换代与租约轮换都会让本次读取失败，已读内容不交付。

```text
dispatch(payload)
  ├─ signal.aborted?           → AbortError，不读
  ├─ 严格载荷失败?              → content_request_invalid，不读、不验权
  ├─ 绑定能力/作用域不合法?      → content_capability_invalid / content_scope_invalid
  ├─ verifyBinding             → 结构化 plugin_authority_* 错误
  ├─ deliver.produce
  │    ├─ getSession（包装）    → 工作区核对 → authorize（复核绑定）
  │    ├─ messages / 资产读取    → authorize（投影后复核）
  │    └─ encode（有界 base64）
  └─ deliver 交付前 verifyBinding → 结果返回；迟到的取消/撤权不交付
```

## 请求形状

- 载荷里没有会话、路径、工作区、插件或附件身份字段，也没有覆盖入口。六种操作都是 `strictObject`，多写任何字段（包括试图指定 `sessionId`、`workspaceKey`、`workspacePath`、`pluginId`）都按 `content_request_invalid` 拒绝，且发生在授权复核与任何读取之前。
- 内容选择器只描述「读哪一条已投影内容」：`messageId`（元数据）、`attachmentId` / `toolCallId`（宿主签发的不透明绑定引用）。引用只编码投影身份，读取时由 seam 重新从当前投影证明来源；插件不能提供路径、mime、大小或上限。
- 字符串选择器长度上限 512 字符（与引用解码器的上限一致），避免对超大载荷做解码。
- 附件分片必须显式给出 `offset`（≥0 整数）与 `limit`（1..`PROTOCOL_V4_LIMITS.attachmentChunkMaxBytes`）；越界在解析阶段按 `content_request_invalid` 拒绝，不进入 seam。

## 结果与字节编码

- 结果按操作 kind 区分：元数据类直接返回 seam 投影（已含分页/截断标记），工具参数/结果返回 seam DTO。
- 字节类返回 `encoding: "base64"`、`bytesBase64`、`byteLength`（解码后长度）、`totalBytes`（资产完整长度）与 `nextOffset`。`bytesBase64` 使用标准 base64（与 V4 `dataBase64` 一致），不使用 data URL。
- 交付前对分片再校验一次：解码后字节数不得超过本次 `limit` 与 `attachmentChunkMaxBytes`，编码后字符数不得超过 `ceil(max/3)*4`，越界按 `content_chunk_too_large` 拒绝，不交付部分内容。

## 工作区核对

- 与 3.3 历史交付同一规则，在本模块的 `getSession` 包装里执行，因此发生在 `messages` 与资产读取之前：会话侧先用 `workspaceID?.trim() || path?.trim() || directory?.trim()`，逐字段去空白后取第一个非空值；远端身份（含旧版把身份写进 `directory` 的记录）按越界拒绝。
- 比较是严格相等，不做大小写、分隔符或 `realpath` 归一：Host 的 `workspaceKey` 就是 `workspaceIdentity?.trim() || workspacePath`，另建一份归一化 key 会把不同工作区认成同一个。字符串不一致即越界。
- 会话没有可用工作区 key（三个字段都为空）时无法证明归属，fail closed，返回 `content_workspace_unverifiable`。

## 生产接线（会话面板 runner）

```text
open（展示/执行复核通过后）
  → 动作 requires 里声明的每个读能力各签发一份绑定（目标恰为该操作 ID）
  → 未声明、未授予或没有读口的能力不签发：只禁用需要它的动作，不影响其它动作
  → 实例只登记句柄与该能力 → 绑定 的映射；进程不启动
invoke → 子进程 hostRead{capability} → 面板 runner 按该能力取本实例的绑定
  → dispatchNativePluginContent（绑定 = 唯一身份来源）
  → createSessionContentSource（getSession = 持久元数据；messages = 持久消息或工作区限定 Pi 转录）
  → 有界结果回帧
close / 撤权 / 换代 / 附件 detach → 归还该实例全部读绑定；迟到结果不交付
```

- 面板打开时按动作 `requires` 求并集，逐个 `issueBinding`：`session.read` 与六个内容读授权互不隐含，也没有一次覆盖多项的 `grants`。签发失败的（贡献未声明、用户未授予、作用域或安装代次不符）只让需要它的动作不可触发；展示与其它动作照旧。
- `hostRead` 帧只带 `capability` 与内容选择器：既有 ui-runner 已要求该 `capability` 在当次动作的 `requires` 内、目录里是 `access: "read"`，且该能力已在本实例的绑定集合内；面板 runner 再按该能力取绑定，别的操作、`session.read` 或其它插件的绑定都用不上。
- 读口由 Host 注入（`createProtocolNativePluginPanel` 的第三个参数）：没有读口时内容读动作不可触发；缺读口与未授权一样按「该操作不可用」处理，不降级成通用读。读口自己装配内容源：持久元数据与持久消息来自 `deps.sessionStore`，Pi 转录来自本窗口的 `HostSessionRegistry.readScopedSessionHistory`（与 3.3 历史同一读口），不新增第二个会话读口。
- 绑定只是本次实例的授权句柄：关闭、撤权、重装、附件换代或租约轮换后，读取前/投影后/交付前的复核都会失败；面板实例自身不缓存任何会话内容。

## 错误

- 派发器错误码包括 `content_request_invalid`（载荷形状错误）、`content_capability_invalid`（绑定能力或版本不匹配）、`content_scope_invalid`（会话作用域不合格）、`content_workspace_mismatch`、`content_workspace_unverifiable`、`content_asset_unavailable` 和 `content_chunk_too_large`。
- 自有错误文案不包含任何载荷值（会话、消息、附件、工具调用 ID，路径，字节）。可见的错误里只出现固定的操作/授权名称，供调用方分支。
- 授权错误保留 `NativePluginAuthority` 的结构化 `code`（如 `plugin_authority_revoked`、`plugin_authority_attachment`、`plugin_authority_scope`），seam 错误保留 `PluginSessionContentError` 的 `code`（如 `content_reference_not_bound`、`content_too_large`、`content_range_invalid`）；派发器不包装、不降级、不改写文案。
- 取消沿用 `AbortSignal`：派发前、每次 seam 授权检查点、异步读取返回后与交付后都检查，`AbortError` 原样上抛；已开始的存储读取原地完成，迟到结果不交付。

## 验收场景

- **六个授权独立**。只授予 `tool-metadata` 时，需要其他权限的动作不可触发。直接把 `tool-metadata` 绑定用于其他读取时，派发器以 `content_capability_invalid` 拒绝，无会话或资产读取。
- **严格输入**：携带 `sessionId`/`workspaceKey`/`workspacePath`/`pluginId`/`messageId`（对不适用操作）或缺失必需字段的载荷按 `content_request_invalid` 拒绝，且不触发授权复核、会话读取与资产读取。
- **作用域与能力隔离**：`session.list` 绑定、legacy 绑定、工作区级作用域与会话作用域缺工作区 key 时都在读取前拒绝。
- **工作区绑定**：会话权威目录与绑定工作区不一致、远端身份或缺少可用 key 时拒绝，`messages` 不被调用。
- **旧引用失效**：先用元数据拿到引用，随后会话 rewind 使该消息离开活跃分支，再用旧 `attachmentId` / `toolCallId` 读取时按 `content_reference_not_bound` 拒绝，资产端口不被调用。
- **读取中撤权/换代**：读取前复核通过，撤权或客户端附件换代发生在异步读取期间时，投影后/字节读取后的复核失败（`plugin_authority_revoked` / `plugin_authority_attachment`），本次调用不交付内容。
- **取消**：派发前取消不触达授权与读口；异步资产读取期间取消只完成已开始的读取，迟到分片不交付。
- **私有字段过滤**：只放行 `metadata.pluginPrivate[binding.pluginId]`，宿主诊断、provider 上下文与其他插件的私有切片不进入结果；`zcode-artifact://` 资产 ref、路径与宿主内部字段不出现在任何结果里。
- **有界字节**：合法分片按 `offset`/`limit` 切分并以 base64 返回，`byteLength` 与解码后长度一致；`limit` 越界、负数 `offset`、非整数都按 `content_request_invalid` 拒绝。
- **面板 runner 接线**：只授予 `session.panel.run` + `session.attachments.metadata` 时，要求这两个能力的动作可触发，要求 `session.tools.result` 的动作不可触发；同一动作同时要求两项内容读授权时，只授予其中一项仍不可触发。读取以该操作的独立绑定进入派发器，子进程拿不到绑定、路径或未授予的内容。
- **Pi 会话（真实存储 + 真实转录）**：Pi 会话在 SQLite 只有会话元数据时，附件元数据、附件字节、工具元数据、工具参数与工具结果都能读到；消息 id 与 `session.read` 发布的 id 相同，附件引用重复读取稳定。只把 SQLite `messages` 接进派发器时这些读取全部按 `content_message_not_found` 失败——内容源必须接工作区限定的 Pi 转录。
- **Pi 附件不泄露位置**：Pi 会话的附件结果只含文件名、mime、大小与不透明引用；资产 `ref`（本机路径）、转录路径与工作区路径不出现在任何结果里。
- **Pi 分支切换**：从旧分支 entry 得到的 `attachmentId` / `toolCallId` 在转录改成另一条活跃路径后按 `content_reference_not_bound` 拒绝，资产端口不被调用。
- **Pi 会话不越过归属校验**：工作区不一致、工作区不可核对或远端身份时，派发器在读取转录之前拒绝，Pi 读口不被调用。
