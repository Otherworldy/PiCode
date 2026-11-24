# 原生插件待办与自动化领域投影

## 目的

OpenSpec `add-native-plugin-platform` 的 4.4 要求「接入待办查询和明确写操作、自动化运行状态、
可用模型公开信息」，并验证「领域事件、上下文及敏感字段隔离，记录各能力的写入边界」。

本条切面交付**待办与自动化的领域投影基础**：公开能力 ID、请求白名单、有界 DTO、上限常量与
工作区作用域适配器，分别落在 `packages/services/src/todos` 与 `packages/services/src/session`；
同时交付 Host 侧私有 stdio 的只读应答与待办完成写帧。公开目录登记、CLI 侧 `hostRead` / 直接区块
动作与事件广播另行交付，本条切面不提前宣告插件可用。模型公开信息由既有模型目录切面
（`picode-native-plugin-model-catalog.md`）交付，不在这里重复。

投影复用现有领域服务端口，不新建读写路径：

| 领域                                            | 唯一所有者                                                     | 本条切面用的端口                               |
| ----------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------- |
| 待办行（状态、项目、分支、worktree、sessionId） | `TodoRepo` / `ITodoService`（`tasks-index.sqlite` 表 `todos`） | `list(workspaceKey)`、`complete(id)`           |
| 定时任务定义与运行台账                          | `AutomationRepo` / `AutomationService`                         | `list(scope)`、`listRuns(automationId, scope)` |

插件只经过这两条端口读取投影、提交一个具名完成动作。待办页、桌面 UI、手机远控与插件看到的是同一份
`TodoRepo` 结果，不引入第二份缓存或影子状态。

## 能力与作用域

| 能力 ID                                                              | 访问    | 作用域      | 契约版本 |
| -------------------------------------------------------------------- | ------- | ----------- | -------- |
| `workspace.todos.read`（`PLUGIN_TODO_READ_CAPABILITY`）              | `read`  | `workspace` | `1`      |
| `workspace.todos.complete`（`PLUGIN_TODO_COMPLETE_CAPABILITY`）      | `write` | `workspace` | `1`      |
| `workspace.automations.read`（`PLUGIN_AUTOMATIONS_READ_CAPABILITY`） | `read`  | `workspace` | `1`      |

- 三条能力都绑定 `workspace`：目标只能是用户在界面上选中的那个工作区。会话级或应用级都没有这些
  能力，插件不能用它们读别的项目。
- 完成动作是**独立的一条 write 授权**：持有 `workspace.todos.read` 不会让 `complete` 变得可用，
  反之亦然。授权面扩大不能来自「顺手」，只能来自新的一条能力。
- 自动化**只有**读能力。定义写入、启停、立即运行、重跑、删除与运行记录删除都不在本变更范围内
  （见 `proposal.md`：自动化定义写入明确排除），也没有被映射成「读授权的副作用」。
- 本切面发布 ID 与语义；`native-ui/catalog.ts` 的登记与 `supported` 置真、安装预览与详情文案
  （含中英文案）由接线切面交付。三条 ID 现均为 `supported: true`：`workspace.todos.read` /
  `workspace.automations.read` 走 `workspace.todos.actions` / `workspace.automations.actions` 的读动作，
  `workspace.todos.complete` 走同一待办区块的直接写动作（不经 runner）。事件与两种传输语义的接线
  见下文「事件与传输（CLI 接线已交付）」。

## 插件能说什么：请求白名单

请求字段集合是精确白名单，多一个字段就是协议错误：

```ts
type PluginTodoRequest = { view: "list"; status?: TodoStatus } | { view: "complete"; id: string };

type PluginAutomationRequest = { view: "list" } | { view: "runs"; automationId: string };
```

- **没有工作区字段**。工作区由宿主从当前附件的用户选区推导
  （`workspaceIdentity?.trim() || workspacePath`），插件既不能指定也不能覆盖。请求里出现
  `workspacePath`、`workspaceIdentity`、`workspaceKey`、`rootPath` 一律拒绝。
- **完成动作只带一个显式 id**。没有 `title` / `prompt` / `tags` / `status` / `attachments`，
  也没有 `sessionId`、`worktreePath`、`branchName`、`baseCommit`、`commit`、`force` 之类的
  执行控制字段：插件能说的是「完成这一条」，不是「把这一条改成什么」。
- **自动化请求没有调度与执行字段**。没有 `cronExpr`、`scheduleRule`、`interval`、`enabled`、
  `action`、`runNow`、`prompt`、`modelSelection`；出现即拒绝。自动化侧没有写视图。
- 未知 `view`、非对象载荷、多余字段一律按 `invalid_request` 拒绝。

id 形态（`todo.id` 与 `automationId` 共用一套解析，`parsePluginTaskId`，唯一实现在待办投影模块，
自动化投影直接复用）：

- 非空、≤ `maxIdChars`、无首尾空白、无 NUL 与控制字符；
- 不得含 `/`、`\`、`:`、`..`、空格，不得以 `.`/`-` 开头，不得带盘符；
- 只接受 `[A-Za-z0-9][A-Za-z0-9._-]*` 形态（待办的 `todo-1` 与旧 uuid 行都通过）。

id 是**显式**的：完成动作不接受「当前选中项」「最新一条」之类的位置语义，插件必须从自己刚读到的
列表里回传具体 id。

## 交付形状

字段全部是公开 DTO，没有原始行、没有绝对路径，也没有任何会话引用：

### `PluginTodoSummary`

| 字段                      | 语义                                                                 |
| ------------------------- | -------------------------------------------------------------------- |
| `id`                      | 待办 id，同 list 视图                                                |
| `title`                   | 标题，≤ `maxTitleChars`（超长截断，不报错）                          |
| `status`                  | `todo` / `running` / `needs_review` / `done` / `failed` / `canceled` |
| `tags`                    | 按行内顺序的标签，≤ `maxTags` 项，每项 ≤ `maxTagChars`               |
| `attachmentCount`         | 附件数量，不含路径与正文                                             |
| `createdAt` / `updatedAt` | 毫秒时间戳                                                           |

`PluginTodoListView`：`kind: "list"`、`items`、`total`（本工作区完整条数）、`truncated`。
`PluginTodoCompleteView`：`kind: "complete"`、`todo`（完成后的那一行投影）。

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
PLUGIN_TODO_PROJECTION_LIMITS = {
  maxItems: 100,
  maxTitleChars: 200,
  maxTagChars: 32,
  maxTags: 8,
  maxIdChars: 100,
};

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
- 文本字段（标题、cron、标签）也按上限截断：它们是用户可见的展示数据，不是宿主映射 bug。
- 标量越界（枚举不认识、计数为负、非安全整数）按**错误**拒绝——那是宿主投影 bug，不能伪装成事实。
- `maxAutomations` 与领域层 `AUTOMATION_CREATE_LIMIT`（20）同值：作用域内不可能超出，`truncated`
  在自动化列表上恒为 `false`，留着是为了让上限与总数字段对宿主的接口稳定。
- 请求侧还受 runner 既有的每动作调用次数、单次输入 `maxInputBytes` 与两帧在途上限约束，本条切面
  不重复定义这些数字。

## 排除字段（敏感隔离）

以下字段在投影里**不存在**，既不下发也不作为请求入参：

| 排除项                                                                                  | 来源                                        | 原因                                                   |
| --------------------------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------ |
| `prompt`                                                                                | `TodoItem.prompt`、`ZCodeAutomation.prompt` | 用户与模型的原始指令，属于会话内容面，不是任务列表事实 |
| `workspacePath` / `workspaceIdentity` / `workspaceKey`                                  | 两个领域行                                  | 宿主身份与文件路径，插件拿不到可跨工作区寻址的字段     |
| `worktreePath` / `baseBranch` / `baseCommit` / `branchName` / `attachments[].localPath` | `TodoItem`                                  | Git 与文件系统坐标；分支与 worktree 是宿主执行细节     |
| `sessionId` / `targetTaskId` / `ZCodeAutomationRun.runId` 内的会话部分                  | 两个领域行、run 行                          | 跨会话引用：拿到就能指向别的会话，等于绕过会话级授权   |
| `error` / `lastError` / `retryAt` / `dispatchAttempts`                                  | 两个领域行                                  | 宿主诊断与重试内部状态；错误原文常含路径与内部标识     |
| `modelSelection` / `mode`                                                               | `ZCodeAutomation`                           | 模型与权限意图属于调度配置，不是运行状态               |
| `scheduleRule` / `endAt` / `scheduleEditedByUser`                                       | `ZCodeAutomation`                           | 权威重复规则是宿主调度内部表示；只看 `cronExpr` 展示   |
| 模型凭据、请求头、任何 secret                                                           | —                                           | 与本切面无关，且永不下发                               |

「排除」是**交付侧**的保证：投影函数只从领域行取上表以外的字段，插件即使拿到完整 DTO 也无法反推
被排除的值。

## 写入边界

唯一的写操作是 `view: "complete"`，语义是「把这一条 `needs_review` 的待办标记完成」。插件面仍是
`workspace.todos.complete`，但 Host 侧只经**独立的私有写帧**提交，读取帧永远不承载写视图：

```text
插件动作（CLI 已完成能力/版本/作用域与 commandId 去重）
  └─ nativePlugin/completeWorkspaceTodo { workspace, todoId }
       └─ Host：严格帧 + 受信主 stdio + 本窗口工作区绑定复核
            └─ 投影：{ view: "complete", id } 白名单 + id 形态（parsePluginTaskId）
                 └─ authorize()                      ← Host 绑定复核（附件、代次、工作区）
                      └─ todos.list(workspaceKey)    ← 作用域复核：id 必须在本工作区列表内
                           └─ authorize()            ← 提交前再复核一次（撤权、换代、切工作区窗口）
                                └─ todos.complete(id)   ← 领域服务唯一写入口
                                     └─ 投影完成后的那一行
```

- **先授权，后提交**。能力、版本与作用域由 CLI 在发帧前完成；Host 在读取前与提交前各复核一次
  附件/代次/工作区绑定，第二次在写之前。任一次绑定复核抛错都不产生写入，插件收到的是这一次写帧
  的撤销结果（见「Host 完成接线」）。
- **作用域复核在提交前**。id 不在本工作区列表里按 `out_of_scope` 拒绝，且不调用 `complete`：
  跨工作区 id、已删除 id、别的插件私有记录都到不了领域服务。提交后还会核对返回行仍属于本次绑定
  的 `workspaceKey`；不属于按 `unavailable`，不把别的行交付给插件。
- **一次写完，不重试**。写帧只有一个终态、最多调用一次 `complete`；没有 accepted/retry 令牌，也
  不因为 `unavailable` 或回执发送失败补第二个响应。重复提交由 CLI 的 `commandId` 在副作用之前
  消费，帧本身不接收 `commandId`。
- **状态由领域服务裁决**。`complete` 只在 `needs_review` 且分支无提交、worktree 无未提交改动时
  成功；其余情况抛 `TodoStateError`，投影折成 `state_conflict`，行不变。插件不能借这条动作绕过
  合并规则，也不能传入 `commitDirty`。
- **成功后其他订阅者看到同一结果**。写入走 `TodoRepo`，待办页下次读取拿到同一个 `done` 行；本条
  切面不发布事件（见下节），因此「同一结果」目前由单一所有者保证，而不是由广播保证。
- **自动化零写**。适配器只持有 `list` / `listRuns` 两个方法，端口类型里没有 create/update/
  setEnabled/runNow/restart/delete；即使传入完整 `AutomationService`，投影也不会调用写方法
  （测试直接断言这些 spy 未被调用）。

失败代码：

| 代码              | 触发                                                                                                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `invalid_request` | 载荷不是对象、未知 `view`、多余字段、`status` 非法、id 形态非法                                                                                              |
| `out_of_scope`    | id 不在当前工作区的待办/自动化列表内                                                                                                                         |
| `state_conflict`  | 领域服务拒绝完成（状态不对、仍有提交或未提交改动）                                                                                                           |
| `unavailable`     | 端口抛出的非领域错误（存储不可用等），或返回的行不自洽（枚举、计数、时间戳越界）；不转发原文。写帧层面还包括帧不合格、客户端不受信、工作区不匹配或写端口缺失 |

## Host 只读接线（私有 stdio 帧）

4.4 的读取经两条私有 stdio 帧交付，只有已连接工作区的窗口 Host 能回答：

```text
CLI（Agent 进程）→ Host（窗口服务集合）
  nativePlugin/readWorkspaceTodos        { workspace, input }
  nativePlugin/readWorkspaceAutomations  { workspace, input }

Host 复核（顺序固定）
  → 帧形状严格（zcodeNativePluginWorkspaceTaskReadParamsSchema，多写字段整帧拒绝）
  → 客户端是本窗口托管的主 stdio 客户端、非远端工作区
  → 帧里的 identity/path 与 Host 已连接工作区完全一致（键口径 workspaceIdentity?.trim() || workspacePath）
  → 读取端口存在（待办来自服务集合的 ITodoService，自动化来自本服务内的 AutomationService）
  → 读取前、读取后各复核一次工作区绑定；撤权、断开或换代即丢弃这次读取
→ 交付只走投影：有界视图 / 投影稳定码 / unavailable
```

- 帧不带能力、插件或会话身份，也不带可寻址的工作区：`input` 是不透明载荷，字段白名单与上限仍
  由投影（`nativePluginTodoProjection.ts` / `nativePluginAutomationProjection.ts`）裁决。
- `readWorkspaceTodos` **只放行 `view: "list"`**。`view: "complete"` 是独立写授权，需要自己的
  提交与结算路径（见「写入边界」与「Host 完成接线」）：只读帧按 `invalid_request` 拒绝，且不调用
  任何领域写方法。
- `readWorkspaceAutomations` 只放行 `list` / `runs` 两个只读视图，端口只有 `list` / `listRuns`。
- 结果帧沿用文件读取的三种终态：`available`（Host 交付前用共享帧契约复验一次）、`failed`（投影
  稳定码 `invalid_request` / `out_of_scope` / `state_conflict` / `unavailable`）、`unavailable`（帧
  不合格、客户端不受信、工作区不匹配或读取抛错）。不回传路径、异常原文或失败分类。
- 只读接线不改变领域事实的所有者：待办仍只经 `TodoRepo` / `ITodoService`，自动化仍只经
  `AutomationRepo` / `AutomationService`；没有第二份缓存或影子状态。
- 待办适配器在领域服务实例上调用 `list`，保留方法接收者和已装配的仓库。
- 上限与枚举在 `@picode/shared` 有且只有一份帧边界镜像（`NATIVE_PLUGIN_TASK_SERVICE_LIMITS`、
  `PLUGIN_AUTOMATION_*` 状态集），与投影常量的等价性由
  `packages/services/src/picode-agent/nativePluginWorkspaceTodos.test.ts` /
  `nativePluginWorkspaceAutomations.test.ts` 守住；投影的枚举集合反过来从这份镜像派生，避免两套
  「认识的值」。

## Host 完成接线（私有 stdio 写帧）

完成动作由另一条私有 stdio 帧交付，只有已连接工作区的窗口 Host 能回答：

```text
CLI（Agent 进程）→ Host（窗口服务集合）
  nativePlugin/completeWorkspaceTodo  { workspace, todoId }

Host 复核（顺序固定）
  → 帧形状严格（zcodeNativePluginWorkspaceTodoCompleteParamsSchema，多写字段整帧拒绝）
  → 客户端是本窗口托管的主 stdio 客户端、非远端工作区
  → 帧里的 identity/path 与 Host 已连接工作区完全一致（键口径 workspaceIdentity?.trim() || workspacePath）
  → 完成端口存在（服务集合里同一个 ITodoService，经包装绑定 list 与 complete）
  → 投影内执行一次作用域复核与两次 authorize；提交前的第二次失败则不写
→ 只回一帧：completed（完成后的 done 行）/ failed（投影稳定码）/ unavailable
```

- 写帧与读取帧分离：`nativePlugin/readWorkspaceTodos` 仍**只放行** `view: "list"`，`view:
"complete"` 按 `invalid_request` 拒绝且不调用端口；本切面不提供任何 `hostRead` 写入入口。
- 帧只带两件事：CLI 已校验过的 `workspace`（只用于与 Host 托管工作区比对）和唯一的 `todoId`。
  没有 `input`、`view`、能力、插件、会话或多条 id；多余字段、缺失字段、额外工作区字段一律整帧
  拒绝。`todoId` 的完整形态仍由投影的 `parsePluginTaskId` 裁决，帧不复制第二套正则。
- 目标工作区只取 Host 侧托管入口；帧里的路径不参与寻址。入口复核失败、无写端口、远端工作区或
  identity/path 不一致时回答 `unavailable`，且不调用任何领域方法。
- 写路径复用现有投影的 `view: "complete"` 分支和 `TodoService.complete` 的领域前置条件：
  `needs_review`、已有分支与基线、相对基线无提交、worktree 无未提交改动；投影只把
  `TodoStateError` 折成 `state_conflict`，不新增也不放宽领域规则。
- 一次请求只调用一次 `complete`。领域拒绝、作用域不匹配或存储不可用都只回一个终态；不重试、不
  补发第二帧、不把异常原文、路径、id 或校验细节交给插件。回执发送失败只记诊断原因。
- 写帧的成功只代表领域服务确认了这一行；事件经 CLI 接线交付（见「事件与传输」），但目录仍标
  未支持，插件要立刻刷新仍需重读有界列表。

CLI 侧的直接写接线（已交付，`native-plugin-page-instances.ts` 的 `invokeSection`）：直接区块的用户
表单在 `invokeSection` 中先完成归属、`commandId` 去重与 `workspace.todos.complete` 授权复核，再用
本次附件/工作区绑定发一次 `nativePlugin/completeWorkspaceTodo`；`commandId` 已被 CLI 消费，不进入帧。

- 动作形状固定：`access: "write"`、`gesture: true`，`requires` 恰好是 `workspace.section.run` 与
  `workspace.todos.complete`。它不走 runner、也不走 `hostRead`：区块即使没有声明 runner，写动作也
  可被授权和执行。
- 载荷由视图的既有 schema 裁决：提交动作所在表单必须声明 `todoId` 字段，且 `input` 正好只有这一个
  非空字符串键。id 的完整形态仍由 Host 投影的 `parsePluginTaskId` 裁决，CLI 不复制第二套正则。
- 发帧前签发一次 `workspace.todos.complete` 绑定并复核；回执前再复核一次。写入期间撤权、附件
  detach、换代或关闭会立即取消在途帧（`AbortSignal`），并把这一次回执按 `rejected` 结算；端口即使
  无视取消信号，回执前的复核也会丢弃结果。不重试、不补发第二帧。
- 回执仍是区块的三态：`completed` → `ok`（插件重读有界列表刷新）、`failed` → `error`（不转发稳定码
  原文）、`unavailable` 或期间失效 → `rejected`（保留行，重新授权或重开）。
- 结算去重属于 CLI 的实例：每次真实提交在副作用之前消耗一次 `commandId`，同一实例里重复的
  `commandId` 拿到**那一次的终态**（同一个 outcome 与回执）而不再发帧。第 64 次结算携带
  `renewRequired`，实例停止接纳新命令并保留全部 64 条终态。重开实例才恢复额度。

## 会话行单会话写接线（私有 stdio 写帧 `nativePlugin/writeSessionMetadata`）

3.2 的单会话写（当前放行 `session.rename`、`session.unread`、`session.pin`、`session.archive` 与
`session.deleteArchived`）走同一条私有写帧，口径与上面的待办完成一致：一次动作一帧，不重试、不补发。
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

  | 状态       | 载荷                                                                   | 是否派发过领域 |
  | ---------- | ---------------------------------------------------------------------- | -------------- |
  | `deleted`  | `retryable: true` + `deletion { sessionId, outcome: "deleted" }`       | 是             |
  | `conflict` | `retryable: true` + `code: task-state-conflict` + `deletion.outcome: "conflict"` | 是  |
  | `failed`   | `retryable: true` + 稳定码 + `deletion.outcome: "failed"`             | 是             |
  | `rejected` / `unknown` / `unavailable` | 与元数据写同义                                | 否／已派发不明 |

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

### 原生区块读取

- 待办面板使用 `workspace.todos.actions`，自动化面板使用 `workspace.automations.actions`。
  各自的用户触发动作声明 `workspace.section.run` 和本槽位的读取能力。CLI 为同一附件和工作区
  签发独立读取绑定，在私有 stdio 往返前后复核。Host 帧中的工作区来自已打开区块，输入只包含选择器。
- `workspace.todos.read` 和 `workspace.automations.read` 是独立的读取权限。区块挂载后的
  双端安装、授权和撤权验收决定发布可用性。
- 完成动作的写帧与 CLI 直接写接线见「Host 完成接线」；`workspace.todos.complete` 已在公开目录
  登记并置为 `supported: true`（随该写帧装配）。待办页与插件的完成结果归同一 `ITodoService`。
  变化订阅的接线见下节；目录仍等双端实机验收。

## 事件与传输（CLI 接线已交付）

链路已按三段接好，每段各自有切面文档：

```text
TodoRepo / AutomationRepo 提交 → 领域 hub（只有 revision）
  → 跨进程桥（desktop-local Host ↔ main ↔ scheduler，只有 domain + workspaceKey）
  → packages/services 观察到按事件键的源（todos 一个、automations 一个）
  → 私有帧 nativePlugin/workspaceChanges（subscribe/next/release 各自的 event 选择器）
  → CLI 的事件键订阅（一个事件 × 一个身份键一份）
  → 区块 runner 租约（事件 + 读取授权精确配对）→ hostWorkspaceChangesEvent { revision }
```

- 源与桥：[工作区任务失效的跨进程桥](picode-workspace-task-change-bridge.md)；帧与停等接收：
  [原生插件有界工作区变更监听](picode-native-plugin-workspace-changes.md)；runner 租约：
  [原生 runner 工作区变更通知帧](picode-native-plugin-runner-workspace-changes-events.md)。
- 帧里的 `event` 缺省仍是 `workspace.changed`（4.3 帧逐字不变），可选值为闭合枚举
  `workspace.changed` / `workspace.todos.changed` / `workspace.automations.changed` / `projects.changed`。
  没有提交源的事件 Host 一律回答 `unavailable`，CLI 也不退化成轮询领域表。

### CLI runner 接线

| 区块槽位                        | 可声明的事件 → 读取授权                                        |
| ------------------------------- | -------------------------------------------------------------- |
| `workspace.files.actions`       | `workspace.changed` → `workspace.files.read`                   |
| `workspace.git.actions`         | `workspace.changed` → `workspace.git.read`                     |
| `workspace.todos.actions`       | `workspace.todos.changed` → `workspace.todos.read`             |
| `workspace.automations.actions` | `workspace.automations.changed` → `workspace.automations.read` |
| `project.row`                   | `projects.changed` → `projects.read`                           |

- **只接正确的槽位**：事件由槽位决定，不取声明里的其它事件。Git／文件槽位声明
  `workspace.todos.changed` 不会得到任务事件，反之亦然；槽位与自己事件不匹配的声明不建立订阅。
- **声明 + 授权，两条都要**：贡献必须在同一装配代次的 `subscriptions` 里声明该事件，且该读取能力
  在本次附件/工作区/安装代次里签发给这个 runner（进入 `grantedCapabilities`）。只有展示授权、只有
  声明、或只有 `workspace.section.run` 都不建立租约与监听。
- **事件键隔离**：同一工作区的四个事件是彼此独立的订阅与租约，各自一条在途 `next`、各自的序号；
  一个事件的失效不会交付给另一个事件的接收端，释放一份不影响另一份。
- **前后各复核一次**：签发读取绑定后、`subscribe` 前复核一次；每次 `idle`/`changed` 后按附件、区块
  实例、绑定与子租约复核（失效即摘掉接收端并 `onClosed`）；runner 的 `offer` 与写帧前再复核同一条
  读取绑定。
- **撤权/关闭/断开都停**：`grantsRevoked`、实例关闭与 `close`、附件 detach、Host 释放都关闭区块
  runner 并释放观察（本地接收端与 Host 订阅两侧一起结束），不重建、不补发。
- **不回放**：观察只在有停等回执时交付最新一格；新接收端从下一代 revision 开始，不得重放历史，
  也不得拿旧租约接新序号；序号回退或 Host 结束订阅即整份结束并要求显式重开。
- **仍待交付**：手机 `web-remote-replayable` 的快照 + 缺口修复语义，以及待办完成动作在插件视图与
  待办页的跨端收敛。两者验收前**不把** `workspace.todos.changed` / `workspace.automations.changed`
  写入目录的已支持集合。

### 激活方式（验收口径）

1. 插件清单在对应槽位的贡献里声明 runner、正确的事件 ID 与本槽位读取能力（例：待办区块声明
   `workspace.todos.changed` + `workspace.todos.read`）。
2. 用户在安装审查里批准区块展示、区块执行与本槽位读取授权；三条缺一不可。
3. 用户在该区块触发一次已授权动作后才启动 runner 与监听；只打开区块、只有展示授权都不会启动。
4. Host 侧需有提交源：窗口 Host 装配必须注入领域 hub（`subscribePluginWorkspaceChanges` 的
   `feeds`）；未注入的装配保持 fail-closed（`unavailable`），不建空订阅。
5. 目录公开这两个事件。可用范围是已接入提交源的窗口 Host，经桌面与配对 Web 交付对应领域的修订通知。

## 变更来源调查与窄提交信号（本条切面新增）

上节结论保持不变：**没有**可复用的跨实例订阅源，本条切面仍不发布插件可见事件、不做 Host 订阅帧。
本节记录真实写入方的调查结果，并交付领域所有者内的窄提交信号与可注入的提交总线（hub）
（`packages/services/src/workspaceTaskChange.ts`），作为后续接线的事实基础；跨进程/跨窗口的可靠
来源仍留给接线切面。

### 为什么不能直接订阅

- `todos`：每个窗口 Host 在 `createLocalServices` 里各建一份 `TodoRepo`，写同一个
  `tasks-index.sqlite`；多窗口与独立 server 可同时打开同一库（WAL、多进程），进程内写入看不到别的实例。
- `automations` / `automation_runs`：窗口 Host 的 `cronAutomationRepo`、scheduler utility process 的
  `AutomationRepo`、agent service 内的 `AutomationService` 都会写；至少三个写入方跨进程/跨实例，
  scheduler 不经过 Host，也没有统一广播。

- 读取帧是请求-应答，不是订阅。`nativePlugin/workspaceChanges` 的 watcher 只监听工作区文件，不能用
  来监听 app data 下的 `tasks-index.sqlite`；数据库路径也不应变成插件可寻址字段。
- 轮询 sqlite 或轮询各实例内存状态会引入第二份「最新状态」，与「待办页、插件和手机看到同一份领域
  结果」冲突；本条切面不采用轮询。
- 因此本切面**不交付** `nativePlugin/subscribeWorkspaceTaskChanges` 一类 Host 私有观察或帧，也不把
  `workspace.todos.changed` / `workspace.automations.changed` 登记为可用。事件 ID、租约与两种传输
  语义仍留给接线切面。

### 信号契约（所有者实例内）

```ts
interface WorkspaceTaskChange {
  revision: number; // 所有者实例内单调；同一工作区可跳号
}

interface WorkspaceTaskChangeSource {
  onDidChange(workspaceKey: string, listener: (change: WorkspaceTaskChange) => void): () => void;
  emit(workspaceKey: string): void;
}
```

- **只有 revision**。事件载荷没有行 id、状态、标题、cron、路径、worktree、会话、提示词、错误、计数、
  工作区 key 或其他行内容；订阅方只能据此重读既有的有界投影。
- **按工作区键分发**。键口径仍是 `workspaceIdentity?.trim() || workspacePath`；监听器只收到自己订阅
  的那个键，别的键的提交不会投递，空白键不发布。跨工作区泄漏在信号源头就被挡住，而不是靠订阅方过滤。
- **提交后触发**。事务写只在 `COMMIT` 成功后发布，单条写只在 `changes === 1` 时发布；回滚、领域拒绝、
  未知 id、状态不匹配的 no-op 都不发布。监听器异常被隔离，不能让已经提交的写入失败。
- **边沿触发，不保存状态**。没有闩锁、队列、历史、重放或定时器；不读写领域表，不建立第二份缓存。
  合并与去重由订阅方按 revision 自行处理，迟到的重读结果仍以领域服务为准。
- **实例内范围**。信号只覆盖该所有者实例自己提交的写入；别的窗口 Host、独立 server 或 scheduler 进程
  的提交不会被这个实例看到。它是后续可靠来源的基础，不是完整订阅源。

### 提交总线（Hub）

`createWorkspaceTaskChangeHub()` 是给后续接线切面注入的共享提交总线；`createWorkspaceTaskChangeSource()`
仍是所有者实例内的信号源。两者投递形状相同，hub 结构上兼容 `WorkspaceChangeFeed`
（`fileWatcher/workspaceChangeObservation.ts`）。

```ts
interface WorkspaceTaskChangeHub extends WorkspaceTaskChangeSource {
  onDidCommit(workspaceKey: string, listener: (change: WorkspaceTaskChange) => void): () => void;
  onDidChange(workspaceKey: string, listener: (change: WorkspaceTaskChange) => void): () => void;
  receive(workspaceKey: string, holdMs?: number): Promise<WorkspaceTaskChangeReceive>;
  dispose(): void;
}

type WorkspaceTaskChangeReceive =
  | { kind: "changed"; revision: number }
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "released" };
```

- **`emit` 只报告提交**。与 source 的 `emit` 同义：空白键不发布，一次 `emit` 让 hub 的 revision 前进一格；
  hub 不写领域表、不产生第二份快照。
- **`onDidCommit` 与 `onDidChange` 是同一条投递**。两个名字都存在，是为了让所有者侧（`onDidChange`）与
  观察侧（`onDidCommit`）用同一份契约；都**不回放历史**（订阅前的提交不补发），返回幂等取消函数。
- **`receive` 是停等接收，且无回声**。一次提交只被消费一次：`receive` 返回 `changed` 后，同一次提交
  不会让下一次 `receive` 立刻再次返回 `changed`（不回放已消费的 revision）。同一工作区同时只允许一次
  在途接收，第二次立即返回 `busy`；窗口内没有提交返回 `idle`；`dispose` 或空白键返回 `released`。
  没有队列、没有定时重试，闩锁只保留「还欠一次 `changed`」的最新一格。
- **无回声的另一面：hub 不向所有者回灌**。`emit` 只做投递，不会回调写回任何所有者；所有者的
  `onDidChange` 仍绑自己的实例内信号源，因此共享同一个 hub 的领域之间不会互相收到对方的提交。
  hub 也**不携带领域标签**：接线方按事件各建一个 hub（待办一个、自动化一个），不要把两个领域混在
  同一条源上。
- **`dispose`**。结束全部在途接收（各自得到 `released`）、停止投递、清空闩锁；之后的 `emit`/
  `receive` 不再产生新提交。幂等。
- **实例内范围不变**。hub 只转发接到它的所有者实例的提交；跨进程/跨窗口的提交仍需要后续可靠来源。

### 注入方式

| 所有者              | 构造参数（末位可选）                                       | 每次提交                                                     |
| ------------------- | ---------------------------------------------------------- | ------------------------------------------------------------ |
| `TodoRepo`          | `new TodoRepo(databasePath?, hub?)`                        | 先发实例内信号源，再转发到注入的 hub                         |
| `AutomationRepo`    | `new AutomationRepo(dbPath?, startupBusyTimeoutMs?, hub?)` | 同上                                                         |
| `AutomationService` | 不自带信号源                                               | `onDidChange` 委托 `repo.onDidChange`；管理写不再自己 `emit` |

- 注入参数的类型是 `WorkspaceTaskChangeSource`（`emit` + `onDidChange`），`WorkspaceTaskChangeHub`
  结构兼容；不传时行为与只有实例内信号时一致。
- 同一提交同时进入实例内源与注入的 hub，两边 `revision` 各自单调；跨实例比较 revision 不自洽，
  订阅方只能判断「变过」，不能把 revision 当版本号或水位来跨源比较。
- `AutomationService` 不再维护自己的计数：管理写只经 `AutomationRepo` 提交一次，同一次写不再发布
  两条信号（重复 emit 是 bug，不是更可靠的广播）。因此 `AutomationService.onDidChange` 观察到的是
  该仓库实例的全部提交，包含 scheduler / Host 直写的运行台账。

### 覆盖范围

- **待办**：`TodoRepo` 的全部写路径都在提交后发布——`create`、`update`、`setTags`、`claim`、
  `attachRun`、`markFailed`、`noteSessionActivity`（`settle` 经它）、`noteSessionRemoved`、`markDone`、
  `setError`、`abandon`、`restore`、`delete`。`TodoService` 与任务同步器都经同一实例，因此本 Host 内
  的 UI、插件完成动作和会话对齐看到的是同一条提交信号。
- **自动化定义（管理写）**：`AutomationRepo.create`、`update`、`delete`、`setEnabled`、`restart`、
  `runNow`。`AutomationService` 的 `create`、`update`、`delete`、`setEnabled`、`restart`、`runNow`、
  `deleteRun` 经同一仓库提交，不再各自发布（一次管理写只前进一格 revision）。
- **自动化运行台账（scheduler / Host 直接写 `AutomationRepo`）**：`claimDue`（认领到的每个自动化一次，
  以及顺带把到期任务转 `completed` 的每个工作区一次）、`claimManualRuns`、`markDispatched`、
  `markDispatchFailed`、`markRunDispatch`、`markManualRunDispatched`、`markRunOutcome`、
  `recordSkippedRun`、`skipAndReschedule`、`ensureRunClaimed`、`upsertRunClaimed`、`fixRunModelSelection`、
  `releaseClaim`、`releaseManualClaim`、`deleteRun`、`pruneRuns`（按受影响的每个工作区一次）——都在
  实际提交后按该行的 `workspace_key` 发布。`AutomationService` 与 scheduler 共用同一个仓库实例时，
  这条信号同时覆盖管理写与运行台账；不共用实例时仍各自只看到自己的提交。
- **不发布（租约与 no-op）**：`touchManualClaim`（manual run 续租心跳）、`claimDue` /
  `claimManualRuns` / `runNow` 顺带的僵尸认领回收（只改 `running` / `claimed_at`），以及所有
  `changes === 0`、未知 id、跨工作区作用域 no-op、回滚与领域拒绝。心跳不是领域事实变化，发信号只会
  让订阅方空转。
- **完成动作的本地收敛**：`workspace.todos.complete` 成功后，同一 Host 的 `TodoRepo` 发布信号，本地
  订阅者重读 `workspace.todos.read` 会拿到同一个 `done` 行。跨窗口/手机的收敛仍依赖后续可靠来源。

### 观察层接线（已交付）

观察层按事件键接领域 hub，不新增领域状态（`packages/services/src/fileWatcher/workspaceChangeObservation.ts`）：

- 每个授权实例、每个事件一份观察，单槽闩锁只保留「变过」；`receive(holdMs)` 返回
  `changed`（只带该订阅的 revision）/ `idle` / `released` / `busy`，释放、撤权、换工作区或宿主退出
  结束在途接收；没有队列、历史、轮询或第二份快照。
- `feeds()` 只在对应 hub 存在时返回该事件（待办一个 hub、自动化一个 hub，不共享实例）；缺少自动化
  hub 时 `workspace.automations.changed` 仍回答 `unavailable`，不退化去轮询 `automations` 表。
- 帧形状已落在 `packages/shared/src/plugin-workspace-changes.ts`：三个 step 各自带可选 `event`，其余
  字段仍是严格白名单；事件里没有工作区键、路径、id、状态或行内容。
- 两种传输语义分开验收：桌面 `desktop-continuous` 走连续失效，手机 `web-remote-replayable` 走水位/
  缺口修复；两种语义都验证前不把事件 ID 置为 `supported`、不写安装预览与详情文案；CLI 侧接线已交付
  （见「事件与传输」）。

### 验收（窄提交信号）

```bash
node_modules/.bin/vitest run packages/services/src/workspaceTaskChange.test.ts \
  packages/services/src/todos/todoRepoChangeSignal.test.ts \
  packages/services/src/session/automationServiceChangeSignal.test.ts
```

- 信号形状：载荷只有 `revision` 键；订阅 A 只收到 A 的提交，B 的提交不投递；身份键按 trim 归一化。
- 提交时机：创建、更新、改标签、认领、绑定会话、失败、结算、删除会话、完成、写错误、放弃、恢复、
  删除各发布一次；领域拒绝、未知 id、状态 no-op 不发布（对 revision 序列断言）。
- 订阅生命周期：取消后不再投递（包括同一次派发中取消），重复取消幂等；监听器抛错不影响写入与
  其他监听器。
- 自动化管理：创建、更新、启停、重跑、立即运行、删除 run、删除定义各发布一次；未知 id、跨工作区
  作用域 no-op 不发布。
- 自动化运行台账：`claimDue` / `claimManualRuns` / `markDispatched` / `markDispatchFailed` /
  `markRunDispatch` / `markManualRunDispatched` / `markRunOutcome` / `recordSkippedRun` /
  `skipAndReschedule` / `ensureRunClaimed` / `upsertRunClaimed` / `fixRunModelSelection` /
  `releaseClaim` / `releaseManualClaim` / `deleteRun` / `pruneRuns` 各发布一次；`touchManualClaim`
  心跳与 no-op 不发布。
- 注入与去重：注入 hub 后同一提交在实例内源与 hub 各前进一格；一次管理写在 hub 上只前进一格
  （`AutomationService` 不再自己 emit）；`AutomationRepo.onDidChange` 不因共享 hub 收到 `TodoRepo`
  的提交。
- Hub：`onDidCommit` / `onDidChange` 都只投递订阅后的提交（不回放）；`receive` 一次提交只消费一次
  （无回声），第二个在途接收返回 `busy`，窗口内无提交返回 `idle`，`dispose` 与空白键返回 `released`；
  `dispose` 后 `emit` 与投递都停止。

## 不属于这条切面

- **不接** CLI 侧 `hostRead` 处理器、不登记 catalog、不改 `native-ui/catalog.ts`、不改 `host-api` 规格；
  Host 侧只读应答由「Host 只读接线」一节交付，完成写帧由「Host 完成接线」一节交付，CLI 与目录
  两层分开验收。
- **不发布**插件可见事件、不做 Host 订阅帧、不实现两种传输语义；领域内的窄提交信号与 hub
  （见上节）只作为事实基础，不代替那些接线。后续切面已接上观察层、跨进程桥与 CLI 事件键订阅
  （见「事件与传输」与「观察层接线」），但仍不改目录的 `supported`。
- **不做**待办创建/编辑/改标签/开始/合并/放弃/删除/开始会话，也不做自动化定义写入、启停、立即
  运行、重跑、删除与运行记录删除。
- **不读**会话内容、提示词、模型列表与凭据：模型公开信息由模型目录切面负责。
- **不改** `packages/services/src/index.ts` 的公开出口与设置类文件，也不动本任务之外的本地改动；
  Host 侧读写接线只在既有装配点注入端口，不新建第二份状态。

## 验收

```bash
node_modules/.bin/vitest run packages/services/src/todos/nativePluginTodoProjection.test.ts \
  packages/services/src/session/nativePluginAutomationProjection.test.ts \
  packages/shared/src/plugin-task-services.test.ts \
  packages/services/src/picode-agent/nativePluginWorkspaceTodos.test.ts \
  packages/services/src/picode-agent/nativePluginWorkspaceTodoComplete.test.ts \
  packages/services/src/picode-agent/nativePluginWorkspaceAutomations.test.ts
node_modules/.bin/oxlint packages/services/src/todos packages/services/src/session \
  packages/services/src/picode-agent
pnpm typecheck
```

覆盖项：

- 三条能力 ID、契约版本与作用域由常量给出；完成动作是独立 write 能力，自动化只有 read。
- 请求白名单：`list` / `complete` / `runs` 通过；未知 `view`、非对象载荷、多余字段
  （`workspacePath`、`workspaceIdentity`、`prompt`、`title`、`status`＋`id` 混用、
  `cronExpr`、`enabled`、`runNow`、`sessionId`）被拒绝；`status` 非法值被拒绝。
- id 形态：绝对路径、盘符、反斜杠、`..`、空格、控制字符、超长、前导 `-` / `.` 全部拒绝；
  `todo-1` 与 uuid 通过。
- 待办列表：只含本工作区的行；超过 `maxItems` 截断且 `truncated` 为真、`total` 完整；超长标题与
  标签按上限截断；DTO 上没有任何排除字段（对投影对象做键集合断言与序列化断言）。
- 完成动作：作用域内 `needs_review` 行成功；`authorize()` 在读取前与提交前各调用一次，第二次抛错
  时不写；跨工作区或未知 id 按 `out_of_scope` 拒绝且不写；领域 `TodoStateError` 折成
  `state_conflict` 且不写；完成后返回的 DTO 与列表里的同一行一致。
- 自动化：列表只含本工作区；运行记录按 `automationId` 读取且只查该工作区；跨工作区 id 按
  `out_of_scope` 拒绝；超过 `maxRuns` 截断并标记；`prompt`、`targetTaskId`、`lastError`、
  `modelSelection`、`workspacePath`、run 的 `sessionId`/`error` 不在 DTO 上；`create` /
  `update` / `setEnabled` / `runNow` / `delete` / `deleteRun` 未被调用。

Host 只读接线的覆盖项：

- 帧契约：`workspace` 只接受 `workspacePath` / `workspaceIdentity`，多写 `workspaceKey`、
  `workspacePath` 为空、缺 `input`、多写顶层字段一律整帧拒绝；结果帧只接受三种终态，未知状态值、
  超过上限的 `items`、`truncated` 与 `total` 不自洽均不通过。
- 应答边界：受信主 stdio 客户端 + 工作区 identity/path 完全一致时才读取；websocket、无托管入口、
  远端工作区、路径或身份不一致一律 `unavailable`，且一次请求只回一帧。
- 读取目标：始终取 Host 侧托管工作区，帧里的路径只用于比对；读取前后各复核一次，读取期间换代时
  这次结果不交付。
- 待办只读：`view: "complete"` 按 `invalid_request` 拒绝且不调用端口；投影不自洽（未知枚举、负
  计数）交付 `failed` + `unavailable`，不伪装成事实。
- 自动化只读：`list` / `runs` 两视图可用；跨工作区 id 按 `out_of_scope`；端口抛错交
  `failed` + `unavailable`；`Truncated` 与 `total` 与领域行一致。
- 上限与枚举镜像：`NATIVE_PLUGIN_TASK_SERVICE_LIMITS` 与两个投影的上限常量逐字段相等；共享状态集
  与投影接受的值一致（投影从镜像派生）。

Host 完成写帧的覆盖项：

- 帧契约：`workspace` 只接受 `workspacePath` / `workspaceIdentity`，多写 `workspaceKey`、缺
  `todoId`、多写顶层字段一律整帧拒绝；结果帧只接受 `completed` / `failed` / `unavailable`，
  `completed` 只接受 `kind: "complete"` 的 `done` 有界行。
- 应答边界：受信主 stdio 客户端 + 工作区 identity/path 完全一致且写端口存在时才提交；websocket、
  无托管入口、远端工作区、路径或身份不一致一律 `unavailable`，且不调用领域方法、一次请求只回一帧。
- 写路径：只调用一次 `list` 和一次 `complete`（成功时）；作用域外 id 按 `out_of_scope` 拒绝且不写；
  `TodoStateError` 按 `state_conflict` 折叠；投影的第一次与第二次 `authorize()` 都在，第二次抛错时
  不写；公共 `TodoService` 的 `this` 接收者与领域前置条件保持。
- 只读隔离：`readWorkspaceTodos` 仍拒绝 `view: "complete"` 且不调用写端口；完成写帧不接受
  `input`、`view`、`commandId` 或额外 id。

CLI 直接写接线的覆盖项（`apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-settings.test.ts`）：

- 授权分离：只授 `workspace.todos.read` 时完成动作不进 `allowedActions`，也不发帧；改为授
  `workspace.todos.complete` 后才可用，且贡献不声明 runner 也能执行。
- 归属与载荷：别的连接/工作区的附件提交被拒；缺、多、类型不对的 `todoId` 均按 `rejected` 拒绝且
  不调用写端口、不消耗 `commandId`；合法提交只调用一次写端口，参数是本次附件的工作区与显式 id。
- 重放：同一实例里重复提交同一 `commandId` 拿到那一次的终态（不重新发帧、不消耗新额度），写端口
  只被调用一次。
- 作用域丢失：撤权后同一实例不再写；写入期间撤权或附件 detach 会取消在途帧（`AbortSignal` 已
  `aborted`）并把回执按 `rejected` 结算，端口无视取消信号也不会交付完成结果。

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

CLI 事件接线的覆盖项（真实帧 schema 的假端口 + 真实 runner 子进程）：

- 帧事件：待办区块只发 `workspace.todos.changed`、自动化区块只发 `workspace.automations.changed`；
  帧同时带精确的 `workspace` 与 `subscriptionId`，三个 step 的事件与调用方保留的事件相同。
- 槽位与授权：待办/自动化事件只在各自槽位接线；Git／文件槽位声明的任务事件不会订阅；未授予本
  槽位读取授权、或未声明事件时一个帧也不发。
- 事件键隔离：同一工作区的两个任务事件各自 `subscribe`/`next`/`release`，一个事件的交付与释放
  不影响另一个，序号不串。
- 复核与收尾：每次 `idle`/`changed` 后按附件、实例与绑定复核；撤权、实例关闭、附件 detach 与
  `dispose` 都会发出 `release` 并停止交付。
- 不回放：重开新接收端不会重放历史 revision，也不会拿旧租约接新序号。

```bash
pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-workspace-changes.test.ts \
  apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-settings.test.ts
(cd apps/picode-cli/packages/pi-host && ../../../../node_modules/.bin/tsx --test src/native-plugin-ui-runner.test.ts)
```
