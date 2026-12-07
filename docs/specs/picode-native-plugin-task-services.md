# 原生插件自动化领域投影与会话写入

## 自动化读取

`workspace.automations.read` 是 `workspace.automations.actions` 上的工作区读取能力，契约版本为 1。自动化定义和运行记录由 `AutomationRepo` 持有，插件通过现有 `AutomationService.list` / `listRuns` 获取投影。

仅接受两个严格请求形状：`{ view: "list" }` 和 `{ view: "runs", automationId: string }`。工作区由受信 Host 从当前附件推导，键为 `workspaceIdentity?.trim() || workspacePath`。`automationId` 必须是显式 id，长度有界，只接受 `[A-Za-z0-9][A-Za-z0-9._-]*`，禁止 `..`。未知视图、多余字段和非法 id 返回 `invalid_request`。作用域外 id 返回 `out_of_scope`。插件读取权限不包含自动化写入和调度操作。

## 交付形状

### `PluginAutomationSummary`

| 字段                                             | 语义                                             |
| ------------------------------------------------ | ------------------------------------------------ |
| `automationId`                                   | 自动化 id                                        |
| `title`                                          | 标题，≤ `maxTitleChars`（截断）                  |
| `cronExpr`                                       | 兼容展示用的 5 段 cron，≤ `maxCronChars`（截断） |
| `enabled` / `lifecycleStatus` / `dispatchStatus` | 现有领域枚举，原样投影                           |
| `runCount` / `maxRuns`                           | 累计运行数与非负上限；`maxRuns` 缺省为 `null`    |
| `nextRunAt` / `lastRunAt` / `updatedAt`          | 毫秒时间戳或 `null`                              |

### `PluginAutomationRunSummary`

| 字段                                      | 语义                                                                         |
| ----------------------------------------- | ---------------------------------------------------------------------------- |
| `runId`                                   | 运行 id（`automationId:scheduledAt` / `automationId:manual:uuid`），不含会话 |
| `automationId`                            | 所属自动化                                                                   |
| `trigger`                                 | `schedule` / `manual`                                                        |
| `dispatchStatus`                          | `claimed` / `dispatched` / `failed_to_dispatch` / `skipped`                  |
| `outcome`                                 | `running` / `succeeded` / `failed` / `stopped`，未产出时为 `null`            |
| `attempts`                                | 本 run 的派发尝试次数                                                        |
| `scheduledAt` / `createdAt` / `updatedAt` | 毫秒时间戳；`manual` 没有 `scheduledAt`                                      |

两个视图各自返回 `kind: "list" | "runs"`、`items`、`total`、`truncated`。

## 上限

```ts
PLUGIN_AUTOMATION_PROJECTION_LIMITS = {
  maxAutomations: 20,
  maxRuns: 20,
  maxTitleChars: 200,
  maxCronChars: 100,
  maxRunIdChars: 200,
};
```

- 列表与运行记录按上限**截断并标记**（`truncated`），`total` 仍是作用域内的完整条数。部分事实加
  明说被截断，比整次失败有用。
- 文本字段（标题、cron）也按上限截断：它们是用户可见的展示数据，不是宿主映射 bug。
- 标量越界（枚举不认识、计数为负、非安全整数）按**错误**拒绝——那是宿主投影 bug，不能伪装成事实。
- `maxAutomations` 与领域层 `AUTOMATION_CREATE_LIMIT`（20）同值：作用域内不可能超出，`truncated`
  在自动化列表上恒为 `false`，留着是为了让上限与总数字段对宿主的接口稳定。
- 请求侧还受 runner 既有的每动作调用次数、单次输入 `maxInputBytes` 与两帧在途上限约束，本条切面
  不重复定义这些数字。

## 排除字段（敏感隔离）

以下字段在投影里**不存在**，既不下发也不作为请求入参：

| 排除项                                                                 | 来源                     | 原因                                                   |
| ---------------------------------------------------------------------- | ------------------------ | ------------------------------------------------------ |
| `prompt`                                                               | `ZCodeAutomation.prompt` | 用户与模型的原始指令，属于会话内容面，不是任务列表事实 |
| `workspacePath` / `workspaceIdentity` / `workspaceKey`                 | 自动化记录               | 宿主身份与文件路径，插件拿不到可跨工作区寻址的字段     |
| `sessionId` / `targetTaskId` / `ZCodeAutomationRun.runId` 内的会话部分 | 自动化定义与运行记录     | 跨会话引用：拿到就能指向别的会话，等于绕过会话级授权   |
| `error` / `lastError` / `retryAt` / `dispatchAttempts`                 | 自动化记录               | 宿主诊断与重试内部状态；错误原文常含路径与内部标识     |
| `modelSelection` / `mode`                                              | `ZCodeAutomation`        | 模型与权限意图属于调度配置，不是运行状态               |
| `scheduleRule` / `endAt` / `scheduleEditedByUser`                      | `ZCodeAutomation`        | 权威重复规则是宿主调度内部表示；只看 `cronExpr` 展示   |
| 模型凭据、请求头、任何 secret                                          | —                        | 与本切面无关，且永不下发                               |

「排除」是**交付侧**的保证：投影函数只从领域行取上表以外的字段，插件即使拿到完整 DTO 也无法反推
被排除的值。

## Host 只读接线

CLI 通过私有 stdio 帧 `nativePlugin/readWorkspaceAutomations { workspace, input }` 请求。窗口 Host 复核帧形状、受信主 stdio 客户端和托管工作区的路径与身份，仅在有效本地工作区内读取。读取完毕后再次复核绑定。结果为 `available`（共享 schema 校验后的有界投影）、`failed`（投影稳定码）或 `unavailable`（帧、连接或目标无效）。结果无原始异常文本。

### CLI runner 接线

自动化区块从 `workspace.automations.actions` 贡献启动 runner，使用 `workspace.automations.read` 读取并订阅 `workspace.automations.changed`。首次执行已授权动作时，CLI 按同一工作区身份和事件保留一份私有订阅，并使用序号通知各区块实例。关闭区块、撤权或断开时释放实例租约。相关协议与进程边界见 [有界工作区变更监听](picode-native-plugin-workspace-changes.md) 和 [工作区任务失效的跨进程桥](picode-workspace-task-change-bridge.md)。

## 会话行单会话写接线（私有 stdio 写帧 `nativePlugin/writeSessionMetadata`）

3.2 的单会话写（当前放行 `session.rename`、`session.unread`、`session.pin`、`session.archive` 与
`session.deleteArchived`）走同一条私有写帧。一次动作一帧，不重试、不补发。
`session.create` 是工作区作用域、需要另一套目标与手势口径；`session.group` 仍被领域拒绝（见下）。

```text
CLI 区块实例（session.row）
  → 声明复核：access: "write" + gesture: true，requires 恰好是这一项能力
  → 实例目标：打开时按活动 owner 租约冻结的 sessionId（动作时再核对同一作用域租约仍在）
  → 当前装配复核：贡献仍在同一视图代次、仍是 session.row、仍声明这条动作
  → 载荷白名单 → commandId 一次性消费（副作用之前）
  → 会话作用域写绑定（{ session, sessionId, workspaceKey }，同附件/安装代次）并复核
  → nativePlugin/writeSessionMetadata { workspace, action, sessionId, binding, commandId, input }
  → 回执前复核绑定与实例 → 结算 ok(+receipt) / rejected / error
```

- 帧的 `workspace` 只用于与 Host 托管工作区比对；`sessionId` 是 CLI 冻结的目标，Host 不按渲染器或
  宿主的「当前选中行」重新解析（不存在环境授权来源）。`binding`（`bindingId` + `generation`）只作
  Host 回执记忆的键，不是授权。
- 授权只由 Host 派生：托管 stdio 主客户端 + 本地工作区 + 帧工作区一致 + 动作→授权 ID 的常量映射。
  帧里没有能力集合、附件 ID 或插件自报的绑定代次；多余字段整帧拒绝。
- 一次请求只派发一次，Host 侧一次请求只接纳一次手势闩。除删除已归档外没有持久幂等表：换代、重新签发的
  绑定或 Host 重启后同一 `commandId` 重新执行领域写，那些动作的 `retryable` 恒为 `false`。删除已归档
  的 `retryable: true` 来自领域的归档 guard（重发安全），但 CLI 也不因此自动重试。
- 帧结果有五个稳定终态，把「还没进入领域」「领域拒绝/失败」与「已派发但这一次无法确认」分开：

  | 状态           | 含义                                                                   | 是否派发过领域 |
  | -------------- | ---------------------------------------------------------------------- | -------------- |
  | `ok` / `stale` | 领域确认（`stale` 表示已读 CAS 未命中），带 `session` 投影             | 是             |
  | `rejected`     | Host 在派发前拒绝：动作不在本切片、能力不符、载荷/目标非法、没有手势   | 否             |
  | `failed`       | 派发过，领域拒绝或失败（稳定码）                                       | 是             |
  | `unknown`      | 已派发，但这一次无法确认终态：写后绑定失效、回执越界、重放交付复核失败 | 是             |
  | `unavailable`  | 帧不可交付：帧不合格、客户端不受信、工作区不一致、写端口缺失           | 否             |

- 帧的 `session` 投影只有 `title`/`titleRevision`/`unreadAt`/时间戳：置顶与归档回执**不带**成员关系
  （`pinned`/`archived` 只由列表 `kind` 决定），`ok` 即领域确认，渲染器靠领域
  `workspace_task_list_changed`（`task_pinned`/`task_archived` 等）刷新既有列表，不由回执推断成员关系。
- 删除已归档是**独立的严格删除结果**，不复用元数据回执：

  | 状态                                   | 载荷                                                                             | 是否派发过领域 |
  | -------------------------------------- | -------------------------------------------------------------------------------- | -------------- |
  | `deleted`                              | `retryable: true` + `deletion { sessionId, outcome: "deleted" }`                 | 是             |
  | `conflict`                             | `retryable: true` + `code: task-state-conflict` + `deletion.outcome: "conflict"` | 是             |
  | `failed`                               | `retryable: true` + 稳定码 + `deletion.outcome: "failed"`                        | 是             |
  | `rejected` / `unknown` / `unavailable` | 与元数据写同义                                                                   | 否／已派发不明 |

  `deleted` 不携带任何会话元数据：这一行已经从列表里消失，插件只能重读有界列表，不能靠回执猜标题、
  成员关系或历史是否还在。`deletion.sessionId` 回显实例冻结的目标，用来确认删掉的是自己请求的那一行。

- 只走**批量归档删除**（`deleteArchivedTasks`，同事务归档 guard + tombstone）：单条 `deleteArchivedTask`
  会先删 Pi 会话文件再检查归档状态，已恢复的会话会被删掉历史，所以这条路径连它都不能调用。目标是
  提交前已退出归档（或被别处删除）时，批量接口把它记进 `skippedTaskIds`，回执是 `conflict`，会话与
  历史都保留——这是一次**受 guard 保护的空操作**，不是失败，也不是第二种成功。
- `retryable` 只对这一个写动作是 `true`：归档 guard 让重发安全。CLI 仍不自动重试：`conflict` 按
  `error` + `receipt: { status: "stale" }` 结算并请列表所有者重读一次，`unknown` 按 `error` +
  `receipt: { status: "unknown" }` 结算，两者都不重发帧、不轮询。
- 目标只能是**本窗口已托管的 active 会话行**：与其它单会话写一样由 `session.row` 实例按活动 owner
  租约冻结 `sessionId`，动作时复核同一作用域租约仍在。没有冻结目标、租约轮换、会话结束或附件换代
  都不签发绑定、不发帧；载荷里没有会话或工作区字段，因此删不到别的行，也没有「全删」入口。
- 确认手势与其它写动作不同：`session.deleteArchived` 只接受**表单提交**，表单必须声明一个具名确认
  勾选框（`confirmDelete`，`type: "boolean"`）且提交值必须正好是 `true`；按钮点击、缺字段、`false`
  或任何额外字段都在发帧前按 `rejected` 结束。确认文案由插件声明在字段标题里，用户看得见「要删哪一行
  的已归档会话」，不会与普通按钮误触混淆。
- `session.create` 与 `session.group` 仍未接入：前者是工作区作用域、没有冻结的会话目标；后者的现有
  领域排序会删除 Host 全局组顺序。两者都按 `plugin_capability_unsupported` 拒绝。

- 回执不带 `replayed`：CLI 在自己的区块实例上按 `commandId` 保存**有界终态**并原样回放（同一实例内
  重复调用拿到同一次结算，不再发帧），Host 的进程内记忆只是同一 `commandId` 的领域幂等守卫，不再
  对外宣告重放。
- 领域仍是唯一所有者：`renameTask` / `setTaskUnread` / `setTaskPinned` / `archiveTask` /
  `unarchiveTask`，每个动作只调一个单写入口。已读 CAS 的裁决只取领域结果：窄端口上的
  `clearTaskUnreadIfMatches` 返回 `cleared`，`cleared: false`（含该行已被别处清除）就是 `stale`，
  不从 `unreadAt` 反推。已清除是合法状态，领域没有当前未读时间时回执**不带** `unreadAt`。
- 区块结算只有三态，外加一个**有界回执**：`ok`/`stale` → `outcome: "ok"` 且带 `receipt: { status }`
  （`stale` 表示这次跑过但没有清除未读）；`rejected` → `rejected`（未进入领域，不能当失败重试）；
  `failed` → `error`；`unknown`、写后超时或撤权/断开导致取消 → `error` 且带
  `receipt: { status: "unknown" }`（已派发、终态不明，只能重读列表）；`unavailable` → `rejected`。
- 写绑定挂在这一条贡献上：签发时带 `contributionId`，运行时要求该贡献仍在当前装配代次、仍是
  `session.row`、且自己声明了这条会话写动作（`access: "write"`、`gesture: true`、`requires` 恰好
  这一项能力）。贡献作用域是 `workspace`、绑定作用域是 `session`，两者的差异只由这条显式规则成立，
  不从附件或工作区租约「顺带」推导。
- **手势证明在渲染器一侧，不随帧传输**：宿主渲染的原生区块只用声明树渲染，插件代码（沙箱页或
  runner）不在渲染进程里执行，因此到达 `onInvoke` 的只有宿主组件的事件。`NativePluginUiButton` /
  `NativePluginUiForm` 检查提交按钮的原生点击，真实的键盘激活同样通过按钮。表单拦截默认提交。
  浏览器也会为程序化表单提交生成 `isTrusted` 的 `submit` 事件，所以只用点击作为执行依据。
  `NativePluginUiView` 对 `trusted !== true` 的调用直接丢弃并同时只放行一次在途动作。沙箱的 `PluginSandboxPlatformPort.consumeUserGesture` 只覆盖沙箱
  页自己的一次性手势，与本条无关，也不被借用。
- **帧的可信边界是应用附件，不是帧字段**：`invokeSection` 控制帧由渲染器经本窗口应用附件发出，
  连接身份（`connectionAttachmentId` / `connectionGeneration`）由 Host 从该认证附件组装；CLI 的
  `readOwner` 会按工作区重算附件 id、核对当前连接代次与附件归属（`plugin_page_instance_detached`），
  所以帧不是「自称来自某个附件」，而是只能由那个附件发出。渲染器与插件页都填不了也改不了这两个
  字段；沙箱页的通道发不出这条控制目标。本切片因此**不**在帧上加 `trusted`/`gesture` 自报位：
  多一个能由调用方填的信任字段只会多一条伪造路径。
- **CLI 只证明自己能证明的东西**：声明精确（`access: "write"` + `gesture: true` + `requires` 恰好
  这一项）、实例冻结的选中行、同一作用域的活动租约仍在、写端口已注入。`commandId` 只是同一实例
  内的一次性去重键与 Host 回执记忆键，**不是**手势证明，也不参与授权判定。
- **回执在渲染器收口**：`sectionAction.receipt` 由 `packages/ui/src/NativePluginSections.tsx` 换成
  一条固定文案（`stale`/`unknown`），并按既有任务查询缓存所有者路径
  （`markTaskQueryCacheScopesStale`）标脏本工作区让任务行重读一次；`ok` 不提示也不刷新（领域标题/
  未读事件已经收敛），`rejected` 不提示（本来就没跑）。渲染器不重试动作、不轮询、不缓存会话行。
- 因此 `session.rename` / `session.unread` 在公开目录里仍保持 `supported: false`：门禁不再是
  「没有手势接纳点」，而是桌面会话行与配对 Web 的真实产品验收（回执文案、撤权、租约轮换与刷新）
  还没做。验收材料见
  [会话行单会话写夹具](../../openspec/add-native-plugin-platform/fixtures/native-session-metadata/README.md)。

## 验收

自动化投影须覆盖严格参数、工作区隔离、列表截断、敏感字段隔离，以及读取前后绑定复核。订阅须覆盖事件隔离与释放。

```bash
pnpm exec vitest run packages/services/src/session/nativePluginAutomationProjection.test.ts   packages/services/src/picode-agent/nativePluginWorkspaceAutomations.test.ts   packages/shared/src/plugin-task-services.test.ts
pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-workspace-changes.test.ts
```

会话行写渲染器反馈的覆盖项（`packages/ui/src/native-plugin-sections/receipt.test.ts`、
`packages/ui/src/NativePluginSections.test.tsx`、
`packages/ui/src/native-plugin-sections/SessionRowNativePluginSections.test.tsx`）：

- 回执映射：没有回执时不提示；`ok` 既不提示也不刷新（领域标题/未读事件已收敛）；`stale` 与
  `unknown` 各给一条固定文案并要求刷新。
- 提示形状：带 `data-testid="native-plugin-section-receipt"` 与 `role="status"`，不附重试入口，
  也不显示领域文案或会话数据。
- 刷新路径：`session.row` 挂载点把回调接到既有任务查询缓存所有者
  （`markTaskQueryCacheScopesStale`），参数是本行的 `{ workspacePath, workspaceIdentity }`；渲染器
  不新建行状态、不轮询、不重试动作。

```bash
(cd packages/ui && ../../node_modules/.bin/vitest run src/native-plugin-sections/receipt.test.ts \
  src/NativePluginSections.test.tsx \
  src/native-plugin-sections/SessionRowNativePluginSections.test.tsx)
```
