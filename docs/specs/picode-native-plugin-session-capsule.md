# 会话状态胶囊的原生插件扩展点

> **已替代（历史切片记录）**：旧 `nativePlugin/panel`、`session.capsule.entry` 与 `session.capsule.body` 已由统一 `nativePlugin/gui` 下的 `session.capsule.badge`、`session.capsule.section` 与 `appearance: "inline"` 取代。最新开发指南见 [PiCode 原生插件开发指南](../picode-native-plugin-capabilities.md)。

本规范覆盖 OpenSpec `add-native-plugin-platform` 2.1 的胶囊切片：`session.capsule.entry`（收起态胶囊里的入口）、`session.capsule.body`（展开态胶囊里由入口选中的正文）与 `session.capsule.section`（展开态胶囊里自动显示的独立区块）在共享 UI 中的挂载、动作投影与生命周期。共享 UI 只做投影与呈现，会话、授权、安装代次与执行实例仍由既有 Host 端口拥有。

## 挂载点

- 入口：`packages/ui/src/v4/ConversationStatusPanel.tsx` 的收起态摘要行旁，`NativePluginCapsuleEntryItems` 与宿主摘要行同排；宿主摘要行、胶囊壳高度与既有内容优先级不变。
- 正文：同一文件的展开态区块容器内，`NativePluginCapsuleBody` 排在既有 Git／Goal／Plan／后台任务／Agent 区块之后。
- 展开区块：同一展开态容器内、正文之前的 `NativePluginCapsuleSections`，每条贡献一个与内置区块并列的独立区块，随胶囊展开自动显示（见下文「胶囊展开区块」）。
- 三处都只在会话视图（`SessionPane` 非草稿态）里出现，胶囊入口与正文的目标由 `workspacePath`、`workspaceIdentity`、`remoteSessionId` 与 `parentSessionId`（活会话 ID）给出；`SessionPane` 把既有 `remoteSessionId` 传给状态面板，配对手机沿用会话面板同一条端口路由规则。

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
- 客户端还要求目录把该扩展点标为已装配（`getPluginUiSlot(slot).supported`）。目录对 `session.capsule.entry` / `session.capsule.body` / `session.capsule.section` 保持 `supported: false` 时对应挂载点不列举、不挂载，也不发请求：胶囊区域存在但为空，与「未接通的入口不显示可用」一致（展开区块当前就是这一状态）。
- 草稿态（`sessionId === null`）、没有宿主服务上下文（静态渲染、Web 无宿主能力）与收起态都不挂载正文。
- 展开态按**真实渲染状态**判定（`isConversationStatusPanelExpanded`）：显式 `panel` 直接算展开；`auto` 由 conversation
  container query 在 CSS 里裁决，客户端只测展开区是否真的参与布局（`display: none` 时宽度为 0）。窄屏被隐藏的
  `auto` 胶囊因此不列举、不打开、不观察——否则用户看不见的胶囊会一直占着 runner 实例和观察水位。
- 胶囊入口与正文不做本地权限推断：未授权、撤权、旧代次与不可读的贡献只由 Host 按现有绑定裁决，客户端不缓存授权集合。

## Host 端口与客户端选择器

列举与打开的扩展点是请求里的显式选择器，不由客户端从贡献意图推断：

- 共享协议（`packages/shared/src/picode-protocol/native-plugin-panel.ts`）的 `list`／`open` 带可选 `slot`：缺省即 `session.panel`（旧调用方语义不变），白名单只有 `session.panel`、`session.capsule.entry`、`session.capsule.body`、`session.capsule.section`、`session.header`、`session.composer.toolbar`、`session.message.actions`；`zcodeNativePluginPanelTargetSchema` 继续是 strict，调用方仍不能自报附件、身份或授权。`invoke`／`close` 只认打开时签发的实例，没有 slot 字段，因此不会改投其它扩展点。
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

## 胶囊展开区块（`session.capsule.section`）

胶囊展开后自动显示的独立插件区块，与 Git、Goal、Plan、后台任务、Agent 等内置区块并列。它与入口到正文的绑定是两条互不替代的路线：入口仍需用户点选才打开 `session.capsule.body`，展开区块不需要任何选中，胶囊一展开就按该扩展点列举并各自挂载。

```text
胶囊展开 ── list(slot=session.capsule.section) ── 每条回报项一个区块
                                             └─ open(该贡献, slot=session.capsule.section)
入口点选 ── open(bodyContributionId, slot=session.capsule.body)   ← 既有路径不变
```

- 挂载点：`ConversationStatusPanel` 展开态区块容器内，`NativePluginCapsuleSections` 排在 Agent 区块之后、选中的正文之前。收起态不挂载，草稿态与无宿主服务上下文也不挂载。
- 生命周期：列举复用 `useNativePluginPanelList`，每个区块复用 `useNativePluginPanelSnapshot` 与 `NativePluginPanelContent`；同一受信端口、同一附件与连接代次、同一安装代次、同一迟到结果丢弃与 runtime 换代规则，不新增读取路径、不新增缓存。收起、换会话或卸载后到达的打开回执不写进视图，其签发的实例句柄立即关闭（静态快照只归还自己那份观察水位），因此不会留下无人引用的实例或观察。
- 授权：与入口／正文同一套裁决。列举与每个区块的快照都按 `session.panel.view` 在 Host 侧逐条复核；可触发动作只来自本次快照的 runner 授权子集，静态贡献保留文案但全部禁用。展开区块不派生 `session.read`、动作权限或任何新能力。
- 有界：自动挂载的区块数有上限（`NATIVE_PLUGIN_CAPSULE_SECTION_LIMIT`），条目按插件 ID、再按贡献 ID 确定性排序后取前若干条，不制造“打开即空缺”的区块。
- 预算保留：runner 实例是整端共享的一份额度（`NATIVE_PLUGIN_PANEL_RUNNER_INSTANCE_LIMIT`，Host 注册表的上限与它同源），侧栏面板、胶囊正文与展开区块都从里面取。展开区块上限一律 `预算 - NATIVE_PLUGIN_CAPSULE_SECTION_RESERVED_INSTANCES`，因此自动挂载永远吃不掉用户显式打开的入口→正文的额度；静态区块照常渲染，且不占实例预算。
- fail closed：投影只认 Host 回报为该扩展点的项。没有 `slot` 的回执、侧栏 `session.panel`、胶囊入口与正文贡献都不会被错挂成展开区块。
- 开合属于各客户端：展开状态本身由既有胶囊交互决定，不跨端同步，也不写回宿主。

## 可用性

胶囊入口与正文已在目录标记为可用，Electron 与配对手机均通过真实 ZIP 的入口、正文和动作验收，证据见 [双渲染器 ZIP 验收](../../openspec/changes/add-native-plugin-platform/dual-renderer-zip-acceptance.md)。

`session.capsule.section` 的白名单、清单校验、Host 列举与打开、共享 UI 挂载已接通。下方记录了 Electron 与配对 Web 的 ZIP 验收。公开目录目前保持 `supported: false`，因此普通构建跳过区块的列举和挂载。

## 验收

- `packages/ui/src/native-plugin-panel/domain/capsule.test.ts`：只投影 Host 回报为该扩展点的贡献；无 `slot` 时为空；确定性排序与去重；目录未宣告时不渲染；入口只取回执的 `bodyContributionId`（缺字段、等于入口自身 ID、非入口扩展点时返回 `null`），测试构建内切换 `supported` 后仍只打开正文；展开区块只取 `session.capsule.section` 且按上限截断，上限与共享 runner 实例预算的差额等于显式保留量，生产目录里该扩展点仍为不可用。
- `packages/ui/src/native-plugin-panel/domain/panelRequest.test.ts`：显式扩展点写进 `list`／`open` 请求，缺省不发该字段，`invoke`／`close` 不改投扩展点。
- `packages/ui/src/native-plugin-panel/components/NativePluginCapsuleEntryList.test.tsx`：每个胶囊贡献一个入口、标题可截断而来源可见、选中态只标注当前入口、空列表不渲染、无障碍名称同时给出插件与标题。
- `packages/ui/src/native-plugin-panel/components/NativePluginCapsuleBody.test.tsx`：草稿态、收起态与无服务上下文都不挂载正文；正文只接受入口回执里的正文贡献 ID。
- `packages/ui/src/native-plugin-panel/components/NativePluginCapsuleSections.test.tsx`：草稿态、收起态、无服务上下文与目录未宣告可用都不挂载展开区块；宣告可用后按 `session.capsule.section` 列举一次，每条贡献一个区块并按上限截断，区块内动作仍只来自快照授权子集。
- `packages/ui/src/v4/ConversationStatusPanel.capsule.test.tsx`：没有胶囊贡献时摘要行与既有区块保持不变，入口、正文与展开区块三处挂载点都不渲染；目录宣告可用且服务上下文就绪时，自动模式窄屏隐藏的胶囊只列举入口，展开区块与正文一律不发请求，显式展开则按 `session.capsule.section` 列举一次。
- `packages/ui/src/v4/conversationLayout.test.ts`：展开态只按真实渲染状态裁决——显式 `panel` 为展开、`mini` 一律不算展开、`auto` 按实测布局宽度（0 即窄屏隐藏）。
- `packages/ui/src/native-plugin-panel/domain/panelObservation.test.ts`：卸载／收起后迟到的打开回执立即关闭其中的 runner 实例，静态快照只归还水位、不额外发关闭帧。
- `packages/shared/src/picode-protocol/native-plugin-panel.test.ts`：选择器白名单与缺省语义、`invoke`／`close` 不接受 slot、回执逐项回报 slot 且缺省仍可解析；列举项的 `bodyContributionId` 可选且只接受合法贡献 ID 形状；展开区块在 `list`／`open`／`observe` 上被接受，`invoke`／`close` 仍不带扩展点。
- `apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-panel.test.ts`：按 slot 列举与打开、跨扩展点打开被拒、缺省仍裁决 `session.panel`，附件／会话租约／授权裁决不变；入口与正文使用不同 ID 时列举回执带 `bodyContributionId`，正文缺失、跨插件、错误扩展位、撤权与旧代次都不列举该入口且不回报绑定；两份独立安装各带多条 `session.panel` 贡献时，列举按插件 ID、再按贡献 ID 稳定排序（跨插件与插件内），与安装记录顺序和清单声明顺序无关，同一装配代重复读取得到同一顺序；展开区块按同一份授权单独列举与打开，跨扩展点打开被拒，撤权后不再列举也不再打开。
- `apps/picode-cli/packages/plugin-sdk/src/contributions/parse.test.ts`：`bodyContributionId` 只允许出现在胶囊入口；目标必须是同一清单里的正文贡献；未声明、错误扩展位与非 UI 目标均记录错误并丢弃该入口。

客户端测试使用两种目录替身验证支持胶囊的 Host 和旧 Host。

### Capsule 2.1 ZIP 双端验收步骤

从仓库根目录构建夹具并检查 ZIP。默认构建仍生成原有 session slots 夹具。

```bash
python openspec/changes/add-native-plugin-platform/fixtures/native-session-slots/build.py --capsule D:/tmp/picode-native-acceptance/native-capsule-section-probe-1.0.0.zip
python -m zipfile -t D:/tmp/picode-native-acceptance/native-capsule-section-probe-1.0.0.zip
openspec validate add-native-plugin-platform --strict
```

本机 Electron 41.0.3 路径可用 `node -p 'require("electron")'` 定位。已安装应用位于 `D:/Programe/PiCode/PiCode.exe`，随包 Web 位于 `D:/Programe/PiCode/resources/mobile-web`。这两份已安装产物可供定位历史验收环境，新证据须来自含本次代码的构建。使用以下命令启动仓库开发运行时及其配对 Web 静态产物。

```bash
export ZCODE_DESKTOP_HOME_DIR=D:/tmp/picode-native-acceptance/capsule-2.1/home
export ZCODE_DESKTOP_USER_DATA_DIR=D:/tmp/picode-native-acceptance/capsule-2.1/electron
export ZCODE_DESKTOP_SESSION_DATA_DIR=D:/tmp/picode-native-acceptance/capsule-2.1/session
export ZCODE_DATA_BASE_DIR=D:/tmp/picode-native-acceptance/capsule-2.1/data
export ZCODE_STORAGE_DIR=D:/tmp/picode-native-acceptance/capsule-2.1/cli
export ZCODE_SESSION_DB_PATH="$ZCODE_STORAGE_DIR/session.sqlite"
export PI_CODING_AGENT_DIR=D:/tmp/picode-native-acceptance/capsule-2.1/pi-agent
export ZCODE_MOBILE_REMOTE_WEB_ROOT=D:/tmp/picode-native-acceptance/capsule-2.1/web
mkdir -p "$ZCODE_DESKTOP_HOME_DIR" "$ZCODE_DESKTOP_USER_DATA_DIR" "$ZCODE_DESKTOP_SESSION_DATA_DIR" "$ZCODE_DATA_BASE_DIR" "$ZCODE_STORAGE_DIR" "$PI_CODING_AGENT_DIR" "$ZCODE_MOBILE_REMOTE_WEB_ROOT"
pnpm --filter @picode/web build --outDir "$ZCODE_MOBILE_REMOTE_WEB_ROOT"
pnpm dev:desktop
```

主代理执行实际浏览器操作。历史工具 `D:/tmp/picode-native-acceptance/verify-session-slots.mjs` 可参考其 Electron CDP `9229`、从「手机远程控制」取产品 LAN 链接、Playwright Chrome `iPhone 14` 配对及会话定位流程。它的 `pair` 场景验证页头与工具栏，胶囊验收按下面步骤操作。若要自动填写 Electron 原生 ZIP 文件选择框，可用同目录的 `select-win32-dialog.ps1`，传入 `-SelectPath` 和上面 ZIP 的绝对路径。

1. 先打开测试工作区，再在 Electron 打开「设置 → 插件 → 已安装 → 从本地安装 → ZIP 文件」。在审查中核对 `native-capsule-section-probe@picode-local` v1.0.0 与 `session.panel.view`、`session.panel.run`，选择安装并授权，在已安装详情确认当前工作区的授权为 `2/2`。打开该工作区中的活会话，确认胶囊已有一项宿主内容，例如 Goal 或 Plan。收起时 `[data-testid="chat-summary-panel"]` 的 `data-state` 为 `collapsed`。
2. 在 Electron 用「手机远程控制」生成新 LAN 链接，用手机 Chrome 或 iPhone 14 视口打开并完成配对。在 Web 侧打开桌面同一工作区、同一会话。保持两个客户端连到同一个桌面 Host。
3. 先用当前目录的正常构建跑负向场景。在两端点击宿主摘要行展开胶囊，确认静态区块和动作区块均缺席。若采集 Host 路由事件，确认没有 `slot=session.capsule.section` 的 `list` 或 `open`。收起后点「ZIP 胶囊旧入口」，确认只打开「ZIP 旧入口只打开这段绑定正文。」，点击「记录旧正文动作」应新增一条 `capsule-body` 回执。
4. 正向场景使用隔离的 Electron 与配对 Web 渲染产物，仅在这两份目录中启用 `session.capsule.section`。Agent Host 通过共享白名单接受该扩展点并独立复核授权。可复用步骤 1 的安装与授权，在新构建中重新配对。记录开始前的回执行数，先在 Electron 点击宿主摘要行展开。无需点击旧入口，应同时看到「ZIP 静态区块已自动挂载。」和独立的「ZIP 自动动作区块」，此时旧正文仍缺席，回执没有新增，Web 仍收起。用真实鼠标点击一次「记录胶囊区块动作」，确认无错误提示且恰好新增一条 `section-runner` 回执。收起后确认两区块卸载，再展开确认恢复且未重放动作。
5. 保持 Electron 收起，在 Web 用同样步骤分别验证自动挂载、无预先执行、真实点击一次和收起再展开。两端分别收起后点击旧入口，核对 `capsule-body` 仅由入口打开并与两个独立区块同时存在，再分别点击旧正文动作，确认每端恰好新增一条 `capsule-body` 回执。回执保存在 `D:/tmp/picode-native-acceptance/capsule-section-receipts.jsonl`，可用 `tail -n 8 D:/tmp/picode-native-acceptance/capsule-section-receipts.jsonl` 核对。保存两端截图、回执增量及构建标识，生产目录的发布门槛以这两端的完整 ZIP 证据为准。

区块的选择器是 `[data-testid="native-plugin-capsule-section"]`，其 `data-capsule-section` 分别以 `/section-static`、`/section-runner` 结尾。入口用 `[data-capsule-entry$="/capsule-entry"]`，正文用 `[data-testid="native-plugin-capsule-body"][data-capsule-contribution$="/capsule-body"]`。

### Capsule 2.1 ZIP 双端验收记录

Electron 41.0.3 与 Chrome 的 iPhone 14 视口经产品 LAN 配对，打开同一隔离工作区的活会话。ZIP 的 SHA-256 为 `3db8af97e21e0a28e3183b468643168dab12e8beb6fcd55bf2fab15874169d13`。正向构建使用隔离的 SDK 目录副本及 Web 构建，SDK 目录文件与 Web 入口脚本的 SHA-256 分别为 `02440ee1e2ff66f79b72dae8b1092fde5f07f7b004d59b313b83918ddc82a3de` 和 `eded5db94150028d19c9b7fb4a08dc5992272e290332994f7eed61b82797ac5f`。

| 运行链路 | 普通构建 | 启用区块的隔离构建 |
| --- | --- | --- |
| Electron `desktop-continuous` | 展开时 0 个区块，旧正文点击增加 1 条 `capsule-body` 回执 | 展开时自动显示 2 个区块，另一端保持收起。区块与旧正文各点击一次，依次新增 `section-runner`、`capsule-body` |
| 配对 Web `web-remote-replayable` | 展开时 0 个区块，旧正文点击增加 1 条 `capsule-body` 回执 | 展开时自动显示 2 个区块，另一端保持收起。区块与旧正文各点击一次，依次新增 `section-runner`、`capsule-body` |

两端正向均验证展开本身与收起重开不增加回执，收起后区块卸载，旧入口打开的正文可与独立区块并存。Electron 自动模式还验证了视口从 `1800 × 1000` 缩到 `980 × 800` 再恢复时，挂载区块数依次为 `2 → 0 → 2`，回执数无变化。

加入活租约限制后，使用 SHA-256 为 `4a48e18378cbe29844e6bfe7a48262beb1816922359649b738b5a4c755b1db4f` 的 Agent 构建，在新工作区重新安装、确认两项授权并通过双端正向复验。插件授权、任务索引和会话 SQLite 均位于 `D:/tmp/picode-native-acceptance/capsule-final/`。初次验收的 ZIP 安装和授权使用了默认插件目录。两次验收的 Pi 原生转录都位于默认会话根下各自的测试工作区子目录。

最终截图位于 `D:/tmp/picode-native-acceptance/capsule-final/` 下的 `desktop-continuous.png` 和 `web-remote-replayable.png`。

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
