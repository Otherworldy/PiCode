# 原生插件 UI 扩展

## Purpose

让插件以公开的语义扩展点扩展 PiCode 内置页面，并以宿主组件或隔离页面提供自有界面，让同一份插件在桌面与配对手机上完成相同的会话操作。

## ADDED Requirements

### Requirement: Public application surfaces

PiCode SHALL 发布带版本、作用域、渲染类型、排序规则与客户端映射的扩展点目录。首期 SHALL 提供独立插件页面、全局与工作区导航、胶囊入口与展开体、会话面板、项目与 session 行和菜单、会话页头与输入工具栏、消息与工具结果、文件/Git、待办/自动化、设置与插件详情扩展点。

#### Scenario: 胶囊内渲染交互列表

- **WHEN** 插件声明向会话状态胶囊贡献受支持的交互内容
- **THEN** 用户展开胶囊后可以直接查看数据并执行已授权动作，也能按声明打开详情面板

#### Scenario: 多插件共用宿主区域

- **WHEN** 同一位置存在多个贡献
- **THEN** Host 用确定性规则排序、显示插件来源并保留核心操作，窄屏可通过菜单或抽屉到达相同插件动作

#### Scenario: 设置区块与独立设置页的可用性分别发布

- **WHEN** 作者查询原生扩展点目录
- **THEN** `settings.section` 标为可用，且只支持 `app` 作用域的 `native` 渲染器。该标记不改变展示、执行和读写设置所需的独立授权，也不把尚未接入的 `settings.page` 标为可用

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

`list` 与 `open` SHALL 带可选 `slot` 选择器（缺省 `session.panel`），白名单 SHALL 只含已发布装配点的 `session.panel`、`session.capsule.entry`、`session.capsule.body`、`session.header`、`session.composer.toolbar` 与 `session.message.actions`。`invoke` 与 `close` SHALL NOT 携带扩展点：执行实例在打开时由 Host 签发并冻结。列举与打开 SHALL 只在该扩展点内裁决，回执 SHALL 逐项回报解析后的 `slot`。该选择器 SHALL NOT 放宽附件、会话作用域、安装代次或 `session.panel.view` / `session.panel.run` 的授权裁决；白名单 SHALL NOT 等同于可用性：公开目录 SHALL 只把完成真实 Electron 与配对 Web 验收的扩展点标为可用。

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
