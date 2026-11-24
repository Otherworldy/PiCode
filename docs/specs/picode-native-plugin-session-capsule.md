# 会话状态胶囊的原生插件扩展点

本规范覆盖 OpenSpec `add-native-plugin-platform` 2.1 的胶囊切片：`session.capsule.entry`（收起态胶囊里的入口）与 `session.capsule.body`（展开态胶囊里的正文）在共享 UI 中的挂载、动作投影与生命周期。共享 UI 只做投影与呈现，会话、授权、安装代次与执行实例仍由既有 Host 端口拥有。

## 挂载点

- 入口：`packages/ui/src/v4/ConversationStatusPanel.tsx` 的收起态摘要行旁，`NativePluginCapsuleEntryItems` 与宿主摘要行同排；宿主摘要行、胶囊壳高度与既有内容优先级不变。
- 正文：同一文件的展开态区块容器内，`NativePluginCapsuleBody` 排在既有 Git／Goal／Plan／后台任务／Agent 区块之后。
- 两者都只在会话视图（`SessionPane` 非草稿态）里出现，胶囊入口与正文的目标由 `workspacePath`、`workspaceIdentity`、`remoteSessionId` 与 `parentSessionId`（活会话 ID）给出；`SessionPane` 把既有 `remoteSessionId` 传给状态面板，配对手机沿用会话面板同一条端口路由规则。

胶囊壳是否出现仍由既有宿主内容决定（`model.hasContent` 或已结束子代理计数）。插件入口不单独拉出胶囊壳，也不改变收起／展开的既有交互。

## 生命周期与所有者

```text
状态面板（本端）── 选中胶囊贡献（客户端状态）──┐
                                          ├─ 收起态：入口列举一次有界快照
                                          └─ 展开态：按选中的贡献打开一次快照
受信端口（既有会话面板入口）→ CLI 活会话/已存会话作用域 → 已装配代次的贡献
入口列表 ← 有界快照名单（只取 host 回报的 slot）   正文 ← 有界声明树 + runner 实例句柄
```

- 列举与打开复用既有会话面板入口 `requestNativePluginSessionPanel` 与 `useNativePluginPanelList` / `useNativePluginPanelSnapshot`：同一受信端口、同一附件与连接代次、同一安装代次、同一迟到结果丢弃与 runtime 换代规则，不新增第二条读取路径、不新增缓存。
- 上述列举与打开只在目录宣告该扩展点已装配时发生（见下节）；未宣告时两处挂载点都不发请求。
- 入口列表与既有 "打开标签页" 面板入口各自列举一次（同一端口，无共享缓存）。正文不另外列举，只按选中的贡献打开。
- 开合、选中与焦点属于各客户端：状态面板持有 `capsuleContribution`，收起、卸载、换会话或端口换代即卸载正文，由既有 hook 关闭 runner 实例句柄；不跨端同步，也不写回宿主。
- 正文的可触发动作只来自本次快照的 runner 授权子集（`selectNativePluginPanelAllowedActions`），渲染器仍是 `NativePluginUiView`，静态贡献保留文案但全部禁用，`session.panel.view` 不因胶囊挂载扩大成会话读取或动作权限。

## 未装配边界（fail closed）

- 胶囊贡献只认 Host 回报的扩展点：`NativePluginCapsuleRef.slot` 来自列举结果，缺乏该字段或与该扩展点不符的项一律不投影。侧栏 `session.panel` 贡献不会被复用成胶囊内容。
- 客户端还要求目录把该扩展点标为已装配（`getPluginUiSlot(slot).supported`）。目录对 `session.capsule.entry` / `session.capsule.body` 保持 `supported: false` 时入口不列举、正文不挂载，也不发请求：胶囊区域存在但为空，与「未接通的入口不显示可用」一致。
- 草稿态（`sessionId === null`）、没有宿主服务上下文（静态渲染、Web 无宿主能力）与收起态都不挂载正文。
- 胶囊入口与正文不做本地权限推断：未授权、撤权、旧代次与不可读的贡献只由 Host 按现有绑定裁决，客户端不缓存授权集合。

## Host 端口与客户端选择器

列举与打开的扩展点是请求里的显式选择器，不由客户端从贡献意图推断：

- 共享协议（`packages/shared/src/picode-protocol/native-plugin-panel.ts`）的 `list`／`open` 带可选 `slot`：缺省即 `session.panel`（旧调用方语义不变），白名单只有 `session.panel`、`session.capsule.entry`、`session.capsule.body`；`zcodeNativePluginPanelTargetSchema` 继续是 strict，调用方仍不能自报附件、身份或授权。`invoke`／`close` 只认打开时签发的实例，没有 slot 字段，因此不会改投其它扩展点。
- 回执的贡献引用逐项回报解析后的 `slot`（可选字段）：客户端只投影 Host 实际回报为该扩展点的项。
- Host（`apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-panel.ts`）用请求的 slot 取代固定 `session.panel`：列举与打开都只在该扩展点内裁决，打开另一个扩展点的贡献回答 `plugin_capability_unsupported`。附件、活会话／已存会话作用域、安装代次与 `session.panel.view`／`session.panel.run` 授权裁决全部不变，slot 不派生会话读取或动作权限。
- 端口 facade 与 `packages/services/src/picode-agent/nativePluginPanel.ts` 随放宽后的 strict target 原样转发放宽后的 operation：没有新增身份入口，远端工作区仍判 `unsupported-scope`。
- 客户端 hook 只在调用方给出扩展点时把它写进 `list`／`open`：胶囊入口列举 `session.capsule.entry`，胶囊正文打开 `session.capsule.body`；侧栏「打开标签页」入口不写该字段，保持 `session.panel` 缺省语义。

## 入口到正文的显式绑定

注册表要求同一插件的贡献 ID 唯一（重复 ID 的条目整条丢弃），所以入口与正文必须是两条不同的贡献；把入口自己的 ID 当正文目标必然解析不到。绑定只走清单里的显式字段，客户端不从标题、顺序或其它声明推断。

```text
清单：entry(id=capsule-entry, bodyContributionId=capsule-body) ─┐
      body (id=capsule-body, slot=session.capsule.body)        ├─ 同一清单 = 同一插件 = 同一安装副本
清单校验（SDK）→ 目标存在、kind=ui、slot=session.capsule.body │
Host 列举（同一装配记录 + 本次请求重新裁决 session.panel.view）→ 回执 bodyContributionId
客户端展开 → open(contributionId=capsule-body, slot=session.capsule.body)
```

- 字段归属：`bodyContributionId` 只允许出现在 `session.capsule.entry` 的 `kind: "ui"` 贡献上，必须是合法贡献 ID。其它扩展点声明该字段按非法条目整条拒绝，不做“忽略字段继续用”的降级。
- 清单级校验（`parsePluginContributions` 的后置校验）：目标必须出现在同一份 `contributions.entries` 里，是 `kind: "ui"` 且 `slot: "session.capsule.body"`。同一份清单就是同一插件、同一安装副本，因此跨插件引用与跨代次引用都无法解析，一律拒绝。目标缺失、指向另一个入口或指向除正文外的扩展点时记录 `plugin_contribution_invalid` 错误并丢弃该入口贡献，同一清单里的其它贡献照旧生效。
- Host 列举（`listPanels`）：入口项上的 `bodyContributionId` 只在下列条件同时成立时回报——目标贡献在同一装配记录（同一 `viewId`，即同一安装代次）、自身仍是可展示的正文（`session.panel.view`、`session` 作用域、可渲染的 native 视图），并且本次请求内仍按 `withTemporaryBinding` 复核通过（撤权、旧代次与未授权都在这里重新裁决）。任一条件不成立就不列举该入口：胶囊里不出现“点开是空的”入口，也不把旧的入口到正文映射交给客户端。
- 回执字段：共享协议的列举项新增可选 `bodyContributionId`，与 `slot` 一样只由 Host 派生；客户端不把它当授权，只当这次展开要打开的正文贡献 ID。
- 客户端展开：`resolveNativePluginCapsuleBodyRef` 只在引用确属 `session.capsule.entry`、`bodyContributionId` 非空且不等于入口自身 ID 时返回正文目标（插件沿用入口的 `pluginId`），其它情况返回 `null`——正文不挂载、不发请求。展开用该目标 ID + `session.capsule.body` 走既有 `open`；`invoke`／`close` 仍只认打开时签发的实例。

## 可用性

两个胶囊扩展点已在目录标记为可用。Electron 与配对手机均通过真实 ZIP 的入口、正文和动作验收。证据见 [双渲染器 ZIP 验收](../../openspec/changes/add-native-plugin-platform/dual-renderer-zip-acceptance.md)。

## 验收

- `packages/ui/src/native-plugin-panel/domain/capsule.test.ts`：只投影 Host 回报为该扩展点的贡献；无 `slot` 时为空；确定性排序与去重；目录未宣告时不渲染；入口只取回执的 `bodyContributionId`（缺字段、等于入口自身 ID、非入口扩展点时返回 `null`），测试构建内切换 `supported` 后仍只打开正文。
- `packages/ui/src/native-plugin-panel/domain/panelRequest.test.ts`：显式扩展点写进 `list`／`open` 请求，缺省不发该字段，`invoke`／`close` 不改投扩展点。
- `packages/ui/src/native-plugin-panel/components/NativePluginCapsuleEntryList.test.tsx`：每个胶囊贡献一个入口、标题可截断而来源可见、选中态只标注当前入口、空列表不渲染、无障碍名称同时给出插件与标题。
- `packages/ui/src/native-plugin-panel/components/NativePluginCapsuleBody.test.tsx`：草稿态、收起态与无服务上下文都不挂载正文；正文只接受入口回执里的正文贡献 ID。
- `packages/ui/src/v4/ConversationStatusPanel.capsule.test.tsx`：没有胶囊贡献时摘要行与既有区块保持不变，两处挂载点都不渲染。
- `packages/shared/src/picode-protocol/native-plugin-panel.test.ts`：选择器白名单与缺省语义、`invoke`／`close` 不接受 slot、回执逐项回报 slot 且缺省仍可解析；列举项的 `bodyContributionId` 可选且只接受合法贡献 ID 形状。
- `apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-panel.test.ts`：按 slot 列举与打开、跨扩展点打开被拒、缺省仍裁决 `session.panel`，附件／会话租约／授权裁决不变；入口与正文使用不同 ID 时列举回执带 `bodyContributionId`，正文缺失、跨插件、错误扩展位、撤权与旧代次都不列举该入口且不回报绑定；两份独立安装各带多条 `session.panel` 贡献时，列举按插件 ID、再按贡献 ID 稳定排序（跨插件与插件内），与安装记录顺序和清单声明顺序无关，同一装配代重复读取得到同一顺序。
- `apps/picode-cli/packages/plugin-sdk/src/contributions/parse.test.ts`：`bodyContributionId` 只允许出现在胶囊入口；目标必须是同一清单里的正文贡献；未声明、错误扩展位与非 UI 目标均记录错误并丢弃该入口。

客户端测试使用两种目录替身验证支持胶囊的 Host 和旧 Host。

### 胶囊正文的浏览器回归（task 2.2 切片）

组件单测跑在 SSR 里，无法产生真实手势、焦点与计算样式。因此胶囊的真实交互语义由
`node packages/ui/test/native-plugin-panel-browser.mjs` 的胶囊场景（`?capsule=1`）覆盖：真实 Electron
渲染进程挂载真实的 `NativePluginCapsuleEntryItems` 与 `NativePluginCapsuleBody`，只把 Agent 服务端口换成
与侧栏面板同一份受控桩，被测的组件、hook、渲染器与主题样式都来自仓库实现。

- 扩展点显式：入口列举写 `slot: "session.capsule.entry"`；展开后的打开写 `slot: "session.capsule.body"`
  并使用入口回执里的 `bodyContributionId`，`invoke` 不带 `slot`（续帧只认打开时的实例）。
- 真实键盘手势：Tab 依次聚焦胶囊入口与正文里的控件，入口 Enter 只切换本端选中（不产生调用），
  正文按钮的 Enter 只产生**一次** `invoke`；在途期间再次 Enter 或程序化点击都不产生第二次写入。
- 错误回执可见：`error`／`rejected` 结算渲染 `role="alert"` 的宿主文案与稳定错误码，动作恢复可触发；
  渲染器不重试、不重放，也不把错误改写成成功。
- 主题令牌：用仓库已安装的 `tailwindcss` 现场编译 `packages/ui/src/styles.css`（仅去掉未解析的
  `@import`／`@plugin`／`@source`）与正文实际用到的类名，注入后切换 `html` 的
  `theme-zai-light` / `dark theme-zai-dark`：语义令牌与渲染元素的计算颜色随之变化，而 DOM 结构、
  `data-phase` 与调用记录不变——换主题不是手势，也不触发重读或重放。
- 不声称：真实配对手机、ZIP 安装、Host 侧授权与动作通道，也不替代任务 2.2 的产品 E2E。
