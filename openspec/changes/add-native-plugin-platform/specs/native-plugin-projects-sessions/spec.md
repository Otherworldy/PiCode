# 项目与会话 API

## Purpose

让原生插件能够查询和组织 PiCode 中已登记的项目与会话，读取受授权的历史、运行结果与附件，并让宿主原有列表和插件视图呈现一致结果。

## ADDED Requirements

### Requirement: Scoped project directory and actions

API SHALL 提供已授权项目的分页查询、变更订阅、打开、登记、修改显示名称与顺序、移出项目列表。独立的持久项目目录由窗口 Host 管理，配对手机复用该目录；成员、别名与目录顺序均为共享领域状态。客户端标签的开合、标签顺序和焦点独立于项目目录。登记通过宿主选择或已授权引用定位工作区。

#### Scenario: 同名或同路径项目

- **WHEN** 两个目标路径相同但属于不同工作区身份
- **THEN** 查询、排序和移除只作用于授权引用对应的条目

#### Scenario: 移出项目列表

- **WHEN** 用户从插件动作请求移出项目
- **THEN** Host 显示移除确认及影响，并通过项目目录所有者更新两端列表，不删除工作区目录或会话历史，也不强关其他客户端已打开的标签

#### Scenario: 分页读取的目录修订号已过期

- **WHEN** 已授权插件带着上一页的目录修订号请求下一页，而目录在此期间已提交过变更
- **THEN** Host 不交付任何成员，只返回稳定冲突码，插件需重新读取目录后再翻页
- **AND** 分页请求只能带修订号、页位置与页大小；多带工作区、附件、成员或路径字段的请求整帧拒绝，不读目录

#### Scenario: 分页读取保持目录顺序与无路径投影

- **WHEN** 插件分页遍历同一项目目录
- **THEN** 每页成员顺序与目录提交顺序一致，页位置与是否还有下一页自洽
- **AND** 每页投影都不含工作区路径、身份键或别名，也不会因页大小或偏移看到超出有界窗口的成员

### Requirement: Session list, organization and actions

API SHALL 提供同一授权作用域内会话元数据的分页、过滤和订阅，并支持创建、打开、改名、置顶与取消、标记已读或未读、组内移动与排序、归档与恢复、删除已归档项。每种动作沿用宿主业务约束并发布领域服务确认的结果。列表与创建授权绑定工作区，单会话写入绑定目标会话。插件的分组移动与排序 SHALL 仅修改绑定工作区的会话成员与顺序，不修改 Host 全局分组名称、颜色、定义或顶层顺序。若领域接口无法隔离这些副作用，Host SHALL 拒绝调用且不宣告相应能力可用。

#### Scenario: 分组排序超出工作区

- **WHEN** 工作区授权的插件发起分组动作，但现有领域提交同时修改 Host 全局分组顺序
- **THEN** Host 拒绝提交，不修改当前或其他工作区的分组事实

#### Scenario: 用户与插件同时修改列表

- **WHEN** 插件切换置顶且另一客户端刚重命名同一会话
- **THEN** 两端保留最新已确认标题并呈现新的置顶状态，重复提交同一操作 ID 不再执行

#### Scenario: 删除已归档会话

- **WHEN** 用户已确认删除且提交时目标仍处于归档状态
- **THEN** 领域服务在检查归档状态的同一事务内将该项从归档列表移除，不物理清除持久会话历史

#### Scenario: 删除前会话已恢复

- **WHEN** 用户确认删除但目标在提交前已退出归档
- **THEN** Host 返回目标状态冲突，保留会话及其历史

#### Scenario: 会话列表读取限于绑定工作区

- **WHEN** 已授权工作区经 Host 私有读帧请求会话列表
- **THEN** 只读取该绑定工作区已提交的元数据，分页与过滤条件原样交给领域查询，`offset + limit` 超出有限扫描的请求被拒绝
- **AND** 帧里的工作区只用于与 Host 已托管工作区比对，读取目标与作用域都取 Host 侧绑定，不读取其它工作区，也不启动 Agent、扩展或插件进程

### Requirement: Session history and search

API SHALL 提供会话与分支概览、用户和助手消息分页、具独立权限的工具参数与结果、会话内文本搜索及用户明确交付的消息选择。历史页 SHALL 从权威会话读取路径取数，返回绑定查询及分支的游标，并标注可用范围。读取冷会话 SHALL 不启动 Agent、扩展或后台插件。用户交付的选区 SHALL 由 Host 自身的输入接纳账本证实：只有经真实用户提交、由 Host 接纳并晋升为用户消息的同一条正文才算交付，转录里出现的其它交付块不构成证明。

#### Scenario: 历史超出当前界面窗口

- **WHEN** 插件读取无已挂载页面的已授权历史会话
- **THEN** 可分页获得已保存的历史，且不会启动 Agent、工具或插件进程来恢复该会话

#### Scenario: 用户明确交付的会话选区

- **WHEN** 用户在会话视图里选中可见正文并通过既有「加入当前任务」手势提交，随后已授权插件读取该绑定会话的用户选区
- **THEN** API 只发布这次交付中能被更早的可见用户或助手正文证明的选段，交付身份取那条已接纳的用户消息
- **AND** 交付证实只看 Host 的输入接纳账本（同会话、已晋升为转录用户消息、无代发来源、正文与交付行完全相等）；历史转录文本、插件代发或其它输入路径写入的交付块既不发布选段，也不作证据
- **AND** 活跃投影行、冷 Pi 转录与持久消息三种内容源使用同一份证实与证明规则，分支切换后只认活跃分支上的交付

#### Scenario: 插件代发输入携带选区交付块

- **WHEN** 插件代发的 V4 `sendText` 携带权威转录读取器可识别的选区交付尾块
- **THEN** 命令校验在入队及写入转录之前拒绝该输入。接纳与读取 SHALL 共用交付尾块的判定规则。

#### Scenario: 游标过期或分支改变

- **WHEN** 请求使用与查询分支或历史版本不相容的旧游标
- **THEN** API 返回明确的恢复错误和重新查询方式，不把来自不同分支的页拼接成同一结果

#### Scenario: Pi 无摘要切换分支后关闭会话

- **WHEN** 用户切换到较早的分支或回到空根节点，随后关闭会话且没有发送新消息
- **THEN** Pi 在同一份权威转录中保留所选分支；重新打开与授权冷读均不返回离开的分支正文，落盘失败不确认切换成功

### Requirement: Stored session read-only scope

API SHALL 只为同时被「会话元数据」与「Pi JSONL 的实际路径」证明属于绑定工作区的已存会话解析只读作用域。解析只读元数据与本地转录，不启动 Agent、扩展、runner 或 MCP，不创建会话记录，也不让插件指定物理路径。解析失败、作用域不支持或读取期间连接换代时按授权失败结束，不把作用域放宽到工作区或其它会话。

#### Scenario: 无活会话的读取

- **WHEN** 已授权工作区的附件请求一个本 Host 没有 owner 租约的已存会话的静态 `session.panel`
- **THEN** Host 返回已授权的静态视图快照，不签发执行句柄、不启动 Agent 或插件进程，并在请求结束时归还该次作用域
- **AND** 该会话在请求后仍不是活会话，不留可复用的绑定、订阅或事件水位

#### Scenario: 无法证明归属

- **WHEN** 会话元数据缺失、工作区 key 与绑定工作区不一致，或 Pi JSONL 不在该工作区的限定目录（或 header `cwd` 无法证明归属）
- **THEN** Host 按 `plugin_capability_detached` 结束，不返回视图、不读取正文，也不因为解析失败而改用工作区作用域或另一个会话

### Requirement: Live session updates and attachments

API SHALL 按授权提供会话内容和运行事实的有界增量。附件元数据、预览及原始字节 SHALL 分权，读取使用 Host 签发的作用域引用和大小限制。插件 SHALL 无法通过此接口读取内部分发帧、隐藏内容、宿主诊断和其他插件私有状态。

#### Scenario: 元数据授权不包含正文

- **WHEN** 插件有列表与元数据授权，随后读取消息正文、工具输出或附件
- **THEN** 请求按各能力拒绝，订阅也不携带相关字段

#### Scenario: 恢复附件前撤销授权

- **WHEN** 手机重连并使用撤权前签发的附件引用
- **THEN** Host 拒绝读取，且不会恢复先前订阅中的受限内容

#### Scenario: 六个内容读授权各自独立

- **WHEN** 插件只被授予附件元数据与工具结果两项读授权，随后请求附件预览、附件字节或工具元数据
- **THEN** 每次请求按目标能力拒绝，且不读取会话正文、转录或附件资产；已授予的两项仍按各自绑定工作

#### Scenario: 投影范围与大小上限

- **WHEN** 插件读取已授权消息的附件元数据、附件分片或工具参数与结果
- **THEN** 结果只包含活跃分支上可见消息的内容部件，元数据每条消息最多 32 个附件，附件分片每次 1..512 KiB，读取总量受图像／PDF 20 MiB、视频与普通字节 30 MiB 的分级上限约束，工具参数超过 8000 字符、工具结果超过 16000 字符时截断并标记，选择器不超过 512 字符

#### Scenario: 越限与私有字段不进入结果

- **WHEN** 插件读取已知超过读取上限的附件，或投影里带有宿主诊断与其他插件的私有字段
- **THEN** 元数据只用 `exceedsReadLimit` 布尔值说明不可读，读取按稳定错误码拒绝且不交付字节、路径或引用；结果只放行 `metadata.pluginPrivate[本插件]`，其余字段不出现

### Requirement: Selected-session metadata writes

单会话元数据写入 SHALL 按当前附件托管的工作区和区块实例冻结的会话提交。Host SHALL 从已复核的安装与活动 owner 租约派生授权。每次动作只调用一个领域写入口，并在交付领域确认的元数据前复核同一绑定。

#### Scenario: 载荷指定别的会话或工作区

- **WHEN** 已授权会话行的插件在载荷里额外带上另一个会话 ID 或工作区路径
- **THEN** Host 拒绝非法载荷。目标与能力只来自已复核的实例和附件，渲染器的当前选中行不能改写实例目标

#### Scenario: 实例没有冻结目标或租约已轮换

- **WHEN** 区块实例打开时没有冻结会话，或该会话作用域的 owner 租约已释放、轮换
- **THEN** CLI 不列出该写动作或按拒绝结算，不签发写绑定，也不发私有写帧

#### Scenario: 已读 CAS 未命中

- **WHEN** 插件带 `expectedUnreadAt` 请求标记已读，但该会话已有更新的未读时间
- **THEN** 回执是 `stale` 并带领域当前的 `unreadAt`，该会话不会被标成已读

#### Scenario: 没有真实用户手势

- **WHEN** 区块实例的 `commandId` 已被消费，或动作声明没有 `gesture: true`／`access: "write"`
- **THEN** CLI 在签发写绑定与发帧之前按拒绝结算，不产生任何元数据写入；Host 侧一次请求只接纳一次手势，不按环境推断用户是否点过

#### Scenario: 同一动作重发与换代

- **WHEN** 同一写绑定身份用同一 `commandId` 重发同一动作，或换代后重新签发的绑定重发同一 `commandId`
- **THEN** 同一绑定身份内重发返回原回执且只写入领域一次。换代后的新绑定按当前领域状态裁决

#### Scenario: 置顶、归档与恢复各调一个单写入口

- **WHEN** 已授权该动作的会话行插件提交 `{ pinned: boolean }` 或 `{ archived: boolean }`
- **THEN** Host 分别只调用 `setTaskPinned` 与 `archiveTask`／`unarchiveTask`，回执是领域确认后的有界元数据且不带 `pinned`/`archived` 成员关系；列表成员变化由领域 `workspace_task_list_changed` 驱动重读

#### Scenario: 删除已归档目标已恢复（受 guard 保护的空操作）

- **WHEN** 已授权 `session.deleteArchived` 的会话行插件提交确认值为 `true` 的删除表单，而该会话在提交前已退出归档
- **THEN** Host 只调用批量归档删除（`deleteArchivedTasks`），不调用单条 `deleteArchivedTask`；回执是 `conflict` + `deletion.outcome: "conflict"` 且会话与历史都保留，CLI 按 `error` + `receipt.status: "stale"` 结算并请列表所有者重读一次，不重发帧

#### Scenario: 删除已归档成功或结果未确认

- **WHEN** 批量归档删除把目标记为已删除，或帧发出后撤权、换代、超时导致终态不明
- **THEN** 成功时回执是 `deleted` + `retryable: true` + `deletion.outcome: "deleted"`，不携带任何会话元数据；终态不明时按 `unknown` 结算为 `error` + `receipt.status: "unknown"`，不自动重试也不重发第二帧

#### Scenario: 删除已归档缺少确认勾选

- **WHEN** 插件用按钮点击提交，或表单没有声明具名确认勾选框、勾选值为 `false`，或载荷带有额外字段
- **THEN** CLI 在签发写绑定与发帧之前按 `rejected` 结算，不产生任何删除，也不消耗 `commandId`

#### Scenario: 分组写不可用

- **WHEN** 插件提交 `session.group`
- **THEN** Host 拒绝动作且不调用任何领域写方法，私有帧也不接受该动作

#### Scenario: 提交前撤权或换代

- **WHEN** 附件在动作进入领域写之前或写完之后被撤权、断开或换代
- **THEN** Host 不交付回执（按不可用结束），也不把这次结果当成已提交的元数据

### Requirement: Workspace-scoped session creation

`session.create` SHALL 从当前附件的本地工作区进入现有 `workspace.automations.actions` 原生区块。动作声明必须为 `access: "write"` 和 `gesture: true`，且 `requires` 恰好包含 `workspace.section.run` 与 `session.create`。提交必须持有这两项工作区授权并通过既有的原生手势校验。

#### Scenario: 在当前工作区创建会话

- **WHEN** 用户在已授权的工作区区块点击按钮或提交表单，输入为空或只包含表单声明的有效任务 `mode`
- **THEN** CLI 按 `action` 判别发送一条 `nativePlugin/writeSessionMetadata` 帧，帧中省略 `sessionId`。Task/Session owner 只调用一次 `createTask`，传入绑定工作区和可选的模式。私有回执携带领域确认的新会话元数据及新分配的 `sessionId`。区块结算沿用有界状态，两端沿用任务列表变更事件。创建无需选中会话、运行 runner 或读取自动化数据

```text
可信原生区块提交 → CLI 认证附件 + 当前工作区绑定 + commandId 去重
  → 私有 stdio 写帧 → 本地托管工作区复核 + 一次性手势接纳
  → createPluginSessionMetadataBridge → workspace owner commit → tasks.createTask
  → 领域确认的新会话元数据 → 再次复核 → 有界回执
```

#### Scenario: 拒绝目标注入或无效授权

- **WHEN** 创建帧带有 `sessionId`、输入包含无效模式或额外字段、区块或任一动作授权无效，或附件与托管工作区不再匹配
- **THEN** 在进入领域写前拒绝。Host 只接受已认证的本地工作区，且 owner 只接受与绑定匹配的工作区作用域

#### Scenario: 重复提交和不确定回执

- **WHEN** 同一区块实例重发已结算的 `commandId`、Host 在同一绑定与工作区收到重复的创建指令，或附件在派发后失效
- **THEN** 授权仍有效的重发复用进程内有界去重，交付原回执。派发后作用域失效时只返回 `unknown`，且省略会话元数据。创建不可重试，也不自动重发

### Requirement: Workspace-private session grouping

`session.group` SHALL 仅接入工作区私有分组，不接受全局组、系统组或其它工作区的分组。Task/Session 领域 SHALL 作为组、成员与排序的唯一所有者，在一次事务里核对冻结会话、目标组和原成员归属，再修改当前工作区内的成员关系或顺序。工作区身份按 `workspaceIdentity?.trim() || workspacePath` 比较；历史组不得因首次插件写入被迁移为私有组。

#### Scenario: 将会话移入本工作区的私有组

- **WHEN** 用户在已授权的会话动作上发起分组，且冻结会话未分组或位于本工作区私有组
- **THEN** 领域只修改该会话与当前工作区私有组的成员关系，沿既有列表变更事件刷新两端，不调用全局分组重排

#### Scenario: 源或目标不是本工作区的私有组

- **WHEN** 源成员关系属于全局组或系统组，或者目标是全局组、系统组、其它工作区的组、已删除的组
- **THEN** 拒绝整个动作，不从原组移除会话，也不改动任何组顺序或成员

#### 领域实现要点

- 唯一写入口是 `TaskIndexRepo.moveTaskToWorkspacePrivateGroup`（`packages/services/src/session/taskIndexRepo.ts`）：单条 `BEGIN IMMEDIATE` 事务里依次核对权威 task 行、目标组归属与原成员归属，再写成员关系；不调用 `applyGroupedTaskViewOrder`。
- 私有组身份由工作区 key 派生：`workspace-private-group-<sha256(workspaceKey) 前 24 位>`。归属可由 ID 重新判定，因此复用现有 `task_groups` / `task_group_members` / `task_group_view_node_orders` 三张表，不新增表、不改冻结 schema-v1。
- 事务内拒绝且不留部分写入：task 行不存在、已删除、已归档或已置顶；显式给出的目标组 ID 不等于本工作区私有组 ID，或该组行已不存在；原成员关系指向别的组（全局组、系统组、其它工作区组、历史 workspace 组）。
- 只写三件事：首次创建时 `INSERT OR IGNORE` 私有组与其顶层顺序行（不改动其它组已有 `sort_order`）、本工作区 `(workspace_key, task_id)` 成员行（组内位置追加到末尾，不改写其它成员顺序）、删除该 task 自己的顶层混排顺序行。
- 读取与既有重排口径：`queryGroupedTaskViewStructure` 与 `queryGroupedTaskView` 只暴露本 scope 工作区可见的私有组及其顶层顺序、成员；`applyGroupedTaskViewOrder` 不重写其它工作区私有组的顺序行，并拒绝把任务写入非本 scope 拥有的私有组或跨工作区写入私有组；一次性 workspace bootstrap 不接管已在私有组内的任务。
