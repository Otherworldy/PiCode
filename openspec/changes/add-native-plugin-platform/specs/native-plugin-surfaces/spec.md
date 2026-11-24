# 原生插件 UI 扩展

## Purpose

让插件以公开的语义扩展点扩展 PiCode 内置页面，并以宿主组件或隔离页面提供自有界面，让同一份插件在桌面与配对手机上完成相同的会话操作。

## ADDED Requirements

### Requirement: Public application surfaces

PiCode SHALL 发布带版本、作用域、渲染类型、排序规则与客户端映射的扩展点目录。首期 SHALL 提供独立插件页面、全局与工作区导航、胶囊入口与展开体、胶囊展开后自动显示的独立区块、会话面板、项目与 session 行和菜单、会话页头与输入工具栏、消息与工具结果、文件/Git、待办/自动化、设置与插件详情扩展点。

#### Scenario: 胶囊内渲染交互列表

- **WHEN** 插件声明向会话状态胶囊贡献受支持的交互内容
- **THEN** 用户展开胶囊后可以直接查看数据并执行已授权动作，也能按声明打开详情面板

#### Scenario: 多插件共用宿主区域

- **WHEN** 同一位置存在多个贡献
- **THEN** Host 用确定性规则排序、显示插件来源并保留核心操作，窄屏可通过菜单或抽屉到达相同插件动作

#### Scenario: 设置区块与独立设置页的可用性分别发布

- **WHEN** 作者查询原生扩展点目录
- **THEN** `settings.section` 标为可用，且只支持 `app` 作用域的 `native` 渲染器。该标记不改变展示、执行和读写设置所需的独立授权。`settings.page` 的首个产品切片保持暂存，公开可用标记不变

### Requirement: Isolated installed settings page staging

`settings.page` SHALL 独立于 `app.page` 启动菜单，仅从 PiCode 设置中已安装、有效启用的插件详情进入。桌面与配对 Web 使用本窗口的本地工作区附件及既有 `app.page` 受管安装、资源隔离和关闭机制。Host SHALL 只匹配该安装的 `settings.page`、`app` 作用域及主 `page` 渲染器，按该贡献声明和获批的精确 `app.client.read` 展示权限裁决。`native`、`workspace`、跨渲染器 fallback 和停用安装的页面尚未接入。原生 `settings.section` 保持其已有契约。

#### Scenario: 目录未发布时不发现或打开设置页

- **WHEN** 公开目录中 `settings.page` 的 `supported` 不为 `true`
- **THEN** 桌面与配对 Web 的已安装详情不挂载作者页、不显示入口，也不发送 `listSettingsPages` 或 `openSettingsPage`。Host 在读取装配或签发实例之前，以 `plugin_page_instance_unsupported` 拒绝这两类专用请求。现有 `PluginConfigSection` 仍按原有条件显示并保存；`app.page` 和 `settings.section` 不受此门槛影响

#### Scenario: 发现与打开同一详情视图

- **WHEN** 公开目录已启用 `settings.page`，且用户查看插件 A 的已安装详情并选择该详情列出的设置页
- **THEN** 专用请求只列举 A，打开时复核工作区附件、安装视图代次、插件与贡献 ID；错误槽位、旧代次、无授权、远端工作区和旧 Host 均不交付页面。常规页面与导航列表不出现 `settings.page`

#### Scenario: 附件关闭与后续资源读取

- **WHEN** 用户关闭页面或详情、切换工作区或更换连接
- **THEN** 客户端用打开时的端口和工作区归还实例，迟到打开结果亦归还。资源仍按现有实例、安装、令牌与包内范围复核。设置页不装设 `app.page` 的平台意图和偏好订阅。配对重连重新列举，页面和保存请求不进会话回放流

### Requirement: Dual view rendering

同一插件 SHALL 能混合使用包内隔离页面与 PiCode 声明式组件。两种渲染器 SHALL 使用相同的作用域、数据和动作契约，并支持主题、语言和无障碍交互。扩展点目录 SHALL 标明可嵌入的视图类型。

#### Scenario: 页面和原生组件并存

- **WHEN** 插件用列表组件实现胶囊区块并用包内页面提供详情
- **THEN** 两者读取同一份已授权状态并调用同一组类型化动作

#### Scenario: 隔离页面访问资源

- **WHEN** 页面请求包外资源、未登记的方法或另一插件的资源
- **THEN** Host 拒绝请求，页面继续在自身隔离环境中运行

### Requirement: Host-native declarative renderer

Host SHALL 用一个有界的声明式节点模型渲染插件原生视图，获批组件集为文本、状态、列表、表格、日志、表单和按钮。渲染器 SHALL 只读取宿主已校验的快照与已授权动作集，SHALL 通过显式类型化回调把真实用户手势转成一次动作调用，并 SHALL NOT 渲染插件 HTML、拉取数据、自动执行动作或持有领域状态。

#### Scenario: 渲染获批组件

- **WHEN** 插件原生视图只引用已批准的组件类型和已声明动作
- **THEN** 宿主按声明结构和插件文案渲染文本、状态、列表、表格、日志、表单与按钮，不引入插件提供的标记、脚本或内联样式

#### Scenario: 键盘与无障碍交互

- **WHEN** 用户只用键盘浏览该原生视图
- **THEN** 按钮、表单字段和提交动作按声明顺序可聚焦并触发，进行中与失败状态通过语义区域播报，不依赖颜色或图标单独表意

#### Scenario: 授权后读取原生组件会话面板

- **WHEN** 用户在本地工作区的活会话打开已安装、已启用且授予 `session.panel.view` 的静态 `session.panel` 原生组件贡献
- **THEN** 桌面和配对手机通过各自受信端口读取同一安装代次的有界声明快照。未授权动作保留但不可触发。面板开合保留在客户端。活会话在同一附件内接收有界的失效信号。换附件后重新授权并读取整份快照，之前的请求停止交付。读取声明快照无需启动 Agent、runner 或 MCP。

#### Scenario: 活会话中首次授予静态面板权限

- **WHEN** 本地活会话已装配一个受信且启用的静态贡献，用户随后首次授予 `session.panel.view`
- **THEN** 下一次发现或打开按已落盘授权裁决，无需重载会话；未获授权前的私有副本仅供宿主保留，不会向客户端暴露声明或加载入口。插件启停仍遵循会话资源重载规则。

#### Scenario: 静态面板授权不扩大数据范围

- **WHEN** 客户端发现或打开静态面板
- **THEN** Host 先完成该端口的附件登记，按真实附件、工作区、活动会话租约及安装代次核验 `session.panel.view`，仅返回获准展示的贡献。该授权不授予 `session.read` 或任何动作权限；未登记、远端工作区、已撤权及旧代次一律不可打开。

#### Scenario: 未授权动作保持可见但不可触发

- **WHEN** 视图引用的动作不在本次快照的授权集合内
- **THEN** 宿主保留其文案并禁用触发，说明不可用原因，且不发起任何调用

#### Scenario: 面板快照的作用域失效观察

- **WHEN** 客户端在活会话中准备读取已授权快照，并请求观察该视图的失效
- **THEN** Host 在 `nativePlugin/panel` 的既有严格帧上额外接受 `observe`、`await` 与 `release`：`observe` 先按同一份附件、连接代次、规范工作区与活动会话租约复核 `session.panel.view`，再签发不透明水位；`await` 只接受该视图自己的水位；`release` 是客户端归还自己那份观察，只退休该水位、名额立即释放，重复或未知水位幂等回 `closed`。客户端 SHALL 先 `observe` 再 `open`，使两次调用之间的变化不会被当成新基线。附件 detach、会话租约归还、撤权与 Host dispose 在不推进窗口的情况下结算为 `invalidated`，窗口到期为 `idle`，未知或跨视图水位为 `closed`。同一视图只有一份观察、同一水位只有一个挂起窗口，观察数有上限。交付物只是「重读整份快照」的失效信号：不传增量、不复用旧引用、不重放写操作，也不经 MCP 或聊天流；新物理连接是新附件，因此重新授权并替换整份快照。`invalidated` / `closed` 之后客户端 SHALL NOT 复用旧水位：先独立关闭旧句柄，再重新 `observe` + `open` 取一份重新授权的整份快照，且 SHALL NOT 因此重放任何已发出的动作命令；无法观察（旧 Host 不支持该操作）时 SHALL 退回只 `open` 一次的既有读取。

#### Scenario: 显式调用与异步回执

- **WHEN** 用户点击按钮或提交表单
- **THEN** 渲染器只发起一次类型化调用，携带声明字段归一后的取值，在等待期间阻止重复提交；失败时按稳定错误回执展示，不改写任何领域数据或重试已接纳的写操作

### Requirement: Session panel slot selector

`list` 与 `open` SHALL 按 `slot` 选择器裁决并回报扩展点，缺省使用 `session.panel`。`invoke` 与 `close` SHALL 只使用 Host 冻结的实例。选择器 SHALL 保持现有附件、会话、安装代次和授权检查。公开目录 SHALL 只把完成真实 Electron 与配对 Web 验收的扩展点标为可用。

#### Scenario: 选择器白名单

- **WHEN** 客户端传入 `slot`
- **THEN** 白名单只接受 `session.panel`、`session.capsule.entry`、`session.capsule.body`、`session.capsule.section`、`session.header`、`session.composer.toolbar`、`session.message.actions` 与 `session.tool.detail`

#### Scenario: 按扩展点列举与打开

- **WHEN** 客户端在活会话中以 `session.capsule.entry` 列出贡献，或按 `session.capsule.body` 打开选中的贡献
- **THEN** Host 只返回该扩展点内获准展示的贡献并在每项回报 `slot`；打开其它扩展点的贡献按 `plugin_capability_unsupported` 拒绝，附件、会话租约与授权裁决与 `session.panel` 完全一致

#### Scenario: 缺省选择器保持既有语义

- **WHEN** 旧调用方不发送 `slot`，或已打开实例的 `invoke` / `close` 到达
- **THEN** `list` / `open` 仍裁决 `session.panel`，`invoke` / `close` 只作用于打开时签发的实例，不能自带扩展点改投其它位置

### Requirement: Session message action target

`session.message.actions` SHALL 在 `open` 与 `observe` 上带不透明 `messageId`，该字段 SHALL 仅用于这两种帧和此扩展点。Host SHALL 在交付静态快照前复核消息属于同一工作区和会话的当前活跃对话。证明缺失或失败 SHALL 拒绝交付。该扩展点 SHALL 仅列举并打开静态贡献。

#### Scenario: 消息操作栏只交付被证明过的目标

- **WHEN** 客户端以 `session.message.actions` 打开某个贡献，并带上手势冻结的 `messageId`
- **THEN** Host 先按会话元数据核对该会话的工作区归属，再在权威对话源（持久消息或工作区限定 Pi 转录的活跃分支）里确认该消息 id 存在；任一步不成立即按 `plugin_capability_target_unverified` 拒绝，既不交付视图，也不启动 Agent、runner 或 MCP
- **AND** 该消息 id 只由 Host 派生帧带入：插件清单、视图、动作与 `hostRead` 载荷都没有该身份的入口；声明 `runner` 的同一扩展点贡献既不列举也不能打开

#### Scenario: 消息 ID 出现在其它帧上

- **WHEN** 其它扩展点带 `messageId`，消息槽位的 `open` 或 `observe` 缺此字段，或 `list`、`invoke`、`close`、`await`、`release` 携带该字段
- **THEN** Host 按无效帧拒绝

### Requirement: Session tool detail target

`session.tool.detail` SHALL 在 `open` 与 `observe` 上同时带不透明 `messageId` 与 `toolCallId`，两个字段 SHALL 仅用于这两种帧和此扩展点。Host SHALL 在交付静态快照前先复核消息属于同一工作区和会话的当前活跃对话（复用消息操作栏的归属证明），再按工具内容读的同一份可见投影复核该工具调用属于这条消息。证明缺失或失败 SHALL 拒绝交付。该扩展点 SHALL 仅列举并打开静态贡献，SHALL NOT 把工具参数或结果交付给插件。

#### Scenario: 工具附页只交付被证明过的目标

- **WHEN** 客户端以 `session.tool.detail` 打开某个贡献，并带上手势冻结的 `messageId` 与 `toolCallId`
- **THEN** Host 先按会话元数据与权威对话源证明消息归属，再在该消息的可发布工具投影里确认 `toolCallId` 对应的工具调用存在；任一步不成立即按 `plugin_capability_target_unverified` 拒绝，既不交付视图，也不读工具参数或结果，也不启动 Agent、runner 或 MCP
- **AND** 两个身份只由 Host 派生帧带入：插件清单、视图、动作与 `hostRead` 载荷都没有它们的入口；声明 `runner` 的同一扩展点贡献既不列举也不能打开；需要工具内容的插件 SHALL 另行获得 `session.tools.input` / `session.tools.result`

#### Scenario: 工具选择器出现在其它帧上

- **WHEN** 其它扩展点带 `toolCallId`，工具附页的 `open` 或 `observe` 缺 `messageId` 或 `toolCallId`，或 `list`、`invoke`、`close`、`await`、`release` 携带 `toolCallId`
- **THEN** Host 按无效帧拒绝

### Requirement: Explicit capsule entry to body binding

贡献 ID 在插件内唯一，因此胶囊入口与正文 SHALL 是两条贡献，客户端 SHALL NOT 把入口自己的贡献 ID 当成正文目标。入口 SHALL 用清单里的显式字段 `bodyContributionId` 指向正文贡献；该字段 SHALL 只出现在 `session.capsule.entry`，目标 SHALL 是同一份清单（同一插件、同一安装副本）内 `kind: "ui"`、`slot: "session.capsule.body"` 的贡献。作者 SDK 的清单校验 SHALL 为缺失目标、指向其它扩展点或跨插件的引用记录错误并丢弃该入口贡献，其余贡献不受影响。Host 列举胶囊入口时 SHALL 只在该正文贡献同属一份装配记录、并仍按 `session.panel.view` 获准展示时回报 `bodyContributionId`；否则 SHALL NOT 列举该入口。回执的 `bodyContributionId` SHALL 只由 Host 派生，客户端 SHALL NOT 从其它字段推断绑定，也不得由该字段派生出任何授权。

#### Scenario: 入口与正文使用不同的贡献 ID

- **WHEN** 插件声明 `id: "capsule-entry"` 的 `session.capsule.entry` 贡献，并用 `bodyContributionId: "capsule-body"` 指向同插件的 `session.capsule.body` 贡献
- **THEN** 列举回执在入口项上回报 `bodyContributionId: "capsule-body"`，客户端展开时按该 ID 与 `session.capsule.body` 打开正文，两次请求都不引用入口自己的贡献 ID

#### Scenario: 拒绝跨插件、错误扩展位与未声明的目标

- **WHEN** `bodyContributionId` 指向未声明的贡献、另一个插件的贡献，或不是 `session.capsule.body` 的贡献，或者该字段出现在其它扩展点
- **THEN** 清单校验记录错误并丢弃该入口贡献；Host 也不会为解析不出正文的入口回报绑定，因此该入口不出现在胶囊里，也不会打开任何正文

#### Scenario: 撤权或换代后不再回报绑定

- **WHEN** 入口与正文同属一个插件，但正文贡献未获或已被撤销 `session.panel.view`、不在当前安装代次内，或装配记录已换代
- **THEN** Host 不列举该入口，也不回报 `bodyContributionId`；客户端不打开正文，也不缓存旧的入口到正文映射

### Requirement: Expanded capsule block slot

`session.capsule.section` SHALL 在胶囊真实展开时自动挂载有界数量的独立插件区块，沿用既有会话面板的端口与授权裁决，且 SHALL NOT 占用入口到正文所需的 runner 实例预算。目录 SHALL 只在真实 Electron 与配对 Web 的 ZIP 验收完成后将此扩展点标为可用。

#### Scenario: 展开后自动显示独立区块

- **WHEN** 插件声明 `slot: "session.capsule.section"` 的贡献，目录已宣告该扩展点可用，用户展开某活会话的状态胶囊
- **THEN** 客户端以 `session.capsule.section` 列举一次，只接受 Host 回报明确标为该扩展点的贡献，在上限内每条挂载一个与 Git／Goal／Plan／后台任务／Agent 并列的独立区块，用户无需先点选 `session.capsule.entry` 入口；胶囊入口与正文的既有行为同时保持不变
- **AND** 自动挂载有数量上限：条目按插件 ID、再按贡献 ID 确定性排序后取前若干条，runner 实例不会随贡献数量无限启动，开合状态只留在各客户端

#### Scenario: 真实展开才挂载

- **WHEN** 胶囊未真实展开：目录把 `session.capsule.section` 标为不可用、会话是草稿态、没有宿主服务上下文、用户收起胶囊，或自动模式下窄屏把展开区隐藏（实测宽度为 0）
- **THEN** 客户端不列举、不渲染区块，也不发请求；胶囊区域存在但为空，既有摘要行与内置区块保持不变，也不会把侧栏 `session.panel`、胶囊入口或正文贡献错挂成展开区块

#### Scenario: 不替代入口到正文的绑定

- **WHEN** 同一插件同时声明入口、正文与展开区块贡献
- **THEN** 入口仍在收起态摘要行旁列举，并只打开 `bodyContributionId` 指向的 `session.capsule.body` 贡献，展开区块只由 `session.capsule.section` 的贡献构成，两种内容不互相复用、不互相顶替，展开区块也不参与入口到正文的绑定校验

#### Scenario: 展开区块沿用既有授权与换代规则

- **WHEN** 用户在已授权并装配了展开区块贡献的活会话里展开胶囊
- **THEN** 列举与每个区块的快照读取复用入口／正文的读取路径，并按同一附件、会话作用域与租约、安装代次与 `session.panel.view` 在 Host 侧逐条复核，撤销授权、旧代次、远端工作区与没有活会话租约的请求一并不交付
- **AND** 可触发动作只来自本次快照的 runner 授权子集，扩展点不新增授权，不派生会话读取或动作权限，也不按贡献类型分化能力

#### Scenario: 自动区块不挤占选中路径的实例预算

- **WHEN** 展开的胶囊里出现大量声明 `runner` 的 `session.capsule.section` 贡献
- **THEN** 自动挂载上限 SHALL 低于 Host 共享的 runner 实例预算，差额 SHALL 作为入口到正文与侧栏面板的显式保留量，用户随后点选入口时仍能拿到执行句柄；静态区块照常渲染，且不占实例预算

#### Scenario: 收起后迟到的打开回执不再持有实例

- **WHEN** 用户在打开回执到达前收起胶囊、切换会话或卸载面板
- **THEN** 迟到的打开回执不写进任何视图，客户端立即关闭其中签发的 runner 实例；静态快照没有句柄，只归还自己那份观察水位，因此不留下无人引用的实例或观察

### Requirement: Separate session panel execution grant

`session.panel.view`（v1，会话读）SHALL 只授权展示声明面板。`session.panel.run`（v1，会话写）SHALL 单独授权以当前 OS 用户运行已安装、来源受信的 Node 入口，SHALL NOT 派生 Host 数据访问权。可用性只跟随真实装配：生产 `session.panel` 渲染、执行派发与会话输入路由全部接入后，公开目录 SHALL 将两项能力标为可用；任一路径回退、未装配或仅在测试中可用时 SHALL 回到不可用，安装审查与授权界面不得提前承诺。

#### Scenario: 执行授权不扩大数据访问

- **WHEN** 用户为已安装、来源受信的会话面板授予 `session.panel.run`
- **THEN** 授权只表示允许以当前 OS 用户执行该贡献声明的 runner 入口，不派生会话内容、工作区数据或其它能力；`session.panel.view` 仍只展示声明内容，不因该授权变成会话读取或动作权限

#### Scenario: 生产派发接入后的可用性

- **WHEN** 安装审查、授权界面或客户端在生产渲染、执行派发与会话输入路由已接入时读取公开目录
- **THEN** `session.panel.view` 与 `session.panel.run` 报告为可用，且各自仍只声明展示与执行语义；静态面板与 runner 面板的实际派发行为不变

### Requirement: Runner-backed session panel execution

原生 `session.panel` 中声明 `runner` 的动作 SHALL 为 `access: "write"`、`gesture: true`，且 `requires` 包含 `session.panel.run`。纯执行动作不得附加能力；读取会话历史的动作可额外声明 `session.read`，只在 Host 装配历史读取并单独签发同一实例的 `session.read` 绑定时启用。渲染器 SHALL 将受信手势转换为一次调用。Host SHALL 在启动或复用 runner 前校验声明、授权与实例绑定，且 SHALL 仅收声明字段归一后的有界取值。回执 SHALL 返回结构化状态和稳定错误码，不返回子进程输出或私有诊断。

#### Scenario: 可执行面板没有正文授权

- **WHEN** 插件的面板动作声明 `session.panel.run` 和 `session.read`，但用户只批准了展示和执行
- **THEN** 历史动作不可执行，普通执行动作保持可用；只有签发独立会话读取绑定后，该动作才能请求当前绑定会话的可见历史

#### Scenario: 首个显式动作产生结构化回执

- **WHEN** 用户在声明了 `runner` 的原生面板里点击按钮或提交表单，该动作声明 `access: "write"`、`gesture: true` 且 `requires` 恰为 `["session.panel.run"]`
- **THEN** 渲染器只发起一次调用并携带声明字段归一后的有界取值，Host 用自己签发的面板实例身份校验后在惰性启动或复用的 runner 上执行，返回结构化状态与稳定错误码，且不含子进程输出或私有诊断

#### Scenario: 插件自报身份或加重能力

- **WHEN** 请求携带工作区、会话、附件、贡献、安装副本或租约等身份字段，或动作声明追加了其它能力、去掉真实手势要求
- **THEN** Host 按绑定校验拒绝该请求，不按插件提供的身份执行，也不改写公开目录里的动作契约

### Requirement: Session panel command deduplication

相同 `commandId` SHALL 永不重跑，传输层 SHALL NOT 自动重放写操作，公开目录 SHALL 将该动作标为不可重试。面板实例保留有界的近期回执窗口。窗口外再次到达的输入命令 SHALL 由会话 `CommandInbox` 裁决。快照失效观察 SHALL 只刷新读取。桌面 `desktop-continuous` 和配对手机 `web-remote-replayable` 的会话传输语义 SHALL 保持不变。

#### Scenario: 重复命令与传输重连

- **WHEN** 相同 `commandId` 再次到达，或客户端断线重连后传输层试图重新发送已提交的写动作
- **THEN** Host 不再次启动、不重新执行该动作，返回已保存的终态回执；传输层不自动重放写操作

#### Scenario: 面板快照流与会话流的边界

- **WHEN** 客户端发现面板快照失效，或换附件后重新打开面板
- **THEN** Host 重新授权并投递完整面板快照。`session.panel.run` 的范围为声明动作的执行和会话输入，失效观察不会扩大该授权。

### Requirement: Session panel user input routing

会话面板按钮与表单 SHALL 能声明「提交会话输入」（`submits: "session-input"`）。经授权的真实用户手势 SHALL 由 Host 只提交一次 V4 `sendText`：目标会话、插件来源与正文来源 SHALL 取自打开面板时签发的实例句柄与冻结声明，复用会话的 admission 与 `CommandInbox`，并以同一 `commandId` 的既有幂等边界收口。插件来源标记 SHALL 仅用于投影归属，且只由 Host 从实例句柄派生。结果 SHALL 只交付稳定状态与码。会话输入回执 SHALL 按实例窗口滚动续期：已结算回执按提交顺序退休，上限与已跟踪命令数同一常量，在途回执 SHALL 始终 pin 住。

#### Scenario: 按声明投递面板输入

- **WHEN** 用户触发持有 `session.panel.run` 的会话输入动作
- **THEN** Host 只把该动作声明文本字段归一后的正文或按钮声明的固定正文提交成一条会话输入，两者都受视图文本上限约束，且不启动也不复用 runner
- **AND** 工作区、会话、附件与来源取自实例句柄，拒绝调用方指定或覆盖。未声明输入路由的动作不会转为会话输入

#### Scenario: 忙会话中从面板提交

- **WHEN** 会话正在运行，用户在已授权的面板表单里点击提交
- **THEN** Host 按当前会话的排队或引导规则接纳，请求不携带投递偏好、模型或模式选择，面板按真实接纳结果收口

#### Scenario: 暂挂队列需要用户决定

- **WHEN** 会话处于暂挂队列确认态（`inputRouting.mode=choice`），用户从面板提交输入
- **THEN** 面板不替用户选择清空或保留队列，按 `native_panel_input_confirmation_required` 取消本次提交，且不写入这次输入

#### Scenario: 重复提交与传输重连

- **WHEN** 同一 `commandId` 的手势调用再次到达，或客户端在断线重连后重发已提交的调用
- **THEN** Host 返回已保存的终态，不再次写入会话输入，也不重放这次写操作

#### Scenario: 长驻面板的输入窗口滚动续期

- **WHEN** 同一面板实例已结算的会话输入回执数量达到实例的已跟踪命令上限，用户继续用新的 `commandId` 提交
- **THEN** Host 先退休最早结算的输入回执再接纳新输入，按会话真实 admission 收口，不返回 `plugin_panel_command_limit`
- **AND** 在途输入始终 pin 住，同一 `commandId` 仍拿回那一份终态；窗口外重复到达的 `commandId` 由会话 `CommandInbox` 裁决，不重复写入也不新增第二份幂等表

#### Scenario: 目标会话与当前视图不一致

- **WHEN** 用户在句柄换代、切换会话、关闭面板、附件断开或撤权后触发声明为会话输入的动作
- **THEN** 客户端不发起调用，按 `native_panel_input_detached` 交付稳定码；已到达 Host 的调用按实例归属与绑定复核拒绝，不重试也不改投其它会话

#### Scenario: 未授权动作不能提交

- **WHEN** 动作不在本次快照的授权集合内，或渲染器收到非受信事件
- **THEN** 渲染器不发起调用；Host 按 `plugin_panel_action_not_enabled` 拒绝，不构造会话输入命令

### Requirement: Workspace-scoped session row section

宿主 SHALL 允许原生插件把工作区作用域区块挂到当前选中会话行（`session.row`），并在该会话所属工作区不是本窗口已打开的本地、非临时工作区时拒绝挂载。

#### Scenario: 选中会话行挂载区块

- **WHEN** 用户选中本窗口已打开本地工作区中的会话，该工作区装有声明 `session.row` 的原生区块
- **THEN** 宿主在该任务行之外以兄弟节点渲染区块，展开与执行动作不改变当前选中项

#### Scenario: 会话行区块只挂一次

- **WHEN** 同一选中会话同时出现在置顶区和 purpose 分组视图
- **THEN** 宿主只在该会话的 active 行上挂载一份区块，其他重复行不渲染，也不发第二次列表请求

#### Scenario: 未打开的会话不唤醒 agent

- **WHEN** 任务行属于未打开的会话、对话专用临时 cwd 或远程工作区
- **THEN** 宿主不挂载 `session.row` 区块，也不发 `listSections`，不启动对应 agent

### Requirement: Frozen selected session on session row open

`session.row` 的打开请求 SHALL 可以携带实际挂载的选中行会话 ID（可选；旧客户端不带时维持只展示行为），且该字段 SHALL NOT 被其它槽位或独立页面接受。携带该字段时，CLI SHALL 先按认证附件的工作区 key 核对同一会话的活动 owner 租约，只有精确命中才把 `{ sessionId, workspaceKey }` 冻结到已签发实例；没有租约、租约属于另一个工作区身份或请求槽位不是 `session.row` 时 SHALL 拒绝打开，不签发可写实例。`invokeSection` 帧与动作输入 SHALL NOT 携带会话、工作区或附件目标：目标只来自打开时冻结的实例，SHALL NOT 从 Host 或渲染器的当前选中项另行解析。

#### Scenario: 选中行打开时冻结会话

- **WHEN** 渲染器为本窗口已打开本地工作区的选中行打开 `session.row` 区块，并带上该行会话 ID
- **THEN** CLI 只在该附件的同一工作区 key 上存在该会话的活动 owner 租约时签发实例，并把该会话冻结进实例
- **AND** 不带该字段的旧客户端仍按只展示打开，不产生任何写入目标

#### Scenario: 槽位或租约不匹配

- **WHEN** 请求在 `session.row` 以外的槽位带会话 ID，或该会话没有同一工作区 key 的活动租约（已关闭、属于另一工作区身份或只有别的会话）
- **THEN** CLI 按无效请求或 `plugin_page_instance_detached` 拒绝，不签发实例、不写元数据
- **AND** 已签发实例的动作帧仍不带目标，不能在调用时改指另一会话

### Requirement: Native session menu staging

`session.menu` SHALL add Host-authorized actions to the existing task row context menu. List and grouped rows SHALL use the same projection and bind it to the operated row. The Host SHALL recheck the row and action binding before opening plugin details in the invoking client.

#### Scenario: Declare and approve an installed details action

- **WHEN** a plugin declares `session.menu` as a native UI v1 contribution in the `workspace` or `session` slot scope
- **THEN** its only action is `menuAction: { version: 1, kind: "open-own-installed-details", title }` with exactly `capabilities: ["session.menu.openDetails"]`. The declaration accepts no executable `actions`, runner, view, page, fallback, subscription, input, or destination.
- **AND** the capability grant is workspace-scoped for either slot scope. It records the exact reviewed contribution IDs for the approved installation and cannot authorize reading session content. Both catalog availability flags stay staged.
- **AND** the grant inventory preserves the approved IDs across reads and unrelated grant updates. An older menu grant without the reviewed IDs requires approval again before it can authorize an entry.

#### Scenario: List and activate through the current attachment

```text
Desktop continuous / paired Web replayable → same window Host, separate connection attachments
  list → task service checks row → existing CLI checks managed install and exact grant
       → Host issues bounded handles owned by the invoking port
  activate → consume handle → task service checks same row → CLI checks current install and grant
           → invoking renderer checks exact workspace and installed generation → details drawer
```

- **WHEN** an attached client lists a task menu or activates a returned handle
- **THEN** listing has no side effects and uses an existing local workspace owner. Remote workspaces and unattached clients receive no entries. Projection size is bounded and only the current attachment can consume a handle, once.
- **AND** activation rejects a changed installation, grant generation, attachment or row. The drawer resolves only the installed item with the attested installation identity. Its navigation intent is excluded from history and reload persistence.

```text
Task row right-click or long press → menu reads authorized items for that row
Trusted click or Enter/Space → open details with captured row and opaque handle
Host rechecks authorization → invoking client opens details
Menu close, target change or port replacement → discard the previous list
```

#### Scenario: Select an action on a different row

- **WHEN** the user opens a task row menu and selects an authorized plugin detail action using a trusted click or keyboard activation
- **THEN** the client submits the row that supplied the menu and the opaque handle once, even if another session is selected or another workspace has the same path
- **AND** the renderer preserves the workspace path, `workspaceIdentity?.trim() || workspacePath`, remote session reference when present, and row session ID. The bounded, ordered projection carries labels, plugin attribution, and opaque handles bound to the authorized row, contribution, installation, and attachment generation.
- **AND** opening the menu only lists actions. Programmatic activation, menu dismissal and late list results do not execute an action. There is no automatic retry or cross-attachment replay.

#### Scenario: Stage the integration

- **WHEN** either catalog descriptor (`session.menu` slot or `session.menu.openDetails` capability) is missing or its `supported` flag is false
- **THEN** desktop and paired Web keep the base task menu available and mount no plugin menu entries, even when a menu service is present. The UI sends no list or activation requests. The CLI Host returns an empty proof list for both enumeration and activation rechecks before reading attachments, configuration, grants, or the install tree.
- **AND** candidate verification explicitly enables both descriptors in isolated test dependencies or build artifacts. The catalog remains the owner of public availability, and the Host remains the owner of proof authorization.

#### Scenario: Verify both clients

- **WHEN** the client has no authorized `session.menu` port, the row target cannot be established or the Host supplies no authorized entries
- **THEN** the task menu has no added entry and core task actions stay available. The existing `session.panel` launcher and `session.row` section retain their own lifecycle and authorization.
- **AND** a failed list adds no entries. Replacing the port discards its previous projection and any pending list result. If the Host rejects activation after revocation or reconnect, the invoking client does not open details or retry the command.
- **AND** production routing is exercised with strict framed requests on desktop and paired Web attachments. Public availability requires real installed-ZIP acceptance in Electron and paired Web. Acceptance covers right-click and narrow-screen long press, the captured row across selection changes, same-path identity isolation, installation replacement, revocation, and stale handles following reconnect. Menu commands are outside the replay stream.

### Requirement: Installed plugin detail section target

`plugins.detail` SHALL 只挂载在真实已安装插件详情里，并以被查看的已安装插件作为唯一目标。`listSections` 与 `openSection` 在该槽位上 SHALL 带不透明的 `installedPluginId`：该字段 SHALL 只允许与 `slot: "plugins.detail"` 同时出现且必须出现，`openSection` 上 SHALL 与贡献的 `pluginId` 相等。`list`、`open`、`invokeSection`、`close` 与资源读取 SHALL NOT 接受该字段。展示 SHALL 沿用 `workspace.section.view`；声明 runner 的动作 SHALL 为 `access: "write"`、`gesture: true`，且 `requires` 恰为 `["workspace.section.run"]`。公开目录 SHALL 在完成真实 Electron 与配对 Web 验收前保持该槽位不可用。

#### Scenario: 按目标插件列举与打开

- **WHEN** 用户打开已安装插件 A 的详情，插件 A 与插件 B 都声明了 `plugins.detail` 贡献
- **THEN** 列举只返回 A 自己的贡献；用 A 作为 `installedPluginId` 打开 B 的贡献按无效目标或不受支持拒绝，不签发实例

#### Scenario: 选择器缺省或越界

- **WHEN** 请求在 `plugins.detail` 上缺 `installedPluginId`，或在别的槽位/帧上携带它，或目标插件不在当前装配代次
- **THEN** 宿主按无效帧或不可用拒绝，既不列举别的插件区块，也不把目标留给下一次打开

#### Scenario: 双端验收前不宣告可用

- **WHEN** 安装审查、授权界面或客户端在真实 Electron 与配对 Web 验收完成前读取公开目录
- **THEN** `plugins.detail` 仍为不可用，宿主不因装配点存在就承诺该表面

### Requirement: Staged native page launcher entries

`app.navigation`（`app` 作用域）与 `workspace.navigation`（`workspace` 作用域）的 `native` UI 贡献 SHALL 声明 `pageContributionId`，指向同一份清单内 `kind: "ui"`、`slot: "app.page"` 的另一条贡献。该字段 SHALL 仅用于这两个导航扩展点。清单校验 SHALL 为非法绑定记录错误并丢弃该条贡献。导航入口沿用现有清单版本、作用域、渲染器和文案校验。

#### Scenario: 只显示当前列表内的同插件页面入口

- **WHEN** 桌面或配对手机在本地工作区打开现有插件页面菜单，且该次列表有 Host 投影的导航入口与目标页面
- **THEN** 共享菜单 SHALL 显示入口标题和插件来源，并以同一 `pluginId` 与 `pageContributionId` 匹配该次列表里已授权且可打开的页面。目标未列出时入口 SHALL 隐藏。点击入口 SHALL 使用既有 `app.page` 打开路径。Host SHALL 按当前附件、工作区、安装代次和页面权限裁决。

#### Scenario: 同一客户端复用当前页面

- **WHEN** 用户再次选择指向当前页面的入口
- **THEN** 客户端 SHALL 聚焦已有页面视图，沿用原有 iframe 与句柄。开合、焦点和复用 SHALL 只影响本客户端。切换工作区、连接换代或关闭页面 SHALL 沿用既有实例释放规则。

#### Scenario: 暂存阶段保持现有页面入口

- **WHEN** Host 尚未装配导航投影，或当前工作区没有可用的导航入口
- **THEN** 菜单 SHALL 保持原有 `app.page` 行为。两个导航扩展点 SHALL 保持未发布状态。暂存范围与装配阻点见 [导航切片](navigation-staging.md)。

### Requirement: Built-in page interaction

Host SHALL 提供打开、聚焦和关闭插件视图，以及导航到已公开的宿主页面或实体的意图 API。插件 SHALL 能将同一类型化动作声明到页面工具栏、上下文菜单和命令入口。Host SHALL 在处理前确认目标、授权、客户端支持和必要的真实用户手势。

#### Scenario: Session 行菜单打开插件详情

- **WHEN** 用户在某个 session 行的菜单中选择插件动作
- **THEN** Host 将所选行的目标绑定到本次动作，详情打开在该客户端，后续切换选择不会重定向在途操作

### Requirement: Paired mobile parity

桌面与配对手机 SHALL 可使用相同的首批扩展入口、原生插件页面、数据与领域动作，布局适配各客户端。Host SHALL 保留共享的业务状态和动作结果，开合、焦点和未提交表单属于各客户端。重连 SHALL 恢复已授权的当前状态和可查询的操作结果。

#### Scenario: 应用入口与领域操作对等

- **WHEN** 用户分别从桌面与配对手机的应用导航、项目行或设置区进入同一插件贡献
- **THEN** 两端可进入对应独立页或设置页，完成相同的授权项目操作、插件设置保存和白名单宿主设置更新，并按各设置的应用规则看到结果

#### Scenario: 手机断线期间状态变化

- **WHEN** 手机打开自定义页面后断线，桌面更新同一会话的数据
- **THEN** 手机重连后从原 Host 获取当前版本，丢弃过期更新和失效动作，不启用新 Agent 或重新执行已接纳的写操作

#### Scenario: 会话切换与销毁

- **WHEN** 用户关闭自己的面板、切换会话或会话被销毁
- **THEN** 当前客户端解除视图租约，其他设备持有的有效视图继续工作，会话销毁使所有对应视图和事件权限失效

### Requirement: Isolated bundled page host

宿主 SHALL 从受管安装代次交付页面资源，并在与宿主应用不同源的独立安全上下文中加载包内页面。页面文档 SHALL 由宿主交付的隔离 origin 提供，并随响应发送默认拒绝外部资源的 CSP。宿主 SHALL NOT 用同源文档、`srcdoc`、`blob:` 或 `data:` 文档充当隔离边界。客户端 SHALL 为每个页面实例签发不可猜的通道令牌，并在接受任何页面消息前验证来源窗口、origin、协议版本、实例与令牌。通道关闭、页面关闭、撤权或安装代次变化后，旧令牌的迟到消息 SHALL 被丢弃。资源请求 SHALL 经注入的资源端口授权，只返回当前安装代次内的有界字节；越界路径、未登记类型、超限请求与跨插件访问 SHALL 返回统一失败，且不透露目标是否存在。

#### Scenario: 越界资源与未登记类型

- **WHEN** 页面请求安装包外的路径、编码穿越路径或未登记的资源类型
- **THEN** 宿主拒绝该请求并返回统一失败码，不返回字节，也不透露该路径是否存在

#### Scenario: 伪造来源与旧令牌

- **WHEN** 宿主窗口、另一页面实例或已关闭的页面用合法或伪造令牌投递消息
- **THEN** 客户端在来源窗口、origin、实例或通道校验处拒绝该消息，不触发回调，也不改变页面状态

#### Scenario: 页面自导航后的宿主保护

- **WHEN** 隔离页面把自己导航到宿主应用 origin 的文档
- **THEN** 该文档仍处于不透明 origin，读不到宿主 DOM 与存储，且缺少本次实例令牌的消息被通道拒绝

#### Scenario: 页面关闭与代次变化

- **WHEN** 页面被关闭、卸载或安装代次变化后仍有迟到消息或资源请求
- **THEN** 通道已失效，迟到消息被丢弃，旧代次资源请求失败

#### Scenario: CSP 与网络隔离

- **WHEN** 隔离页面尝试内联脚本、访问网络或从非包内 origin 加载资源
- **THEN** 宿主发送的 CSP 阻止该请求，页面继续在自身隔离环境中运行且不影响宿主 DOM

#### Scenario: 跨插件访问

- **WHEN** 一个插件的页面请求另一个插件的资源或另一个实例的通道
- **THEN** 宿主按实例绑定拒绝，且不返回对方的资源内容或存在性
