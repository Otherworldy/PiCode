# 工具附页的原生插件扩展点（`session.tool.detail`）

> **已替代（历史切片记录）**：`session.tool.detail` 已由统一 `nativePlugin/gui` 下的 `session.tool.renderer`（保留 `<ToolLayout>` 折叠外壳）与 `session.tool.actions` 取代。最新开发指南见 [PiCode 原生插件开发指南](../picode-native-plugin-capabilities.md)。

本规范覆盖 OpenSpec `add-native-plugin-platform` 2.1 的工具附页切片：`session.tool.detail` 在**真实共享工具行**里的挂载、目标冻结、Host 侧复合归属校验与可用性边界。共享 UI 只做投影与呈现；会话归属、消息身份、工具调用身份、安装代次与展示授权仍由既有 Host 端口拥有。本切片不新增能力 ID、不新增读取路径，也不把消息或工具调用身份交给插件。

## 产品边界

- 扩展点 ID 早已在公开目录登记（`apps/picode-cli/packages/plugin-sdk/src/native-ui/catalog.ts`），本切片只接上真实装配点。
- 贡献仍是静态 `session.panel` 家族的会话级原生声明：`scope: "session"`、`renderer: "native"`、需要 `session.panel.view`。工具附页不引入第二个授权族。
- **插件不能自报目标**：消息身份与工具调用身份只出现在 Host 派生的私有帧里，由渲染器在真实手势时冻结；插件的清单、视图、动作 `input` 与 `hostRead` 载荷都拿不到它们，也不能改写它们。
- **只读现有授权**：面板打开时仍按贡献**已声明**的读能力逐个复核既有授权（`session.read`、工具内容读等），本切片不新增能力，也不因为挂了工具附页而放宽任何一项。工具附页本身**不交付**工具参数或结果：需要这些内容的插件必须另行获得 `session.tools.input` / `session.tools.result`。
- 原生静态入口在 Electron 与配对 Web 共用同一份共享实现；目录关闭时客户端不列举、不渲染、不发请求。

## 挂载点

- 挂载位置是真实工具行的共享渲染（`packages/ui/src/v4/ConversationRowView.tsx` 的 `ToolCallRowView`），挂在既有工具摘要行尾（`ToolCallBlock` 的 `summaryTrailing`），与既有的分叉入口并列：
  - 桌面继续由工具摘要行的既有布局承载，不新增第二套排版。
  - 配对手机 Web 复用同一份实现与同一份入口列表，不新增第二套窄屏入口。
- 每个贡献渲染一个紧凑入口（图标，标题作为无障碍名与提示），点击／键盘激活打开本端浮层；浮层正文复用 `NativePluginPanelContent`（与侧栏面板、胶囊、页头、消息操作栏同一渲染器与同一份快照语义）。同一工具行同时最多一个浮层，切换入口先关上一个。
- 工具行同时有 `toolCallId` 和 `assistantTranscriptMessageId` 时才挂载附页入口。`assistantResponseId` 仍用于响应分组和计时，其中可能是 `response:…` 临时键。UI 只用转录归属字段选中消息。缺少归属的旧快照、尚未写入转录的工具行、聚合行和草稿态都隐藏入口。列举仍由有宿主服务上下文的会话级 provider 负责。
- Pi JSONL 拥有助手消息身份。`PiToV4Projector` 按助手响应和完整调用 ID 维护工具行。同一轮的不同响应即使复用完整 ID，也各有独立的行、参数和结果。只有成功的追加通知或活跃分支回放中的助手条目才能发布 `assistantTranscriptMessageId`。提交后用同一行 ID 更新。无增量的响应可在执行时建行，并用当前消息的完整调用 ID 取得已提交归属。重复提交同一条目不产生额外更新。提交前失败、孤立执行事件以及 Bash 历史记录没有助手消息归属时均省略字段。
- 匹配优先使用完整 ID。兼容已有 `fc_…` 流式 ID 与执行端 `callId|fc_…` 的形式时，只在当前响应内将唯一的短 ID 流式候选归并到完整调用。两个完整 ID 即使后缀相同也独立。发布选择器必须同时匹配持久化助手条目及其确切调用 ID。迟到的执行事件可按精确 ID 结算已开始的执行，保留原响应归属与计时，并保留当前响应的活动起点。分支重放从活跃 JSONL 重建投影，无需迁移旧条目。
- 没有工具附页贡献时摘要行尾保持原样：不因为挂了本扩展点而改变既有工具摘要行的布局。

```text
Pi 助手消息结束 → 成功追加 JSONL → 投影为对应工具行发布转录归属
Pi JSONL 活跃分支回放 ─────────→ 投影为对应工具行发布同一归属
桌面 continuous ─────────────→ 行更新 → 入口
配对 Web replayable ────────────→ 行更新 / 恢复快照 → 入口
入口手势 → 冻结双选择器 → 既有 Host 归属与授权复核
```

- 桌面的 `desktop-continuous` 用同一行的实时更新显示入口。配对 Web 的 `web-remote-replayable` 在增量、重连续传或新快照中读取同一个字段。身份随工具行传输，与挂载次数无关。分支重载以当前活跃 JSONL 重新投影，旧快照缺字段时继续隐藏入口。

## 目标冻结

```text
工具摘要行（本端）
  └─ 真实手势 → 冻结目标 = { workspacePath, workspaceIdentity, remoteSessionId,
                            sessionId, messageId, toolCallId, pluginId, contributionId }
        └─ 打开：observe（同一选择器）+ open（同一选择器）一次有界快照
              └─ Host：按冻结的 sessionId + messageId 重新证明消息归属
                       再按工具元数据投影证明 toolCallId 属于该消息 → 快照 / 明确拒绝
```

- 冻结发生在**手势那一刻**：两个身份都取自行该时刻的值；打开后不再读当前选中行、不跟随活动会话或虚拟列表复用变化。行组件被回收成另一条消息／另一次调用、会话切换、端口换代、runtime 换代都**不会**把已打开的浮层重定向到别的目标：重定向只会让读取落下新目标，因此这类变化一律卸载浮层（既有 hook 的重读/卸载语义），并关闭该实例。
- 冻结的不是事实，只是选择器：Host 每次 `open` 都重新证明 `messageId` 属于 `sessionId` 的当前活跃会话、且 `toolCallId` 属于该消息的可见工具调用，重新证明失败就拒绝，不复用上一次的结论，也不缓存任何身份。
- 客户端不持有授权、附件、代次或工具内容：它只把一次真实手势转成一次快照读取，动作仍是一次手势一次 `invoke`。

## Host 侧归属校验

```text
open / observe（slot = session.tool.detail）
  ├─ 严格帧：slot + messageId + toolCallId（缺一按无效帧拒绝）
  ├─ 附件 / 连接代次 / 工作区 / 会话租约 / 安装代次 / session.panel.view（既有校验，不放松）
  ├─ 消息归属（复用 session.message.actions 的证明）
  │    ├─ 会话元数据 → 工作区 key 严格相等
  │    └─ 权威对话源 → 活跃分支消息 id 集合；messageId ∈ 集合 → 继续
  ├─ 工具调用归属（复用 3.4 工具元数据的同一份可见投影）
  │    ├─ 在该消息的可发布工具 part 里找 part.callID === toolCallId
  │    └─ 找到 → verified；否则 unverified
  └─ verified 才交付快照；unverified / 读失败 / 没有校验口 → 稳定错误码，不交付
```

- 校验口由 Host 注入（`createProtocolNativePluginPanel` 追加的最后一个位置参数 `verifySessionTool`），实现是 `native-plugin-session-tool.ts` 的 `resolveNativePluginSessionToolScope`：
  - 消息段直接复用 `resolveNativePluginSessionMessageScope`（`SessionStorePort.getSession` + `createSessionContentSource`），不新开第二条会话读口；
  - 工具段复用 `plugin-session-tools.ts` 的可见投影 `findPluginSessionToolCallProof`（同一份活跃分支、同一份 `shouldHideInvalidToolCallFromProduct` 过滤），只按 `part.callID` 匹配，**不读参数或结果**，也不复制 DTO。
- 工具调用身份沿用 3.3/3.4 的同一表达式：V4 工具行的 `toolCallId` 就是 Pi 的工具 call id，也是内容读 DTO 里 `part.callID` 的值。本切片不为插件新增映射。
- 读失败不等于「没有这次调用」：IO 错误按 Host 稳定错误码收口，不降级成空集合，也不回落到别的消息、会话或工作区。
- 没有注入校验口时该扩展点不可打开：缺读口与未授权同义，不降级成"不校验就交付"。

## 执行边界（本切片的已验证缺口）

- 工具附页**不接受声明 `runner` 的贡献**：`resolvePanelContribution` 在该扩展点上直接不把这类贡献当作可展示候选，因此既不会被列举，也不可能签发出执行实例。
- 原因是硬约束而非临时折中：本切片不新增"把选中工具调用交给插件"的读授权或动作作用域（不得自行扩大能力面），所以 runner 即便执行也**无法知道用户点的是哪个工具调用**；此时允许执行等于把"这次工具调用的操作"做成一个无法兑现的承诺。可见的边界是「先展示声明视图，不执行」。
- 静态贡献仍按既有快照语义渲染，动作按声明显示但全部禁用（`runner` 句柄缺失即不可触发），与其它静态挂载点一致。
- 后续若要开放执行，需要先定义能证明"本次手势选中的工具调用"这一事实的读/动作契约（例如以绑定 `(messageId, toolCallId)` 进入 `hostRead` 的作用域），并按 1.4 的实例与限额规则落地；本条不预留字段、不提前发布形状。

## 协议选择器

- V4 工具行通过共享运行时 schema 验证可选的 `assistantTranscriptMessageId`。字段存在时须是非空、最长 200 字符且符合 Host 消息选择器形状的字符串。缺省兼容历史帧。它是内部行数据，插件面板请求继续使用既有 `messageId` / `toolCallId`。
- 共享协议（`packages/shared/src/picode-protocol/native-plugin-panel.ts`）：
  - `NATIVE_PLUGIN_PANEL_SLOTS` 新增 `session.tool.detail`；缺省仍是 `session.panel`。
  - `open` / `observe` 新增可选 `toolCallId`（不透明 ID，上限与其它 ID 一致）。该字段**只**允许与 `slot: "session.tool.detail"` 同时出现，且该扩展点上**必须**出现；其它扩展点带 `toolCallId`、该扩展点缺 `toolCallId` 都按无效帧拒绝。
  - `messageId` 的配对规则扩为两个扩展点：`session.message.actions` 必须给；`session.tool.detail` 也必须给（消息证明与工具证明共用同一份消息身份）。
  - `list` 不接受 `messageId` / `toolCallId`（列举回答"本会话有哪些工具附页贡献"，与某个工具行无关）；`invoke` / `close` / `release` 仍只认打开时签发的实例与水位，没有扩展点与目标字段，因此不能改投别的目标。
  - `await` 只认自己拿到的水位，不带两个选择器：水位已经绑定到那次 `observe` 的附件、工作区、会话、扩展点、插件与贡献。
- 帧里的 `messageId` / `toolCallId` 由渲染器冻结后经 Host 端口 facade 写入，插件侧没有入口；Host 只把它们当选择器，身份、作用域、授权与附件仍由 facade 推导。

## 生命周期与所有者

```text
会话边界 provider ── 列举一次（slot = session.tool.detail）──> 投影进 context
        │
工具摘要行（每条工具调用）── openId + 冻结 (messageId, toolCallId)（客户端状态）──┐
                                                    └─ open：observe 一次 + 快照一次
受信端口（既有会话面板入口）→ CLI 活会话作用域 → 已装配代次的静态贡献
浮层正文 ← 有界声明树（无可执行句柄）
```

- 列举与打开复用 `useNativePluginPanelList` / `useNativePluginPanelSnapshot` 与 `requestNativePluginSessionPanel`：同一受信端口、同一附件与连接代次、同一安装代次、同一迟到结果丢弃与 runtime 换代规则。
- 列举是**会话级的一次读取**：`NativePluginToolDetailProvider` 在会话边界上列举一次并投影进 context，每条工具行只消费这份投影，因此请求数与工具行数无关。打开只在真实手势展开时发生一次；关闭浮层不发额外写入，不重试、不重放。
- 换会话、换工作区、端口换代、runtime 换代或撤销 `session.panel.view` 都卸载浮层并丢弃迟到的打开回执；已展示过的事实不写回宿主。

## 未装配边界（fail closed）

- 扩展点只认 Host 回报：列举结果里 `slot` 缺失或与本挂载点不符的项一律不投影，侧栏 `session.panel`、胶囊、页头、工具条与消息操作贡献不会被错挂进工具附页。
- 客户端还要求目录把该扩展点标为已装配（`getPluginUiSlot(slot).supported`）；目录关闭时三处（列举、渲染、请求）都不发生。**当前公开目录仍为 `supported: false`**，翻成可用需要真实 Electron 与配对 Web 的 ZIP 安装与授权验收。
- 远端连接与远端身份沿用既有作用域判定：端口对远端返回 `unsupported-scope`，hook 因此在本地作用域之外不发请求。

## 可用性

无 MCP 声明的验收 ZIP 由 `openspec/changes/add-native-plugin-platform/fixtures/native-tool-detail/build.py` 生成。样包包含一个静态工具附页贡献与一个声明 `runner` 的同扩展点贡献：后者不应出现在列举里，执行回执计数应保持为零。Windows Electron 和 390 × 844 的配对 Chrome 已安装该无 MCP ZIP。两端均从真实工具调用分组展开工具行，打开了静态附页，确认动作禁用且 runner 贡献未列举。ZIP SHA-256 为 `8f80af08af399bb68c93a68ceb58759d865a23dd41eb9f32b3c016ace314d891`，截图位于 `D:/tmp/picode-native-acceptance/navigation/tool-desktop.png` 与 `tool-web.png`。该扩展点只在隔离候选的 SDK 目录启用。

实时投影修复后的独立复验先配对手机，再由桌面提交新的工具调用。Electron 和配对 Web 从同一次调用打开静态附页，runner 对照贡献未列举。桌面撤销 `session.panel.view` 后，配对 Web 重连仍能看到工具行，但附页入口已隐藏。Agent SHA-256 为 `7fd9c947835768e26afa8625a28475c152e7844fe995361ade5e2cac0ccf0e32`。验收日志为 `D:/tmp/picode-native-acceptance/navigation/tool-live-verify.log`，截图为 `tool-live-desktop.png` 与 `tool-live-web.png`。

### 剩余支持需求
- 声明 `runner` 的执行契约：需要先定义"本次手势选中的工具调用"进入 `hostRead` / 动作作用域的方式；当前不预留字段。
- 页面渲染器（`renderer: "page"`）：目录已发布该形状，但本切片的共享挂载点只接受 `native` 静态声明，页面路径仍走既有独立页能力。
- 长会话虚拟列表的行回收／重挂未实测；目标冻结由渲染器用例覆盖，真实手势留待双端实测。

## 验收

- 回归覆盖共享快照和增量的字段校验、两个投递 profile 下工具行在提交前后的更新、只含工具调用的助手消息、迟到工具状态和冷回放。实时验证同轮的流式、无增量与中止未提交响应复用完整 ID 时，各行独立保留归属与状态。冷回放验证 `a|shared`、`b|shared` 及再次出现的 `a|shared` 分别匹配自己的助手条目和结果。实时和回放行中的选择器均须通过真实 JSONL 的 Host 归属证明，临时响应键须失败。共享 UI 回归覆盖旧行隐藏入口、提交后在同一行显示入口，以及状态更新后打开时发送正确的双选择器。
- `packages/shared/src/picode-protocol/native-plugin-panel.test.ts`：`session.tool.detail` 进入 `list` / `open` / `observe` 白名单；`open` / `observe` 必须同时带 `messageId` 与 `toolCallId`；其它扩展点带 `toolCallId`、该扩展点缺任一选择器、`list` / `invoke` / `close` / `await` / `release` 带两个选择器全部拒绝。
- `apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-panel.test.ts`：按该扩展点列举与打开；消息证明口单独存在不足以打开工具附页；复合证明口缺失／读失败／回答 `unverified`／回错身份时拒绝且不交付快照；声明 `runner` 的贡献不进入列举也不能打开；撤权后列举与打开一起失效。
- `apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-session-tool.test.ts`：真实会话元数据 + 工作区限定转录下证明工具调用属于冻结消息；消息存在但调用不属于它、调用不存在、别的会话、跨工作区与远端身份全部 `unverified`；形状不对的选择器不进入读取；读失败上抛而不是当成"没有这次调用"。
- `packages/ui/src/native-plugin-panel/domain/sessionSlot.test.ts`：该扩展点投影只接受 Host 回报为本扩展点的项，目录未宣告时 `isNativePluginSessionMountSupported` 为 false。
- `packages/ui/src/native-plugin-panel/components/NativePluginToolDetailItems.test.tsx`：草稿态、无消息身份、无工具调用身份、无服务上下文与目录未宣告时都不挂载也不列举；会话边界只列举一次、两条工具行共用同一份投影，且只投影本扩展点；入口为图标 + 无障碍标题；打开时用**手势那一刻冻结的**两个身份读取一次快照。
- `packages/ui/src/native-plugin-panel/domain/panelObservation.test.ts`：`observe` / `open` 携带同一份 `messageId` 与 `toolCallId`，`await` / `release` 不带。
