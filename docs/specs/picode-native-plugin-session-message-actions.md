# 会话消息操作的原生插件扩展点（`session.message.actions`）

> **已替代（历史切片记录）**：`session.message.actions` 现由统一 `nativePlugin/gui` 与 `PluginActionItems` 承载（`frozenContext.messageId` 校验规则保留）。最新开发指南见 [PiCode 原生插件开发指南](../picode-native-plugin-capabilities.md)。

本规范覆盖 OpenSpec `add-native-plugin-platform` 2.1 的消息操作切片：`session.message.actions` 在**真实会话消息操作栏**里的挂载、目标冻结、Host 侧归属校验与可用性边界。共享 UI 只做投影与呈现；会话归属、消息身份、安装代次与展示授权仍由既有 Host 端口拥有。本切片不新增能力 ID、不新增读取路径，也不把消息身份交给插件。

## 产品边界

- 扩展点 ID 早已在公开目录登记（`apps/picode-cli/packages/plugin-sdk/src/native-ui/catalog.ts`），本切片只接上真实装配点。
- 贡献仍是静态 `session.panel` 家族的会话级原生声明：`scope: "session"`、`renderer: "native"`、需要 `session.panel.view`。消息操作栏不引入第二个授权族。
- **插件不能自报目标**：消息身份只出现在 Host 派生的私有帧里，由渲染器在真实手势时冻结；插件的清单、视图、动作 `input` 与 `hostRead` 载荷都拿不到它，也不能改写它。
- **只读现有授权**：面板打开时仍按贡献**已声明**的读能力逐个复核既有授权（`session.read`、会话内容读、用户选区读等），本切片不新增能力，也不因为挂了消息操作栏而放宽任何一项。
- 原生静态入口已在 Electron 与配对 Web 验收。目录关闭时客户端不列举、不渲染、不发请求。

## 挂载点

- 挂载位置就是真实会话消息操作栏，复用既有 `MessageActions` 行（`packages/ui/src/v4/ConversationRowView.tsx`）：
  - 用户消息行：复制／编辑／回退同一行的操作栏，挂在既有按钮之后。
  - 助手正文行：复制／反馈／分叉同一行的操作栏（`ConversationAssistantTextActions`），同样挂在既有按钮之后。
- 桌面与窄屏走同一份共享实现：操作栏在桌面继续由行 `hover`／`focus-within` 揭示，在无 hover 的窄屏（配对手机 Web）常显；本条不新增第二套布局或第二套可见性规则。
- 只在有**稳定消息身份**的行挂载：行没有 `entityId`（例如仍在流式输出、尚未落盘的助手行、聚合行、通知行）时不挂载，也不列举。草稿态（`sessionId` 为空）与没有宿主服务上下文（静态渲染、Web 无宿主能力）同样不挂载。
- 一个扩展点贡献渲染一个紧凑入口（图标 + 可截断标题），点击／键盘激活打开本端浮层；浮层正文复用 `NativePluginPanelContent`（与侧栏面板、胶囊、页头同一渲染器与同一份快照语义）。同一消息同时最多一个浮层，切换入口先关上一个。

## 目标冻结

```text
消息操作栏（本端）
  └─ 真实手势 → 冻结目标 = { workspacePath, workspaceIdentity, remoteSessionId,
                            sessionId, messageId, pluginId, contributionId }
        └─ 打开：observe（同一选择器）+ open（同一选择器）一次有界快照
              └─ Host：按冻结的 sessionId + messageId 重新证明归属 → 快照 / 明确拒绝
```

- 冻结发生在**手势那一刻**：消息身份取自行该时刻的 `entityId`；打开后不再读当前选中行、不跟随活动会话或虚拟列表复用变化。行组件被回收成另一条消息、会话切换、端口换代、runtime 换代都**不会**把已打开的浮层重定向到别的消息：重定向只会让读取落下新目标，因此这类变化一律卸载浮层（既有 hook 的重读/卸载语义），并关闭该实例。
- 冻结的不是事实，只是选择器：Host 每次 `open` 都重新证明 `messageId` 属于 `sessionId` 的当前活跃会话，重新证明失败就拒绝，不复用上一次的结论，也不缓存任何消息身份。
- 客户端不持有授权、附件、代次或消息正文：它只把一次真实手势转成一次快照读取，动作仍是一次手势一次 `invoke`。

## Host 侧归属校验

```text
open / observe（slot = session.message.actions）
  ├─ 严格帧：slot + messageId（缺一按无效帧拒绝）
  ├─ 附件 / 连接代次 / 工作区 / 会话租约 / 安装代次 / session.panel.view（既有校验，不放松）
  ├─ 消息归属：宿主派生输入 { sessionId, workspaceKey, messageId }
  │    ├─ 会话元数据 → 工作区 key 严格相等（与会话列表、历史、内容读同一表达式）
  │    ├─ 权威对话源 → 活跃分支消息 id 集合（持久消息或工作区限定 Pi JSONL，与 3.4 内容读同一来源）
  │    └─ messageId ∈ 该集合 → verified；否则 unverified
  └─ verified 才交付快照；unverified / 读失败 / 没有校验口 → 稳定错误码，不交付
```

- 校验口由 Host 注入（`createProtocolNativePluginPanel` 追加的最后一个位置参数 `verifySessionMessage`），实现是 `native-plugin-session-message.ts` 的 `resolveNativePluginSessionMessageScope`：复用 `SessionStorePort.getSession` 与 `createSessionContentSource`（持久消息 + 工作区限定 Pi JSONL + 活跃分支重放），不新开第二条会话读口、不复制 DTO，也不建运行时或恢复 Agent。
- 消息身份沿用 3.3/3.4 的同一表达式（Pi JSONL entry id，也就是历史发布的 `entityId`）。因此 `session.read` 发布给插件的消息 id 与这里校验的 id 是同一个；本切片不为插件新增映射。
- 工作区核对与会话列表/历史/内容读同一规则：`workspaceID?.trim() || path || directory` 逐字段去空白后取第一个非空值，严格相等，不归一化、不前缀匹配；远端身份与取不到 key 一律 fail closed。
- 读失败不等于「没有这条消息」：IO 错误按 Host 稳定错误码收口，不降级成空集合，也不回落到别的会话或工作区。
- 没有注入校验口时该扩展点不可打开：缺读口与未授权同义，不降级成"不校验就交付"。

## 执行边界（本切片的已验证缺口）

- 消息操作栏**不接受声明 `runner` 的贡献**：`resolvePanelContribution` 在该扩展点上直接不把这类贡献当作可展示候选，因此既不会被列举，也不可能签发出执行实例。
- 原因是硬约束而非临时折中：本切片不新增"把选中消息交给插件"的读授权或动作作用域（不得自行扩大能力面），所以 runner 即便执行也**无法知道用户点的是哪条消息**；此时允许执行等于把"这条消息的操作"做成一个无法兑现的承诺。可见的边界是「先展示声明视图，不执行」。
- 静态贡献仍按既有快照语义渲染，动作按声明显示但全部禁用（`runner` 句柄缺失即不可触发），与其它静态挂载点一致。
- 后续若要开放执行，需要先定义能证明"本次手势选中的消息"这一事实的读/动作契约（例如以绑定消息身份进入 `hostRead` 的作用域），并按 1.4 的实例与限额规则落地；本条不预留字段、不提前发布形状。

## 协议选择器

- 共享协议（`packages/shared/src/picode-protocol/native-plugin-panel.ts`）：
  - `NATIVE_PLUGIN_PANEL_SLOTS` 新增 `session.message.actions`；缺省仍是 `session.panel`。
  - `open` / `observe` 新增可选 `messageId`（不透明 ID，上限与其它 ID 一致）。该字段**只**允许与 `slot: "session.message.actions"` 同时出现，且该扩展点上**必须**出现；其它扩展点带 `messageId`、该扩展点缺 `messageId` 都按无效帧拒绝。
  - `list` 不接受 `messageId`（列举回答"本会话有哪些消息操作贡献"，与某条消息无关）；`invoke` / `close` / `release` 仍只认打开时签发的实例与水位，没有扩展点与消息字段，因此不能改投别的消息或扩展点。
  - `await` 只认自己拿到的水位，不带 `messageId`：水位已经绑定到那次 `observe` 的附件、工作区、会话、扩展点、插件与贡献。
- 帧里的 `messageId` 由渲染器冻结后经 Host 端口 facade 写入，插件侧没有入口；Host 只把它当选择器，身份、作用域、授权与附件仍由 facade 推导。

## 生命周期与所有者

```text
会话边界 provider ── 列举一次（slot = session.message.actions）──> 投影进 context
        │
消息操作栏（每条消息）── openId + 冻结 messageId（客户端状态）──┐
                                                    └─ open：observe 一次 + 快照一次
受信端口（既有会话面板入口）→ CLI 活会话作用域 → 已装配代次的静态贡献
浮层正文 ← 有界声明树（无可执行句柄）
```

- 列举与打开复用 `useNativePluginPanelList` / `useNativePluginPanelSnapshot` 与 `requestNativePluginSessionPanel`：同一受信端口、同一附件与连接代次、同一安装代次、同一迟到结果丢弃与 runtime 换代规则。
- 列举是**会话级的一次读取**：`NativePluginMessageActionsProvider` 在会话边界上列举一次并投影进 context，每条消息的操作行只消费这份投影，因此请求数与消息条数无关。打开只在真实手势展开时发生一次；关闭浮层不发额外写入，不重试、不重放。
- 换会话、换工作区、端口换代、runtime 换代或撤销 `session.panel.view` 都卸载浮层并丢弃迟到的打开回执；已展示过的事实不写回宿主。

## 未装配边界（fail closed）

- 扩展点只认 Host 回报：列举结果里 `slot` 缺失或与本挂载点不符的项一律不投影，侧栏 `session.panel`、胶囊、页头与工具条贡献不会被错挂进消息操作栏。
- 客户端还要求目录把该扩展点标为已装配（`getPluginUiSlot(slot).supported`）；目录关闭时三处（列举、渲染、请求）都不发生。
- 远端连接与远端身份沿用既有作用域判定：端口对远端返回 `unsupported-scope`，hook 因此在本地作用域之外不发请求。

## 可用性

无 MCP 声明的验收 ZIP 由 `openspec/changes/add-native-plugin-platform/fixtures/native-message-actions/build.py` 生成。Windows Electron 与窄屏配对 Chrome 均通过用户行、助手行、隐藏 runner 条目与撤权后重开验证。见 [会话面板验收记录](../../openspec/changes/add-native-plugin-platform/session-panel-acceptance.md#会话消息操作栏21)。

## 验收

- `packages/shared/src/picode-protocol/native-plugin-panel.test.ts`：`session.message.actions` 进入 `list` / `open` / `observe` 白名单；`open` / `observe` 必须带 `messageId`；其它扩展点带 `messageId`、该扩展点缺 `messageId`、`list` / `invoke` / `close` / `release` / `await` 带 `messageId` 全部拒绝；回执逐项回报 slot。
- `apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-panel.test.ts`：按该扩展点列举与打开；缺 `messageId` 时按无效帧拒绝；校验口回答 `unverified` 时拒绝且不交付快照；声明 `runner` 的贡献不进入列举也不能打开；同一会话切到另一条未证明的消息时拒绝，未注入校验口时不可打开。
- `apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-session-message.test.ts`：真实会话元数据 + 工作区限定转录下证明归属；别的会话 id、别的消息 id、跨工作区、缺工作区块与远端身份全部 `unverified`；读失败上抛而不是当成"没有这条消息"。
- `packages/ui/src/native-plugin-panel/domain/sessionSlot.test.ts`：该扩展点投影只接受 Host 回报为本扩展点的项，目录未宣告时 `isNativePluginSessionMountSupported` 为 false。
- `packages/ui/src/native-plugin-panel/components/NativePluginMessageActionItems.test.tsx`：草稿态、无消息身份、无服务上下文与目录未宣告时都不挂载也不列举；会话边界只列举一次、两条消息行共用同一份投影，且只投影本扩展点；打开时用**手势那一刻冻结的** `messageId` 读取一次快照。行改成另一条消息不重定向已打开的浮层属于交互行为，本切片只有静态渲染断言，真实手势留待双端实测。
- `packages/ui/src/native-plugin-panel/domain/panelObservation.test.ts`：`observe` / `open` 携带同一份 `messageId`，`await` / `release` 不带。
