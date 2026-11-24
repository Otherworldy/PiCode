# plugin-session-metadata

已打开的本地工作区可通过会话行的工作区区块调用 `session.list`。动作需独立持有 `workspace.section.run` 和 `session.list`，私有读取只接受当前附件工作区。选择器只允许 `kind`、`sortBy`、`search`、`offset` 和 `limit`。额外字段在调用任务服务之前拒绝，私有帧返回 `invalid_request`。并发移除导致请求偏移超出列表尾部时，返回同偏移的空页并结束分页。

原生插件「会话列表与元数据动作」的宿主侧适配器（OpenSpec `native-plugin-projects-sessions`，task 3.2）。
插件不看 Task/Session 领域服务的内部实现：宿主把已认证的绑定、动作目标与用户手势解析好，适配器只做校验、
单一所有者提交与有界回执。

## 状态所有者

| 状态                                       | 所有者                                                                                                 |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| 会话元数据（标题、置顶、未读、归档、分组） | `packages/services/src/session` 与 `picodeTaskServiceAdapter` 的单写入口                               |
| 归档删除                                   | `deleteArchivedTasks`（逐项 `taskIndexRepo.deleteArchivedTask`：归档 guard + tombstone，保留会话历史） |
| 列表投影                                   | 领域事件 `workspace_task_list_changed` 驱动两端各自重读                                                |
| 列表变更信号                               | 任务索引 owner（装配注入 `changes` 端口）；本模块只当重读信号，不转发事件载荷                          |
| 作用域、安装代次、授权代次、用户手势       | owner 端口（`NativePluginAuthority`），本模块只调用不复刻                                              |
| commandId 回执记忆                         | 本模块进程内（有界），**不是**持久幂等表                                                               |

## 动作与副作用

| 动作                     | 读/写 | 作用域    | 领域调用                                                          |
| ------------------------ | ----- | --------- | ----------------------------------------------------------------- |
| `session.list`           | 读    | workspace | `listTaskList`（只带绑定工作区，`offset + limit` 有限扫描后切片） |
| `session.create`         | 写    | workspace | `createTask`（只传模式；标题来自首条用户输入）                    |
| `session.rename`         | 写    | session   | `renameTask`（显式标题走 `titleRevision`）                        |
| `session.pin`            | 写    | session   | `setTaskPinned`                                                   |
| `session.unread`         | 写    | session   | `setTaskUnread`（已读透传 `expectedUnreadAt` 做 CAS）             |
| `session.archive`        | 写    | session   | `archiveTask` / `unarchiveTask`                                   |
| `session.deleteArchived` | 写    | session   | `deleteArchivedTasks`（批量归档删除，逐项 guard）                 |

- `session.group` 当前仍按 `plugin_capability_unsupported` 拒绝：领域侧已有唯一私有组写入口
  `TaskIndexRepo.moveTaskToWorkspacePrivateGroup`（经 `ZCodeWorkspacePrivateGroupPort` 暴露给本地窄端口，
  不属于 `IZCodeTaskService` 这个 RPC 面），但插件载荷、私有写帧与手势接线尚未定义，目录也未声明可用。
  分组不得借用全局重排 `applyGroupedTaskViewOrder`。
- 写动作必须有宿主接纳的一次性用户手势；读动作不需要。缺注入、抛错或非 `true` 一律按没有手势处理。
- 只调批量归档删除：单条 `deleteArchivedTask` 会先删 Pi 会话文件再检查归档状态，已恢复的会话会被删掉历史。
  目标在提交前退出归档时批量接口把它记进 `skippedTaskIds`，回执是 `conflict`（`task-state-conflict`），会话与历史都保留。

## 读取、分页与订阅

```text
session.list 输入 --> kind/sortBy/search 直接落到 listTaskList
                    --> offset + limit <= MAX_SCAN，按 offset+limit 一次扫描后切片
                    --> 有界页（不含路径/正文），hasMore 与 nextOffset 由 total 计算

session.list 订阅 --> owner 复核（与单次读取同一 scope）
                  --> 先订阅变更，再经 owner.deliver 返回第一页
                  --> 第一页读取期间的提交合并成一次补读，不并发读取或丢信号
                  --> 每个 owner 事件合并成一次重读（不重叠、不推增量）
                  --> 撤权/移除/换代：终止订阅并交付 closed；领域失败：failed，订阅保留
```

- 分页：领域查询没有 offset，桥只能按 `offset + limit` 有限扫描再切片；`PLUGIN_TASK_METADATA_MAX_SCAN`（500）
  是单页能触达的最大行数，超过直接拒绝（`invalid-input`），不能靠无界翻页绕过。并发修改期间 offset 分页
  可能重复/跳过行，与领域游标无关；稳定深分页要等任务索引提供游标。
- 过滤：`kind`（timeline/active/pinned/archived）、`search`、`sortBy` 原样交给领域，桥内不做二次筛选或排序。
- 订阅只接受 `session.list`：没有新动作 ID，授权仍是 workspace 级 `session.list`；单会话动作没有可重读的列表页。
  订阅只观察第一页，`offset` 传给订阅会被拒绝。
- 事件只当重读信号：`workspace_task_list_changed` 的路径、task meta 与 unread 信号都不转交插件。
  每次交付前重新走 owner 复核，同一 scope 复核失败即终止订阅（撤权、移除、附件换代都会命中）。
- 读取等写：同一绑定 + 工作区已接纳的写会先落定再查领域（read-after-write）。只等已接纳的写，不排队新写，
  读不会因此触发领域写，也没有超时兜底。
- 非法输入（未知 kind/sortBy、offset 越界或负数、search 超长）在读取前拒绝（`rejected`），不调用 owner，
  也不查领域。

## 并发与重放

```text
动作 --> 动作目录校验 --> 读：deliver（authorize → 等在途写 → 领域读 → authorize）
                         写：commit（authorize → prepare → authorize → write）
                                                            |
                                   同一 commandId：在途共享一个 promise，结束后记住回执
                                                            |
                                     回执（replayed 表示本进程内返回过同一 commandId）
```

- 不排队、不预接受：写动作直接 `await` 领域服务；同一 `commandId` 的并发调用共享同一个在途 promise，
  不产生「已接受但未执行」的中间态，也没有隐藏队列。
- 回执记忆只在进程内、有界（默认 64 条）。去重键包括签发绑定、工作区、会话、动作和 commandId；不同绑定（包括两个插件）不复用回执。
- **不承诺重连重试**：这些元数据写没有持久幂等表，Host 重启后同一 `commandId` 会重新执行。
  `retryable` 只表达重发本身是否安全：读动作与归档删除为 `true`（归档 guard 保证不删历史），其余写动作为 `false`。
- 回执一律用领域确认后的 meta（例如 `renameTask` 返回的 `titleRevision`），不用本地乐观值：与另一端并发改名时，
  置顶/归档回执里是当前已确认标题。
- 已读 CAS 未命中时返回 `stale` 并带当前 `unreadAt`，不假装已读。

## 作用域与授权

- `workspaceKey` 一律按 `workspaceIdentity?.trim() || workspacePath` 计算，目标由宿主解析；插件载荷里没有工作区。
- 作用域形状与 `NativePluginAuthority` 的 scope 同形（`kind` / `workspaceKey` / `sessionId`），owner 端口按逐字段比较复核；
  本模块不新增授权状态，也不读 `plugin_capability_grants.json`。
- owner 复核失败的错误原样上抛（`plugin_authority_*`），不改写成插件可读文案；领域失败只回稳定码 `task-service-failed`，
  不回放领域文案（避免带出本地路径等内容）。

## 私有读帧 `nativePlugin/readSessionList`（3.2 已接线的只读面）

```text
帧 {workspace, input}  （@picode/shared 的 zcodeNativePluginWorkspaceTaskReadParamsSchema）
  → Host 托管复核：本工作区的主 stdio client、非远端、帧工作区 == Host 托管工作区
  → createPluginSessionListReadReader：绑定 workspaceKey + 读取前后复核 authorize
  → 适配器 run("session.list") → owner.deliver（作用域必须等于绑定工作区）→ listTaskList
  → 帧结果：有界页（offset / hasMore / nextOffset）| invalid_request / list_failed | unavailable
```

- 装配位置：`packages/services/src/picode-agent/nativePluginSessionList.ts`（应答与 reader，接线到
  `picodeAgentService` 的 `readPluginSessionList`，由 `node.ts` 在 `desktop-local` 注入 `IZCodeTaskService`）。
  帧不注册为 RPC，渲染器与插件页面都拿不到这个入口。
- 只读：`commit` 明确拒绝；读路径不记忆 commandId、不推增量、不启动 Agent/插件进程。分页仍是适配器的
  `offset + limit` 有限扫描，超出 `PLUGIN_TASK_METADATA_MAX_SCAN` 的请求在读取前拒绝。
- 作用域比对在 owner 端口上：跨工作区、单会话作用域与缺失的 workspaceKey 都拒绝，因此这条帧读不到别的工作区。
- 帧上限与枚举（`NATIVE_PLUGIN_SESSION_LIST_LIMITS` / `..._KINDS` / `..._SORT_BY`）是适配器常量的 wire 镜像，
  由 `nativePluginSessionList.test.ts` 与类型断言守住两边一致。

## 尚未接入（装配层）

- 能力目录已区分 `session.list`/`session.create`（工作区）和单会话写（目标会话）；在 Host 装配之前不声明可用。分组能力未加入目录。
- 私有写帧 `nativePlugin/writeSessionMetadata` 已接入 `session.rename`/`session.unread`/`session.pin`/
  `session.archive`（适配器在 `packages/services/src/picode-agent/nativePluginSessionMetadataWrite.ts`，
  回执与列表帧的单条投影同形，不带 `pinned`/`archived` 成员关系）与 `session.deleteArchived`。
  删除走**独立严格删除结果**：`deleted`（`deletion.outcome: "deleted"`，不带会话元数据）、
  `conflict`（目标已退出归档时受归档 guard 保护的空操作，`task-state-conflict`）与 `failed`
  （`deletion.outcome: "failed"`），三者的 `retryable` 都是 `true`；`rejected`/`unknown` 不可重发。
  `session.create` 在 `workspace.automations.actions` 使用同一私有帧、工作区绑定与相同的回执去重边界。
  写帧不带 `sessionId`，动作需要 `workspace.section.run` 和 `session.create` 两项授权及一次可信手势，
  只接受可选的任务 `mode`。唯一领域调用是 `createTask`，成功回执的会话元数据由领域生成。
  `session.group` 继续拒绝。
- 动作 → 插件的映射（哪个插件的哪个 action 调哪一类领域动作）由宿主动作桥按清单声明完成；本模块只接受已解析调用。
  私有读帧只接 `session.list`，写动作经 CLI 认证区块和独立的私有写帧提交。
- 列表订阅需要装配注入 `changes` 端口（任务索引 `taskIndexSyncer.onDynamicWorkspaceEvent` 里过滤
  `workspace_task_list_changed`，只转发信号）。未注入时订阅明确拒绝（`plugin_capability_unsupported`）。
- owner 端口由 `pi-host` 的 `NativePluginAuthority` 满足结构类型；附件换代、租约轮换与撤权不需要本模块感知。
  当前 `bootstrap` 的 `NativePluginRuntimeAuthority` 只对外暴露 `issueBinding`/`readAsset` 等方法，
  接本适配器时需要转发 `authorize`/`commit`/`deliver`（不要复制授权状态）；私有读帧用的是宿主管控工作区上的
  同形 owner（`createNativePluginSessionListOwner`），不复用插件绑定。
- 领域列表查询没有游标：稳定的深分页需要任务索引新增游标，桥内 offset 扫描只覆盖前 500 行。
- `packages/services/src/index.ts` 已转发适配器工厂、分页与订阅类型，但仍未转发载荷校验函数与
  `PluginTaskMetadataListInput` 等输入类型；其它包要用它们时补到公开导出，不要在业务代码里重写校验。
- 用户手势的接纳点（沙箱/渲染器/手机 bridge）不在本模块，注入前不得把页面转交的手势当作真实手势。
