# 选中会话元数据写入切片（3.2 中间状态）

会话列表读取已接私有 stdio 帧（见 [会话列表验收](session-list-acceptance.md)）。本文件记录同一 task 3.2 里
**单会话写**这一段的范围、语义与剩余接线。`session.rename`、`session.unread`、`session.pin` 和 `session.archive` 已通过双端 ZIP 验收并发布。

## 已落地

| 位置                                                                                         | 内容                                                                                           |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `packages/services/src/picode-agent/nativePluginSessionMetadataWrite.ts`                     | Host 侧私有写帧应答：托管复核、CLI 冻结目标、动作→能力派生、一次性手势闩、有界回执与 `unknown` 终态 |
| `packages/services/src/picode-agent/nativePluginSessionMetadataWrite.test.ts`                | 回归：目标不可被载荷改写、能力/动作白名单、手势、CAS（`cleared`）、写后失效与换代           |
| `packages/services/src/picode-agent/nativePluginSessionMetadataWriteRequest.test.ts`         | 应答边界回归：托管复核、CLI 冻结目标、单次派发、CAS、撤权后交付有界 `unknown`               |
| `packages/services/src/plugin-session-metadata/contract.ts`                                  | 窄端口新增 `clearTaskUnreadIfMatches`：已读 CAS 的 `cleared` 是唯一裁决                   |
| `packages/shared/src/plugin-session-metadata-write.ts`                                       | 私有写帧 `nativePlugin/writeSessionMetadata` 的参数/结果契约，动作、上限与错误码镜像           |
| `packages/shared/src/plugin-session-metadata-write.test.ts`                                  | wire 契约回归：目标只由 CLI 冻结字段承载、无能力/附件字段、有界回执、稳定码与动作白名单        |
| `packages/shared/src/picode-protocol/native-plugin-page.ts`                                  | 区块动作回执的有界 `receipt`（`ok`/`stale`/`unknown`，不含重放位）                            |
| `apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-settings-actions.ts`   | 会话行写动作的声明口径与载荷白名单（`access: "write"` + `gesture: true`，`requires` 恰好一项） |
| `apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-instances.ts`     | `invokeSection` 的会话行直接写：实例冻结目标、活动租约、当前装配复核、按 `commandId` 的有界终态去重 |
| `apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-runtime-authority.ts`  | 写绑定挂到声明这条动作的 `session.row` 贡献上（显式窄作用域规则）                           |
| `apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-settings.test.ts` | CLI 侧回归：目标、租约轮换、重复 `commandId` 拿到原终态、已知 CAS、撤权与换代            |
| `apps/picode-cli/packages/bootstrap/src/picode-protocol/server.ts`                           | `writeSessionMetadata` 端口：一次动作只发一帧，未发出报 `unavailable`、发出后失败报 `unknown` |
| `packages/services/src/node.ts`                                                              | 仅 `desktop-local` 注入领域单写派发（同一个 `IZCodeTaskService`）                              |
| `packages/ui/src/native-plugin-sections/receipt.ts`                                          | 有界回执 → 渲染器反馈：`ok` 不提示，`stale`/`unknown` 各一条固定文案并要求重读一次         |
| `packages/ui/src/NativePluginSections.tsx`                                                   | 收下 `sectionAction.receipt`，按 `onRefresh` 回调请列表所有者重读；不重试、不轮询         |
| `packages/ui/src/native-plugin-sections/SessionRowNativePluginSections.tsx`                  | 会话行挂载点把刷新接到既有任务查询缓存所有者（`markTaskQueryCacheScopesStale`）             |
| `packages/shared/src/plugin-session-metadata-write.ts`                                       | 删除已归档的**独立严格删除结果**：`deleted`/`conflict`/`failed` + `deletion` 投影，帧结果扩成两支的并集 |
| `packages/services/src/plugin-session-metadata/app/sessionMetadataWrites.ts`                 | 删除只走批量 `deleteArchivedTasks`（归档 guard + tombstone），单条 `deleteArchivedTask` 不在路径上 |
| `openspec/changes/add-native-plugin-platform/fixtures/native-session-metadata/`               | 无 MCP、无 runner 的会话行写夹具：四个直接写动作与四个表单，附验收口径                    |
| `packages/services/src/session/taskIndexRepo.ts`                                             | `moveTaskToWorkspacePrivateGroup`：工作区私有分组的唯一领域写入口（单事务核对 + 只写本工作区成员关系） |
| `packages/services/src/picode-agent/picodeTaskServiceAdapter.ts`                              | `ZCodeWorkspacePrivateGroupPort`：把私有组写挂到本地窄端口（不进 `IZCodeTaskService` RPC 面），成功后按 grouped 结构变更口径广播 `task_meta_changed` |

在既有会话行写入之外，私有帧也承载工作区级 `session.create`。入口是 `workspace.automations.actions` 的原生区块动作，展示沿用 `workspace.section.view`，动作使用 `workspace.section.run` 和 `session.create` 两项授权。创建不读取自动化数据，也不启动 runner。帧按 `action` 区分，创建不带 `sessionId`，载荷只接受空对象或一个有效的 `mode`。Task/Session 仍经同一桥的 workspace owner commit 调用 `createTask`，私有回执带领域确认的新会话元数据，区块结算沿用状态回执。`session.group` 仍不可用，私有帧不接收该动作。

`deleteArchived` 的交付口径：适配器本来就只走批量归档删除（逐项同事务归档 guard + tombstone），目标在
提交前退出归档时记进 `skippedTaskIds` 并回 `conflict`，会话与历史都保留，也是唯一 `retryable: true`
的写动作。帧契约因此把它单独拆成一支结果：`deleted`（带 `deletion.outcome: "deleted"`，**不带**会话
元数据）/`conflict`（`task-state-conflict` + `deletion.outcome: "conflict"`）/`failed`
（`deletion.outcome: "failed"`），三者的 `retryable` 都是 `true`；`rejected`/`unknown`/`unavailable`
与其它单会话写同义且不可重试。`conflict` 是一次受 guard 保护的空操作，CLI 按 `error` +
`receipt: { status: "stale" }` 结算（提示 + 重读列表），不重发帧；`unknown` 不自动重试。

```text
CLI 区块实例（session.row 冻结目标 + 活动租约 + 一次性 commandId）
  → 声明复核：access: "write" + gesture: true，requires 恰好是这一项能力
  → 载荷白名单（没有会话/工作区目标字段）→ commandId 消费
  → 会话作用域写绑定（同附件/安装代次，作用域 { session, sessionId, workspaceKey }）
  → 私有 stdio 帧 nativePlugin/writeSessionMetadata（一次，不重试）
  → Host：托管复核 + 动作→能力派生 + 一次性手势闩 + 领域单写（renameTask / setTaskUnread /
    setTaskPinned / archiveTask / unarchiveTask）
  → 有界回执（ok / stale / rejected / failed / unknown / unavailable）
  → CLI 结算：ok(+receipt) / rejected（未进入领域）/ error（领域失败）/ error+receipt:unknown（已派发未确认）
```

## 帧与端口

```text
CLI（实例冻结的会话目标 + 写绑定身份 + 一次性 commandId）
  → { workspace, action, sessionId, binding, commandId, input }   私有 stdio 帧，不注册为 RPC
  → Host 托管复核（stdio 主客户端 + 本地工作区 + 帧内工作区等于托管工作区）
  → 授权只由 Host 派生：动作 → 授权 ID 的常量映射，一次请求只接纳一次手势
  → 派发端口（本切片只有这一个写方）→ 有界回执 → 交付前复核托管绑定
```

- 帧里没有能力集合、附件 ID 或插件自报的授权：`sessionId` 是 CLI 在打开实例时冻结的那一行，
  `binding`（`bindingId` + `generation`）是 CLI 侧写绑定的身份，只用作 Host 回执记忆的键，
  **不是授权**。授权来自 Host 侧的托管客户端复核、动作→能力映射与领域自身的会话归属校验。
- Host 不再按「当前选中行」解析目标（旧 `resolveGrant` 环境解析已删除）：渲染器与宿主的环境状态都
  不是授权来源，目标只能由 CLI 在实例上冻结后随帧给出。
- `commandId` 归 CLI：同一手势的重发沿用同一值，因此必须原样透传。Host 按「绑定身份 + 代次 +
  目标 + 动作 + commandId」记忆回执，重复的 `commandId` 不重写领域、原样返回那次回执（不再对外
  报重放位）；面向调用方的去重由 CLI 的实例终态表负责。
- 一次请求只派发一次，不重试、不补发第二帧：预复核 → 派发 → 交付前复核；任一复核失败、派发抛错、
  回执越界或发送失败都只结束这一次请求（`unavailable` / `unknown` / `invalid-view` / `respond-failed`），
  并把「未派发」与「已派发但无法确认」分开交付。

## 语义要点

- **实例冻结目标**：只有打开时按活动 owner 租约冻结了 `sessionId` 的 `session.row` 实例才能执行这四个动作；
  没有冻结目标的实例既不列出该动作，也不接受调用。动作时再核对同一作用域的租约仍在：
  租约轮换、会话结束或附件换代都会让实例失效（不重签、也不改指别的会话）。
- **声明例外**：`session.row` 区块本身是工作区作用域，但挂在一条具体会话上，因此 SDK 允许它声明会话作用域的
  能力（目前只有这四个写动作）；别的槽位仍按「声明作用域 = 贡献作用域」拒绝。
- **写绑定挂在声明的贡献上**：会话作用域写绑定签发时带 `contributionId`，运行时要求该贡献仍在当前装配代次、
  仍是 `session.row`、且自己声明了这条写动作（`access: "write"`、`gesture: true`、`requires` 恰好这一项能力）。
  贡献作用域是 `workspace`、绑定作用域是 `session`，两者的差异只由这条显式窄规则成立，
  不从附件或工作区租约「顺带」推导；授权的是 Host 侧的领域单写，不交给插件代码执行。
- **当前装配复核**：动作必须仍是当前装配代次里这条贡献的声明（`session.row`、`access: "write"`、
  `gesture: true`、`requires` 恰好一项）。打开时那份旧声明不能替它授权；重装、撤权或换代后不放宽。
- **载荷白名单**：`session.rename` 只接受表单声明的 `title`；`session.unread` 只接受表单声明的
  `unread` 与（标已读时的）`expectedUnreadAt`；`session.pin`/`session.archive` 只接受表单声明的
  `pinned`/`archived` 布尔。载荷里的 `sessionId`/`workspacePath` 等字段既不参与寻址，也会让本次调用
  在发帧前被拒绝——插件载荷改不了目标，也扩不了作用域。
- **手势与消费**：真实点击的证明在渲染器，不在帧里。宿主用声明树渲染原生区块，插件代码（沙箱页/runner）
  不在渲染进程执行，`NativePluginUiButton`/`NativePluginUiForm` 只把 `event.nativeEvent.isTrusted`
  的点击/提交交给 `NativePluginUiView.invoke`（非受信事件直接丢弃，同时只放行一次在途动作）。控制帧
  由渲染器经本窗口认证附件发出，连接身份由 Host 从该附件组装，CLI 的 `readOwner` 再按工作区重算
  附件 id 并核对当前连接代次，插件页发不出这条目标；本切片**不**在帧上加可信位。CLI 侧因此只证明
  自己能证明的东西：声明精确 + 实例冻结目标 + 活动租约 + 写端口，
  `commandId` 只在副作用之前消费一次（同一实例重复调用拿到那一次的终态）并作为 Host 回执记忆键，
  **不**当成手势证明，也不据此放宽授权。Host 侧一次请求只接纳一次手势闩。
- **已读 CAS**：`expectedUnreadAt` 交给窄端口的 `clearTaskUnreadIfMatches`，裁决只看领域结果的 `cleared`：
  `cleared: false`（包括这一行已被别处清除）就是 `stale`，`true` 才是 `ok`。已清除是合法状态，回执的
  `unreadAt` 只在领域还留着未读时间时出现。
- **重放边界**：Host 回执记忆按「绑定身份 + 代次」分开保存；换代、重新签发的绑定、Host 重启或记忆淘汰后
  重新执行领域写。面向调用方的去重是 CLI 的实例级有界终态表（与额度同一上限），没有持久幂等表，
  `retryable` 对这四个动作保持 `false`。
- **预派发与未确认分开**：动作时绑定复核失败、实例失效、目标/载荷非法、Host 帧层不受信都**未派发**
  领域写，按 `rejected` 交付；写完之后才撤权/换代、回执越界、Host 派发后才失效或 CLI 侧超时/断开，
  都按 `receipt: { status: "unknown" }` 交付：既不当成功，也不谎称「没跑」。
- **回执投影**：只带 `sessionId`/`title`/`titleRevision`/`unreadAt`/`createdAt`/`updatedAt`，与列表帧的单条
  `zcodeNativePluginSessionSummarySchema` 同形，不含路径、身份键、正文或列表成员关系（置顶/归档的
  `ok` 只表示领域确认，成员变化由领域 `workspace_task_list_changed` 驱动重读）。
- 载荷/目标校验失败（`invalid-input`/`invalid-target`）按 `rejected` 交付：领域并未被调用，
  照抄 `failed` 会让调用方把它当领域失败重试。

## 回执字段

私有帧结果（与 `zcodeNativePluginSessionMetadataWriteResultSchema` 一致）：

| 字段                               | 语义                                                                    |
| ---------------------------------- | ----------------------------------------------------------------------- |
| `status`                           | `ok` / `stale` / `rejected` / `failed` / `unknown` / `unavailable`     |
| `retryable`                        | 这四个动作恒为 `false`：没有持久幂等表，重发不是安全的补偿            |
| `code`                             | 适配器稳定码（`rejected`/`failed`）；不回放领域文案                   |
| `session.sessionId`/`title`        | 领域确认后的值，不回显请求里的标题                                    |
| `session.titleRevision`/`unreadAt` | 有值才出现；`stale` 时带领域当前的 `unreadAt`（已清除就不带）         |
| `session.createdAt`/`updatedAt`    | 领域确认值                                                            |

区块动作结算（`zcodeNativePluginPageControlResultSchema` 的 `sectionAction`）只多一个**有界**回执：

| 字段             | 语义                                                                         |
| ---------------- | ---------------------------------------------------------------------------- |
| `outcome`        | `ok`（领域确认）/ `rejected`（未进入领域）/ `error`（领域失败或终态未确认） |
| `receipt.status` | `ok` / `stale`：领域确实写成功；`unknown`：已派发、终态不明                  |

回执只在领域确有过一次派发时出现：没有 `receipt` 而 `rejected` 就是「这一次没跑」；`error` 带
`receipt.status: "unknown"` 就是「跑了、但这一次拿不到终态」。不交付
`pinned`/`archived` 成员关系、`deletion`、`page`、工作区路径、身份键、`traceId` 与会话正文。

## 工作区创建双端验收场景

在桌面窗口和配对 Web 打开同一个本地工作区的自动化页。使用仅声明 `workspace.section.view`、`workspace.section.run` 和 `session.create` 的原生区块。先缺少任意一个动作授权，确认无法创建。授齐后分别用真实点击提交默认模式和 `plan` 模式，确认每次只新增一条会话，两端列表都收到领域变更。脚本点击、非法模式、重复提交同一个 `commandId` 或从另一工作区调用原实例均不能新增会话。

Windows Electron 与 390 × 844 的配对 Web 已安装 [工作区创建 ZIP 夹具](fixtures/native-session-metadata/build-create.py)，在同一个默认本地工作区授予三项能力。桌面真点击创建一条默认会话，脚本点击前后任务数量相同。配对 Web 提交 `plan` 后新增一条会话，桌面与配对 Web 的任务列表都增加两条。非法模式、重复命令、缺少单项授权和跨附件请求另有定向回归。

验收目录为 `D:/tmp/picode-native-acceptance/session-create/`，含两个客户端截图。ZIP SHA-256 为 `f2f60358381128690e1529a4ad4790c45f18be2e94179c1b281fd90d02c02182`，Agent 候选 SHA-256 为 `31148760d2c5fc252aebf0a4188a42c2c048d323248cbf677a6b06f9ce248c9f`。能力只在隔离候选里标为可用。

## 置顶、归档和恢复实机验收

Windows Electron 安装 [`native-session-metadata` v1.0.0 无 MCP ZIP](fixtures/native-session-metadata/README.md)，并通过同一窗口 Host 配对窄屏 Chrome。两端从选中会话行分别置顶和取消置顶，随后归档。会话从普通列表移到归档列表；打开归档视图，选中该行并用插件表单恢复后，归档行消失。使用只读领域索引与可见界面核对持久化和列表结果，不记录会话 ID 或内容。

## 归档删除实机验收

通过产品安装独立的 `native-archive-deletion-probe` v1.0.0 无 MCP ZIP。Windows Electron 和窄屏配对 Web 各使用一条新建的验收会话。两端均验证未归档时返回 `stale`、未勾选和脚本点击保留会话、归档后勾选并真实提交才删除目标；任务索引记录删除，归档行从页面消失。已经恢复的目标由领域 guard 测试覆盖。

## 分组领域切片

`session.group` 的领域侧只接到工作区私有分组（见 delta spec `Workspace-private session grouping`）：

- 唯一写入口是 `TaskIndexRepo.moveTaskToWorkspacePrivateGroup`（`packages/services/src/session/taskIndexRepo.ts`）。
  单条 `BEGIN IMMEDIATE` 事务里依次核对权威 task 行（本工作区、未删除、未归档、未置顶）、目标组 ID
  与已有成员归属，再写成员关系；**不**调用 `applyGroupedTaskViewOrder`。
- 私有组 ID 由工作区 key 派生（`workspace-private-group-<sha256(workspaceKey) 前 24 位>`），所以全局组、
  系统组、其它工作区的组都不可能成为目标，历史组也不会被首次插件写入迁移成私有组。
- 只写三件事：首次 `INSERT OR IGNORE` 私有组与其顶层顺序行（不改其它组 `sort_order`）、本工作区
  `(workspace_key, task_id)` 成员行（追加到组内末尾）、删除该 task 自己的顶层混排顺序行。
- 领域服务上的暴露是本地窄端口 `ZCodeWorkspacePrivateGroupPort`（`picodeTaskServiceAdapter.ts`），
  不进 `IZCodeTaskService` 的 RPC 服务面；成功后只发 scope 级 `workspace_task_list_changed`
  （`task_meta_changed`，不带 `taskId`/`taskMeta`），由两端自行重读 grouped 结构。
- 并发口径：同一 `(workspace, task)` 的写链串行（`enqueueWrite`），跨连接/跨进程由 `busy_timeout` 与
  `BEGIN IMMEDIATE` 串行化；并发分组只会建一个私有组，组内位置互不覆盖，列表读取看不到
  「成员行先于组行」的半状态。

证据（均为 Task/Session 领域测试，不涉及 ZIP 实测）：

```bash
pnpm exec tsx --test packages/services/test/taskIndexWorkspacePrivateGroup.test.ts \
  packages/services/test/picodeTaskServiceAdapterPrivateGroup.test.ts
```

`taskIndexWorkspacePrivateGroup.test.ts` 14 项：8 项隔离/拒绝/不重排/重放（既有）+ 6 项并发（同一 task 的
元数据写、置顶竞争、同工作区多会话、并发读取、两个 Repo 连接、跨进程）；
`picodeTaskServiceAdapterPrivateGroup.test.ts` 3 项：广播一次 `task_meta_changed`、领域拒绝不广播、重放仍广播。

## 待完成

1. **分组保持不可用**。已就绪的工作区私有分组领域入口保留，插件私有写帧和声明路由继续拒绝 `session.group`。
2. **未知回执提示的真机确认**：`receipt.status` 已由 `packages/ui/src/NativePluginSections.tsx` 收成一条
   固定文案并在 `stale`/`unknown` 时按既有列表所有者路径刷新（`markTaskQueryCacheScopesStale`）；
   仍待确认的是这两条文案在真实侧栏、置顶区与归档区的观感与刷新时机（置顶/归档的 `ok` 不提示，
   靠领域 `task_pinned`/`task_archived` 等事件驱动重读）。

## 验证

```bash
node_modules/.bin/vitest run packages/services/src/picode-agent/nativePluginSessionMetadataWrite.test.ts \
  packages/services/src/picode-agent/nativePluginSessionMetadataWriteRequest.test.ts \
  packages/shared/src/plugin-session-metadata-write.test.ts
pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-settings.test.ts
(cd packages/ui && ../../node_modules/.bin/vitest run src/native-plugin-sections/receipt.test.ts \
  src/NativePluginSections.test.tsx \
  src/native-plugin-sections/SessionRowNativePluginSections.test.tsx)
npx tsc -b packages/shared packages/services
(cd apps/picode-cli/packages/bootstrap && npx tsc --noEmit)
node scripts/architecture/architecture-check.mjs check --changed
python openspec/changes/add-native-plugin-platform/fixtures/native-session-metadata/build.py \
  D:/tmp/picode-native-acceptance/native-session-metadata-probe-1.0.0.zip
```

删除已归档这一段的实跑结果：私有关闭帧 43 项（派发 26 + 应答边界 17）、`packages/shared` wire 契约
6 项、CLI 区块接线 40 项（含删除已归档的确认勾选与冲突结算）、渲染器回执 20 项全绿；
`tsc -b packages/shared packages/services`、`bootstrap` 的 `tsc --noEmit` 与
`architecture-check --changed`（0 violations）通过。`pnpm lint` 的 3 条 `max-lines` error 是别的
未完成文件（`NativePluginSections.tsx`、`nativePluginFileReferences.ts`、
`plugin-platform-selection-handover.ts`）里原有的，本切片文件无新增告警。

### ZIP 构建

夹具只打包清单（无 MCP、无 runner）：

```bash
mkdir -p D:/tmp/picode-native-acceptance
python openspec/changes/add-native-plugin-platform/fixtures/native-session-metadata/build.py \
  D:/tmp/picode-native-acceptance/native-session-metadata-probe-1.0.0.zip
python -c "import zipfile;print(zipfile.ZipFile('D:/tmp/picode-native-acceptance/native-session-metadata-probe-1.0.0.zip').namelist())"
```

唯一包内条目必须是 `.picode-plugin/plugin.json`。删除已归档**不在夹具里**：本切片只在隔离测试里
验证删除，产品证据补齐前不改 `tasks.md`、不置 `supported: true`，也不在真实工作区执行删除。

结果：私有帧 4 项 wire 契约（含四个动作与删除已归档的帧层拒绝）、派发 22 项（含置顶/归档/恢复与
未授权能力）、应答边界 15 项（合计 41 项）与适配器 6 个文件（95 项合计）全部通过；区块接线 38 项（含
目标冻结、租约轮换、重复 `commandId`、已读 CAS、置顶/归档布尔写与撤权用例）通过；渲染器侧反馈
19 项（回执映射 4 项 + 区块展示 6 项 + 会话行挂载 9 项）本次未改动。夹具清单经
`validatePluginManifestContributions` 解析零 issue，ZIP 唯一条目为 `.picode-plugin/plugin.json`，
`openspec validate add-native-plugin-platform --strict` 通过。

门禁现状：`tsc -b packages/shared packages/services` 与 `apps/picode-cli/packages/bootstrap` 的
`tsc --noEmit` 通过；`pnpm lint` 91 条既有 warning、0 error（本切片文件无告警）；
`architecture-check --changed` 0 violations。

### 双端 ZIP 验收

通过 Windows Electron 插件商店安装 v1.0.0 无 MCP 夹具。桌面与配对 Web 使用同一窗口 Host。配对 Web 使用产品生成的 LAN 地址和窄屏视口。分别在两个客户端显式打开验收会话和侧栏。

| 操作 | Electron | 配对 Web |
| --- | --- | --- |
| 调用按钮的 `click()` 和表单的 `requestSubmit()` | 任务标题保持原值 | 任务标题保持原值 |
| 通过界面提交新标题 | 任务行更新 | 任务行更新 |
| 通过界面标为未读 | 领域记录显示未读 | 领域记录显示未读 |
| 用旧时间戳提交已读请求 | 保留未读并展示过期提示 | 保留未读并展示过期提示 |

写入期间撤权、换代和 `unknown` 回执由集成测试覆盖。
