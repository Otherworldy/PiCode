# 原生会话面板

- 公开入口：`index.ts`（侧栏入口、内容和本地打开动作），`contract.ts`（侧栏与读取契约）。
- Host / CLI 是附件、会话租约、安装代次、runner 实例及授权的唯一所有者。客户端只读 `list` / `open`，不持有绑定或动作授权，不读取会话历史。
- Shell 的侧栏状态持有本端打开的标签，面板仅按标签冻结的目标读快照。标签开合不跨端同步。
- 请求代次由端口、工作区、会话和运行时身份决定。连接换代或会话切换丢弃迟到结果；配对手机重新读取完整快照，无事件回放缓冲。展示层使用 SDK 校验后的声明树。

## 按需 runner 面板

- 静态贡献（`session.panel.view`）只有声明快照：`snapshot.runner` 为 `null`，动作保留文案但全部禁用。
- 声明 `runner` 的贡献（`session.panel.run`）在打开回执里带 `runner.instanceId` 与 `enabledActionIds`。客户端只把「声明过且本次授权」的动作子集交给渲染器，不据此之外扩张。
- 一次手势一次调用：渲染器只把 `nativeEvent.isTrusted` 的真实点击或表单提交转成一次 `invoke`，命令 ID 每次生成，同一 ID 永不重发，失败不重试。
- 句柄作用域固定在打开它的端口、工作区与会话上：卸载、换标签、换会话、端口换代或 runtime 换代都关闭旧实例，此后到达的打开回执也立即关闭，不写进当前视图。
- 回执只映射成 `ok` / `error` / `rejected` 与稳定错误码；句柄失效或回执对不上命令时按 `native_panel_invoke_stale` 结束。

## 快照失效观察（客户端消费）

- 先 `observe` 后 `open`：`observe` 取得 CLI 签发的不透明水位作为本轮基线，随后 `open` 读取整份快照。两次调用之间发生的任何变化都只会让这份快照多读一次，不会留下「快照已旧、水位却新」的窗口。
- 循环 `await` 同一水位：`idle` 说明窗口内没有变化，继续停等；`invalidated` / `closed` 说明这份快照不再成立，先按自己的句柄独立 `close`（不等待回执、不复用旧视图），再重新 `observe` + `open` 取一份重新授权的整份快照。重新 `observe` 失败即停在不可用，不自动重试、也不继续展示旧快照。
- 卸载、换目标、换端口或 runtime 换代：取消循环并 `release` 自己那次观察（静态面板没有 runner 实例也要发）。迟到的 `observe` 回执同样只归还自己那份水位，不会释放当前视图的观察。
- 失效与重新打开只影响读取：动作仍是一次手势一次 `invoke`，重新打开不重放已发出的 `commandId`，在途调用的回执照既有稳定码结束。
- `observe` 不被当前 Host 支持时退回既有「只 `open` 一次」的读取：面板照常渲染，只是没有失效信号。

```text
observe（基线水位） → open（整份快照） → await（停等）
   idle ────────────────────────────────┘
   invalidated / closed → close 旧句柄 → observe → open（重新授权）
   卸载 / 换代 → 取消停等 → release 自己的水位
```

```text
用户选中已授权贡献 → 本端侧栏打开标签 → Agent 服务 → 受信 Host 附件 → 活会话 CLI
可见组件树 ← SDK 校验声明 ← 丢弃旧连接或会话的回执 ← 有界快照
runner 实例 ← 打开回执签发 ← 受信手势触发一次 invoke/close
```

## 会话面板的会话输入

- 按钮/表单可单独声明 `submits: "session-input"`（表单还需 `textField`，按钮需 `text`）：该连接点仍由 `session.panel.run` 授权，但手势产生的是会话输入，不执行包内 runner。未声明的连接点从不变更语义。
- 提交由 Host 完成：客户端只把这次手势按面板实例句柄转成一次 `invoke`，不构造命令、不自带会话、工作区或来源。
- Host 从冻结声明取正文（声明文本字段归一后的值或按钮声明的固定文案，受视图文本上限约束），向实例句柄冻结的会话提交一次与 PiCode 原输入同源的 V4 `sendText`（同一 admission 与 `CommandInbox`），不补投递偏好、模型或模式。
- 目标会话、插件来源与授权都来自 Host 打开的实例句柄：客户端在句柄失效（卸载、换会话、附件断开、端口或 runtime 换代）后不再发起调用，按 `native_panel_input_detached` 交付稳定码，不重试、不改投当前视图的其它会话；暂挂队列需要用户裁决时 Host 回答 `native_panel_input_confirmation_required`。
- 输入回执按实例滚动窗口续期：已结算回执按提交顺序退休、在途回执始终 pin 住，因此长驻面板不会因固定次数到顶而永久只读；窗口外重复到达的 `commandId` 交回会话既有的 `CommandInbox` 幂等边界裁决，面板不另立 admission 或幂等表。
- 命令的 `source: pluginPanel` 由 Host 从实例句柄派生，只用于投影归属（消息卡片标出来自哪个插件面板），不是授权凭据：客户端本来就拥有以用户身份提交输入的权限，Host 不得因该标记放宽或收紧任何权限。

## 会话状态胶囊（`session.capsule.entry` / `session.capsule.body`）

- 挂载点：`ConversationStatusPanel` 的收起态摘要行旁（入口）与展开态区块容器内（正文），目标取自该会话视图的工作区、身份、远端连接与活会话 ID。
- 生命周期直接复用本模块的 `useNativePluginPanelList` / `useNativePluginPanelSnapshot` 与 `NativePluginPanelContent`：同一受信端口、同一迟到结果丢弃与 runtime 换代规则、同一授权动作子集与渲染器，不新增读取路径或缓存。
- 扩展点由调用方显式写进 `list` / `open`：胶囊入口列举 `session.capsule.entry`，正文打开 `session.capsule.body`，侧栏「打开标签页」入口不写该字段（Host 按缺省 `session.panel` 裁决）。
- 投影只认 Host 回报的扩展点：列举结果逐项回报 `slot`，`NativePluginPanelRef.slot` 缺失或与本扩展点不符的项都不投影（fail closed），侧栏 `session.panel` 贡献不会被错挂进胶囊。
- 入口与正文是两个不同贡献 ID（注册表按插件拒绝重复 ID）：入口用清单里的 `bodyContributionId` 显式指向正文，Host 只在正文同属一份装配代次且仍获准展示时在列举项上回报它。`resolveNativePluginCapsuleBodyRef` 只接受入口回执的这个字段，缺字段、指向自己或不是入口扩展点时返回 `null`，正文不挂载也不发请求。
- 目录的 `supported` 是唯一可用性声明：`getPluginUiSlot(slot).supported` 为 `false` 时不列举、不挂载，也不发请求。入口与正文当前为可用；展开区块（`session.capsule.section`）仍为不可用，见 `docs/specs/picode-native-plugin-session-capsule.md`。
- 开合、选中与焦点属于各客户端：状态面板持有选中的贡献，收起／卸载／换会话即卸载正文并由既有 hook 交还 runner 实例句柄；收起之后才到达的打开回执同样立即关闭，不留下无人引用的实例或观察，也不跨端同步。

## 胶囊展开区块（`session.capsule.section`）

- 挂载点：`ConversationStatusPanel` 展开态容器内、正文之前的 `NativePluginCapsuleSections`。胶囊真实展开即按该扩展点列举一次，每条回报项各自挂载一个与内置区块并列的独立区块，不需要先选中入口；入口到正文的既有绑定不变。真实展开按渲染结果判定（`isConversationStatusPanelExpanded`）：`auto` 下窄屏把展开区隐藏时宽度为 0，此时不列举、不打开、不观察。
- 每个区块复用 `useNativePluginPanelSnapshot` 与 `NativePluginPanelContent`：同一端口、同一附件与安装代次、同一迟到结果丢弃与 runtime 换代规则、同一 runner 授权子集，不新增读取路径或缓存。
- 自动挂载数量有上限（`NATIVE_PLUGIN_CAPSULE_SECTION_LIMIT`），按插件 ID、再按贡献 ID 排序后取前若干条。上限恒为共享实例预算（`NATIVE_PLUGIN_PANEL_RUNNER_INSTANCE_LIMIT`）减去显式保留量（`NATIVE_PLUGIN_CAPSULE_SECTION_RESERVED_INSTANCES`），自动区块因此吃不掉用户随后点选的入口→正文所需的实例；静态区块照常渲染，且不占实例预算。
- 投影只认 Host 回报的 `slot`；目录未宣告可用时整块不挂载、不发请求（当前状态）。

真实 ZIP 的 Electron 与配对手机验收仍属于 OpenSpec `add-native-plugin-platform` 的整体验收。`session.panel.run` 在公开目录中仍报告为不可用，本切片不宣告运行时就绪。

## 会话页头与输入工具栏（`session.header` / `session.composer.toolbar`）

- 挂载点：`SessionPane` 的 pane chrome 之后（`NativePluginSessionHeaderItems`）与 composer 工具条的 leading actions 内（`NativePluginComposerToolbarItems`）。两处都是会话级挂载，草稿态不渲染；没有贡献时锚点为空且 `empty:hidden`，既有布局与高度不变。
- 生命周期复用本模块的 `useNativePluginPanelList` / `useNativePluginPanelSnapshot` 与 `NativePluginPanelContent`：同一受信端口、同一迟到结果丢弃与 runtime 换代规则、同一授权动作子集与渲染器，不新增读取路径或缓存。
- 列举与打开把扩展点显式写进请求：页头列举与打开都用 `session.header`，工具条都用 `session.composer.toolbar`；侧栏「打开标签页」入口仍不写该字段。
- 投影只认 Host 回报的扩展点（`NativePluginSessionMountRef.slot`），侧栏 `session.panel` 与胶囊贡献都不会错挂到这两个挂载点。
- 工具条的 `adds: "composer-context"` 只写本端草稿。面板读取 hook 拥有快照有效身份，收到失效信号时同步撤销身份；旧视图的本地回调必须比对自己捕获的快照，重新打开后旧回调也不能交付。
- 每个贡献一个紧凑入口（图标 + 可截断标题，窄屏限宽），点击在本端打开一次浮层快照：同一挂载点同时最多一个浮层，切换或关闭即卸载正文并交还 runner 实例句柄。开合、选中与焦点属于各客户端，不跨端同步。
- 目录的 `supported` 是唯一可用性声明：两项当前为 `supported: false`，因此两处挂载点都不列举、不发请求。翻成可用需要真实 Electron 与配对 Web 的 ZIP 安装与授权验收（见 `docs/specs/picode-native-plugin-session-header-composer.md`）。

## 会话消息操作栏（`session.message.actions`）

- 挂载点：真实会话消息的既有操作行内部（`NativePluginMessageActionItems`），用户消息行与助手正文行各一处；桌面沿用行 hover／focus 揭示，无 hover 的窄屏常显，不新增第二套布局或可见性规则。
- 只在有稳定消息身份（`entityId`）的行挂载；草稿态、无宿主服务上下文与目录未宣告都不挂载、不列举、不发请求。
- 列举是会话级的一次读取：`NativePluginMessageActionsProvider` 在会话边界上列举一次并投影进 context（只取 Host 回报为该扩展点的项），消息行只消费这份投影，请求数与消息条数无关。打开只在真实手势时发生一次，并把**手势那一刻**的 `messageId` 冻结进本次目标：`observe` 与 `open` 带同一份值，`await` / `release` 不带。行被回收成另一条消息、会话切换、端口或 runtime 换代都不会把已打开的浮层重定向。
- Host 每次打开都用自己派生的（会话，工作区，消息）重新证明归属；证明失败、没有证明口或读失败都不交付快照，不降级成「不限消息」。
- 该扩展点只接受静态贡献：声明 `runner` 的条目既不列举也不能打开（本切片没有把选中消息交给 runner 的契约），因此没有可执行路径；插件侧也没有消息身份的入口。
- 静态入口已通过双端真实手势验收，见 `docs/specs/picode-native-plugin-session-message-actions.md`。

## 工具附页（`session.tool.detail`）

- 挂载点：真实工具行的共享渲染（`ConversationRowView` 的 `ToolCallRowView`）里、既有工具摘要行尾（`ToolCallBlock` 的 `summaryTrailing`），与既有分叉入口并列；桌面与配对 Web 复用同一份实现。
- 工具行同时有 `assistantTranscriptMessageId` 和 `toolCallId` 时挂载。`assistantResponseId` 继续用于响应分组和计时。旧快照和未落盘工具行缺少转录归属时隐藏入口，草稿态、无宿主服务上下文与目录未宣告时也隐藏入口。没有贡献时摘要行尾保持原样。
- 列举是会话级的一次读取：`NativePluginToolDetailProvider` 在会话边界上列举一次并投影进 context（只取 Host 回报为该扩展点的项），工具行只消费这份投影，请求数与工具行数无关。
- 打开只在真实手势时发生一次，并把**手势那一刻**的 `messageId` 与 `toolCallId` 冻结进本次目标：`observe` 与 `open` 带同一份值，`await` / `release` 不带。行被回收成另一条消息或另一次调用、会话切换、端口或 runtime 换代都不会把已打开的浮层重定向。
- Host 先复用消息操作栏的归属证明，再按工具内容读的同一份可见投影证明这次调用属于该消息；证明失败、没有证明口或读失败都不交付快照。工具附页不交付工具参数或结果，需要内容的插件另行获得 `session.tools.input` / `session.tools.result`。
- 该扩展点只接受静态贡献：声明 `runner` 的条目既不列举也不能打开；目录目前仍为 `supported: false`，双端 ZIP 验收完成前不列出、不渲染、不发请求。见 `docs/specs/picode-native-plugin-session-tool-detail.md`。
