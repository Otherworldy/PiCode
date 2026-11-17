# Goal 模式计划

## Context

用户要求会话内长期 Goal，与 Plan、UI 设计并列。当前实现已将 HostedSession 的 Goal 生命周期收敛到 Pi Host，并接入 Composer 首发附件/上下文、typed 队列、暂停/恢复、验证及显式退出。canonical objective 与首发完整输入分开保存，Pi JSONL 与既有 SQLite 输入账本按稳定身份对账。下方保留迁移与验收检查点；完整 Web/mobile 真实模型路径仍未完成。

## Approach

- 在现有 Composer 模式选择中新增 Goal，与 Plan、UI 设计互斥；首次提交的可见文本作为目标并启动。
- 首次提交复用现有预热会话或「创建空会话后发送 `sendGoalCommand`」路径；保持 commandId、queue item 与 pending replay 幂等身份，不增加第二种会话首发语义。
- 首发支持文件附件及 composer 页面/选区/代码评论等上下文。canonical objective 与首次用户输入上下文分别表示；附件/上下文随同一稳定 `sourceCommandId` 和对应 `queueItemId/sessionInputId` 落入 durable `session_input` 与首条 transcript input。首次 continuation 关联这条已提交输入，后续 continuation 复用正常会话历史，不新增第二条输入或再次附加首发附件。
- 沿用当前队列语义：队列投影本身不持久化，CLI 进程死亡后不自动恢复内存 queue；通过 `session_input` 账本与命令 ACK 对账，交由用户决定是否重发。不得因上下文扩展破坏该边界或生成第二个 commandId。
- 复用当前 Goal 状态投影、续跑、暂停/恢复能力；保留 `/goal` 兼容命令。运行中普通输入作为当前 Goal 引导，不替换目标。
- 未完成 Goal 时（除 `verified` 外的 Goal 状态）阻止 PiCode Composer 的 Plan/UI 切换及 `/plan`、Plannotator mode command 提交入口；UI design native command 与 Goal native command 在 Host 校验，Plannotator command 在 Host sendText admission / Composer dispatch 校验。验证完成后自动退出 Goal 模式。
- Stop/暂停保留可恢复目标；Goal 标记的关闭按钮及取消勾选是独立的显式退出操作。Host 清除目标与未执行的 typed Goal 输入后回到普通对话，保留普通消息、队列设置、历史和 Composer 草稿附件；只在收到成功 ACK 后清除原 scope 的局部 Goal 选择。
- Composer 选择是未提交的局部配置；Goal 开始后运行事实由 Host Goal snapshot 唯一拥有，UI 从 snapshot 派生活动模式。
- 将 Goal 从 Plan/UI 切入时，先通过现有路径关闭当前模式并等待 accepted，再提交/启用 Goal；Host Goal handler 对仍启用的 Plan/UI 状态 fail closed，避免异步切换竞态。`setUiDesignMode`、Goal handler 与 `sendText` admission 均校验 Goal/Plannotator 互斥。
- 先更新 V4 UI spec 和相关输入协议/运行时合同，再实现。

## Files to modify

- `packages/ui/src/v4/SPEC.md`
- `packages/ui/src/v4/composer/V4ComposerModeControls.tsx`
- `packages/ui/src/v4/composer/composerDraftStore.ts`、`packages/ui/src/v4/composer/useDraftConfigControl.ts`
- `packages/ui/src/v4/ConversationComposer.tsx`、`packages/ui/src/v4/SessionPane.tsx`
- `packages/ui/src/v4/slashCommands.ts`（保留 `/goal` 兼容命令并与模式提交区分）
- `packages/ui/src/i18n/locales/zh-CN.ts`、`en-US.ts`
- `packages/shared/src/picode-protocol-v4/command.ts`、`input-intent.ts`（如需增加首轮上下文事实）
- `apps/picode-cli/packages/contracts/src/interfaces/session.port.ts`
- `apps/picode-cli/packages/pi-host/src/goal-*.ts`、`pi-input-identity.ts`、`session-factory.ts`、`session-registry.ts`、`host-queue.ts`：唯一 Hosted Goal owner、SDK 执行/持久化边界与 typed 消费。
- `apps/picode-cli/packages/bootstrap/src/picode-protocol-v4/commands/handlers/goal-clear.ts`、`goal-compact.ts`、`handlers/queue.ts`、`commands/input-intent.ts` 及 `picode-protocol/pi-goal-input-recovery.ts`。
- `apps/picode-cli/packages/contracts/src/interfaces/session-store.port.ts` 及既有 SQLite session-input/target 仓储。Core 的兼容输入载荷同步保留，不承担 Hosted Goal runner。
- `patches/@earendil-works__pi-coding-agent@1.5.0.patch`、根 `package.json` 与 `pnpm-lock.yaml`。
- `apps/picode-cli/packages/bootstrap/src/picode-protocol-v4/product-projection.ts`、`event-normalizer.ts`、`transcript-hydration.ts`
- 与上述路径对应的 Composer、command、queue promotion、continuation、hydration 测试

## Reuse

- `packages/ui/src/v4/composer/V4ComposerModeControls.tsx`：现有 Plan/UI 模式选择入口。
- `packages/ui/src/v4/composer/composerDraftStore.ts`：新增的 Goal 选择只表示尚未提交的局部 Composer 意图；Host 投影存在未完成 Goal 或 Goal queue item 时以 Host 投影派生模式，不将局部选择当作运行事实。
- `packages/ui/src/v4/slashCommands.ts`：兼容解析 `/goal`、`/goal resume`。
- `goal-compact.ts` / `goal-clear.ts` 委派 Pi Host Goal capability；`goal-controller.ts` 编排生命周期，`goal-admission.ts` 复用同一 typed 准入与续轮路径。
- `composerPromptContexts.ts`：页面/选区/代码评论等上下文编码为隐藏 prompt 尾块，不能并入 canonical objective。
- Pi SessionManager JSONL 的原生消息及 custom 控制条目是 transcript 权威；`goal-input-ledger.ts` 与既有 session-input 仓储按 admitted intent 做幂等 promotion，冷恢复沿现有 JSONL 对账路径执行。
- `product-projection.ts`、`event-normalizer.ts`、`transcript-hydration.ts`：既有 intent、输入行和恢复投影链路。

## Event flow

```text
Composer objective + frozen attachments/serialized contexts/shared refs
  → V4 sendGoalCommand (stable commandId; idle execution or typed queue admission)
  → Host persists objective separately; attachment/context + same sourceCommandId commit as session_input/transcript input
  → first Goal continuation links to that committed input; resume reads transcript/attachment facts
  → later continuations use session history + authoritative objective (no second context injection)
  → V4 snapshot projects Goal status; Composer derives active mode

CLI crash while queued → queue projection is lost; reconcile durable session_input/ACK
  → user decides whether to resubmit; never mint a replacement command automatically
```

## Steps

- [x] 阅读 `DESIGN.md`、V4 UI spec、架构受控上下文及现有 Composer/Goal 合同。
- [x] 更新 `packages/ui/src/v4/SPEC.md` 与涉及的 V4 command/input-intent 合同，记录状态所有者、模式切换 guard、失败/恢复语义及验收场景。
- [x] Composer 增加 Goal 模式选项与按 scope 保存的未提交选择；Goal queue item / Host Goal status 出现在投影后以其派生选中态，首发完成后清理局部选择。未验证完成的 Goal 拒绝 PiCode Composer 的 Plan/UI 切换；UI design native command 与 Goal native command 加 Host guard，Plan 插件 slash dispatch 加 UI guard。
- [x] 首发命令把目标和附件/页面/选区/代码评论等上下文分别交给 Host；同一 `sourceCommandId` 及其 `queueItemId/sessionInputId` 关联 `session_input`、首条 Pi JSONL 用户输入与 Goal run。SDK 实际消息对象保留输入身份，持久化通知驱动 ledger promotion；后续隐藏迭代不创建重复用户输入或重复附件。
- [x] 使 `promoteSessionInput` 对 `sessionInputId` 幂等：以 admitted ledger 中的 `sourceCommandId` 和规范化 input intent/text/attachment refs 为不可变权威；一致重放返回既有 `promoted_message_id`，不创建第二条 transcript input；身份或载荷冲突时 fail closed，绝不覆盖既有 message/parts/promotion 事实。promotion 前崩溃由 durable ledger/ACK 对账并由用户决定是否重发；promotion 与 transcript input 原子落地后，恢复从原 message/input identity 继续，不生成新 command 或第二条用户输入。
- [x] Plan/UI guard 覆盖 PiCode 模式选择、`/plan` 与 Plannotator mode command；Host 原生 `setUiDesignMode` 和 Goal command 对仍未完成的 Goal 或仍启用的其他模式做状态校验；Plannotator text command 在 Host admission 与 Composer 入口挡下未完成 Goal。切入 Goal 前先关闭 Plan/UI 并等待 accepted。
- [x] 补 queue admission/promotion、command 幂等、pending replay、Goal continuation 恢复及投影测试，保证附件/context 不丢失、不重复注入，objective/display text 不被污染。
- [x] 补齐中英文文案及桌面/Web 控件交互 E2E；执行架构检查、目标受控上下文检查、`pnpm typecheck`、`pnpm lint` 及实际可用的包级测试。完整 Host 套件的历史与本次失败分别记录在下方检查点。
- [x] 独立接通 `clearGoal` 的 Host、协议和 UI，覆盖稳定身份范围、取消账本、迟到结果、失败重试与两种 delivery profile；以真实模型验收 Stop/暂停后的两个关闭入口、草稿保留、普通对话与模式解锁。
- [x] 通过完整桌面应用，以 `lens/free/deepseek-v4.1-flash` 验证 Goal 首发、附件、busy 排队、撤回/显式重发、typed 自动提升、Stop/恢复与模式互斥。
- [ ] 完整 Web/mobile 应用的真实模型验收（控件 E2E 已通过；此前本地 Web Agent/registry 连接失败，未将其计为真实模型通过）。

## Verification

- Goal 模式：先关闭 Plan/UI 并取得 accepted，再发出首发 Goal command；仍启用其他模式时 Host 拒绝；未完成 Goal 时 Plan/UI 命令拒绝；verified 投影后回到非 Goal 模式。
- 首发输入：objective 与上下文不混淆；`sourceCommandId` 和映射到的 `queueItemId/sessionInputId` 关联 Goal target、durable input intent、首条 transcript input 及首次 continuation；一致 promotion 重放返回原 message，身份/载荷冲突被拒绝，promotion 前后 crash/replay 分界明确，后续 continuation 不创建重复输入/附件。
- 异步路径：busy admission/promotion、重复 command、结果未知、pending replay 与 Goal continuation 冷恢复均不丢失或重复首发上下文；CLI 重启时不声称恢复未提升的 volatile queue，走 durable ledger/ACK 对账。
- Desktop continuous 与 Web/mobile replayable 使用同一 Host 事实；不引入 UI 会话状态副本或另一条 admission/queue。
- 执行仓库规定的类型、lint、架构及目标包实际存在的测试/E2E 命令；未运行项明确标记。

## Approved Pi Host Migration

- User approved making Pi Host the sole Goal lifecycle and continuation owner for `HostedSession` records. This resolves the confirmed `fault.command.capabilityUnsupported` path; do not add a hosted-to-legacy adapter or a parallel bootstrap continuation runner.
- Reuse `SessionStorePort` and its existing `session_target`, `session_input`, and verification-entry capabilities through a narrow injected port. Keep SQLite implementation out of `@picode/pi-host`; Pi Host orchestrates, SessionStore stores durable facts, and V4 projection derives UI state.
- `sendGoalCommand`, `pauseGoal`, and `resumeGoal` must route through HostedSession Goal capability. `HostQueue`, `CommandBridge`, queue promotion, stop handling, and completion/error events must preserve typed Goal identity and intent; a queued Goal cannot drain as ordinary `sendText`.
- Pi JSONL is the HostedSession transcript authority. Reconcile persisted `picodeInput.sourceCommandId` to the durable input ledger idempotently; preserve one visible first user input, attachment/context identity, and exact replay behavior across the Pi JSONL and SQLite ledger boundary.
- Preserve existing Goal semantics: latest-target recheck after verification, stale result rejection after pause/replace/clear, verifier failure without actionable next step does not loop, explicit resume, pause/stop cancellation, background-work deferral, verified-only completion, and session-local recovery. Do not automatically restore volatile HostQueue items after process death.
- Event order: command dedupe/admission → durable ledger and Goal transition → HostQueue typed item or Pi prompt → Pi persisted-message identity → idempotent transcript promotion/reconciliation → Host completion verifier → target transition or one continuation → V4 snapshot/delta. Busy queue promotion removes the original item only after Pi accepts the exact typed action; failures retain the item/ledger for existing recovery.
- Acceptance must cover idle first submit, busy admission and typed promotion, exact replay/conflict, Pi JSONL-to-ledger crash recovery, pause/stop/replace during verifier, verifier failure, Goal completion projection, and explicit resume. Desktop continuous and mobile replayable behavior must use the same Goal owner.

## Historical migration validation checkpoint

- Goal 运行时、恢复、input ledger、SDK adapter 与 Goal 控制投影的集中回归：65 项通过。其中 9 项真实 SDK + SQLite 时序测试覆盖 Stop/替换/销毁后的过期 verifier、准入等待期间取消、模型准备 FIFO 和附件准备失败后重试；新增 20 项覆盖两种 delivery profile 下开轮/结算、独立 agent_settled 及实际 reload/replay 不重置 Goal pause/resume availability；相关相位与重试回归同样通过。
- Composer/SessionPane 实际调用的输入组装、撤回、派发边界、模式切换及 pending replay：39 项通过；包含原 `noop/rejected` 被重放为 `duplicate` 时禁止恢复已消费输入的检查。Goal browser regression 的桌面英文与移动中文场景通过。
- Pi Host 全套：504 项中 503 项通过。唯一失败为 `file-rewind.test.ts` 的 `short execution args do not drop earlier edits from the file count`（`0 !== 2`）；替换为 HEAD 的 `projector.ts` 后也可复现，尚未在完全干净的 HEAD 工作树验证，未在本任务修改该用例或文件计数逻辑。
- 根 `pnpm typecheck`、`pnpm lint`（0 错误、86 条警告）、`pnpm architecture:check --changed`（0 违规），以及 Pi Host/Bootstrap 类型检查和 Host/Bootstrap/CLI、Web 生产构建通过。本次新增/调整的五个 Composer 小文件格式检查通过；未把脏工作区的全仓格式检查写成通过。
- Goal 队列撤回已补齐：原始首发输入与 canonical objective 独立恢复，ready 附件与共享 refs 归既有 owner，五类上下文不丢失或重复；新增上下文按长度边界与旧尾块分别解析，保持编码顺序，派生展示 ID 不碰撞。撤回后只在用户显式发送时建立新命令，失败保留草稿。
- 完整桌面应用已通过 `pnpm dev:desktop:prod` 启动并使用 `lens/free/deepseek-v4.1-flash` 实际提交。验收会话 `sess_44b355eb-fca1-4014-b808-6344aa163479` 覆盖纯文本 Goal、首发附件、busy 撤回并恢复附件、显式新命令重发、typed Goal 自动提升、Stop 后 Plan/UI 互斥及显式恢复完成。JSONL 与 SQLite 只读对账确认实际模型、原命令身份、单条可见用户输入及隐藏续跑；完整 Web/mobile 的真实模型路径仍未验收。
- 真实桌面验收发现并修复：`agent_start` / `agent_end` 重建普通动作 availability 时将 Goal pause/resume 重置为 capabilityUnsupported，导致“暂停目标”禁用。现保留 `replaceGoal` 的权威派生结果，不增加状态所有者。新增回归修复前失败、修复后通过；重建 CLI 并重启桌面后，真实运行中暂停按钮已可用且点击成功暂停。
- 独立源码复核通过，无阻塞问题；其指出的独立 `agent_settled` 与实际 `reload/replay` 测试缺口已补齐并执行。证据审计读取的是早期报告，后续已补齐自动晋升、冷恢复的 ledger/verification 和运行构建来源。Plan/UI 验收是实际点击后界面保持未启用；未另存后端拒绝响应，不将 UI 观察声称为独立后端取证。撤回旧项仍为 admitted 且从未提升，不声称已持久化取消。
- 冷恢复真实验收：在 active Goal 工具执行期间结束本次 dev 进程，重启并重新打开原会话后，同一 target 恢复为 paused，未自动续跑。显式 resume、目标面板 pause、再次 resume 后返回 `GOAL_COLD_RESTART_20261116=PASS` 并完成验证；JSONL 与账本断言确认 11 条 promoted 输入对应 11 条用户消息、3 条 Goal continuation 均 `display:false`。verified 后实际切换 Plan 成功，随后关闭 Plan。
- 暂停修复后的根类型检查、Pi Host 类型检查、根 Lint（0 错误、86 警告）、架构检查及 Host/CLI desktop-agent 构建通过。新增测试格式检查通过。直接检查大型 `projector.ts` 仍触发已有 `max-lines` 规则；仅放开该规则后，两个受影响源码/测试文件 Lint 通过。
- 之前的完整 Web 尝试仍有独立环境限制：本地 Web registry 无可用模型，后台出现 Agent runtime unavailable 与 `fault.connection.closed`；Windows `dev:web` 的 server 单引号参数失败已通过直接构建并运行 server 绕过，未修改无关启动脚本。这些结果不影响上述桌面验收，也未被计为 Web 通过。

## Historical explicit close checkpoint (2026-11-17)

- `clearGoal` 携带所见 `expectedTargetId` 及完整 typed Goal queue ID 集合；Host 复核稳定身份，范围变化返回 `guard.goalTargetChanged`。普通流式输出推进 revision 不应使关闭判旧，因此该命令不要求通用 revision CAS；保留原 commandId 幂等。
- Pi Host 在首个 await 前失效 verifier/continuation/admission generation，等待在途消费交接，先持久化 `cancelled/user_removed` 再移除未执行 Goal 输入。仅中止 Goal 所属执行，保留普通/compact 排队输入、autoDrain/hold、普通执行和历史。非空的隐藏 `goal-state` 明确告诉模型已无目标，`clearTarget` 成功后发布 `goal:null` 与队列事实；持久化失败保留可显式重试的原 scope。
- UI 的关闭按钮与取消勾选共享既有 pending gate；accepted/duplicate 且无 reasonCode 才解除原 scope 的局部选择。noop、失败、未知结果或切换会话后的迟到 ACK 均不清草稿及附件。
- 集中运行时回归 90/90、UI 提交/撤回/replay 60/60、共享 command parser 测试通过。关闭专项的 Host 单测与真实 SDK + SQLite 集成测试 25/25（已包含在 90 项集中回归中，不另行累加），覆盖取消失败、目标清除失败、迟到 verifier、在途 admission/消费回插、暂停后普通执行、冷恢复及两个 delivery profile 的 Goal/队列增量发布。桌面英文和手机尺寸中文控件 E2E 通过，已记录独立退出码 0。
- 真实桌面会话 `sess_6c9a83e7-07ee-4896-b5a1-bfee2a337ba3`，模型 `lens/free/deepseek-v4.1-flash`：Goal 中途追加普通引导后 Stop，再点击标记关闭；另一次工具调用被“暂停目标”实际中止，再取消勾选 Goal。两次均退出并实际解除 Plan/UI 限制，预先填写的草稿保留；关闭后普通消息回复 `ORDINARY_AFTER_GOAL_CLEAR_20261117=PASS` 且无工具调用。重新加载界面并明确重开该验收会话后，未恢复 Goal 标记或继续按钮。只读 JSONL/SQLite 对账确认两个 `display:false` 的明确无目标上下文、目标记录为空及实际模型。
- 本次完整 Host 套件 529/530；唯一失败是未修改的 `memory-hot-switch.test.ts` 清理临时目录时出现 `ENOTEMPTY`，该文件单独重跑 5/5。先前文件回退计数失败在本次套件通过，不把历史结果当作当前失败。根类型检查、Lint（0 错误、86 警告）、架构检查、Host/Bootstrap 类型检查、定向 Lint/格式和 `git diff --check` 通过；CLI 聚合 typecheck/lint 入口因当前环境找不到 `turbo` 未执行其下游。
- 证据位于 `D:/tmp/picode-goal-exit-diagnosis/`。真实桌面为 `pnpm dev:desktop:prod` 的源码构建，不能等同于打包发布版；完整 Web/mobile 真实模型路径仍未验收。

```mermaid
sequenceDiagram
    participant UI as Composer
    participant Host as Pi Host Goal owner
    participant Store as 既有 SQLite/JSONL
    UI->>Host: clearGoal(目标 ID, 完整 Goal 队列 IDs)
    Host->>Host: 核对范围，失效旧 generation
    Host->>Host: 等待 Goal 执行/消费交接
    Host->>Store: 取消未执行 Goal 输入，写明确无目标上下文
    Host->>Store: clearTarget
    Host-->>UI: goal:null、更新队列、成功 ACK
    UI->>UI: 原 scope 清除 Goal 选择，保留草稿附件
```

## Explicit close review follow-up

常规验收后的四个边界均已补充实现并通过针对性回归；此前验收结果保留为历史构建证据。最新证据目录为 `D:/tmp/picode-goal-exit-diagnosis`，详情见 `review-follow-up-evidence.md`。

- [x] 授权等待：关闭/暂停复用 Host 交互取消，解除 SDK beforeToolCall 的授权等待；queue-only 关闭保留普通执行的授权。真实 SDK + SQLite 回归修复前失败、修复后通过，限定源码复核无阻断项。
- [x] SDK input/before_agent_start 准备期间取消：既有输入身份适配器在公开 Agent 执行边界重查原 generation；auto-promotion/direct/hidden continuation 均无迟到模型请求或新用户持久化。
- [x] 普通执行期间关闭以原生 JSONL custom Goal 控制条目确认持久化，公开 context projection 取最新 branch 状态；固定 SDK 1.5.0 的仓库 pnpm patch 只新增 canonical flush。真实写盘失败保留 target，可显式重试，普通授权/工具不中止；空会话和工具顺序冷恢复通过。clearTarget 失败后 resume 会先重申 active target。
- [x] 实际 SessionPane 的 pending/error/barrier 按 binding 代次隔离，16个实际组件浏览器场景全部通过，exit0；旧 finally 不影响新 pending，草稿附件和toast受保护。
- [x] 最新完整 Host 570/570；Goal 集中111/111；UI60/60；这些集合有重叠，不累加。根 typecheck、lint（0 errors/86 warnings）、Host/Bootstrap typecheck、定向 lint/format、architecture与diff check通过。整Host包lint仍有原大文件max-lines失败，不记为通过。
- [x] 新专用桌面session `sess_fd811284-4cae-4ac9-8c2d-1e496495f9d9`：指定lens模型，暂停Goal后启动独立普通执行，在普通工具运行中X关闭Goal；控制条目写盘早于普通工具成功结果，草稿保留。重启开发桌面重开后无Goal，普通无工具回复PASS，Plan实际启用并关闭。SQLite为0target、3promoted对应3用户。
- [x] 最终 SDK/SessionPane 独立源码复核已完成：延迟续轮的原 Promise 结算、canonical 持久化/恢复、工具顺序及 UI binding 隔离无剩余阻断项。复核发现的全局 SDK 缺少仓库 `flush` 补丁问题已修复并再次独立复核通过；真实发现/导入子进程回归修复前失败、修复后4/4，缺能力回退内置并报告实际来源。复核为源码/日志审查，未由 reviewer 独立执行测试；介绍性子任务输出不计为复核。
- [x] SDK `agent_settled` 延迟隐藏续轮的取消悬挂已实际复现并修复。成功/取消两项真实 SDK 回归均通过，原准入与完成 Promise 正确收口，取消不启动模型、不持久化隐藏续轮，后续普通输入可用。
- [x] 首次 `flush` 部分写入/关闭失败的残留文件问题由后到的 SDK 复核指出，已用真实首行写入后注入 EIO 实际复现重试 EEXIST，并在同一 pnpm 补丁中修复。失败只清理本次独占创建的文件，打开时已存在的文件不动；三项回归及 SDK/加载器相邻18/18通过，独立补丁源码/日志复核无阻断项。
- [x] 最后一次桌面重建、显式暂存与重启已完成；重开专用会话仍无 Goal。新增延迟续轮与全局 SDK 回退由对应 SDK 测试验证，不把先前桌面操作当作现场触发过这两条路径。

## Commit isolation verification

提交前以 HEAD 加待提交索引建立独立 worktree，不带入耗时展示、Compact 模型配置或浏览器弹窗的本地改动。独立离线 frozen-lockfile 安装、根 typecheck / lint（0 errors / 86 warnings）、架构检查和 bootstrap 及其依赖构建通过。Host 全套 533/534；唯一失败为原有 `file-rewind.test.ts` 的 `short execution args do not drop earlier edits from the file count`，使用 HEAD 原版 Projector 复跑同一文件仍为 12/13、同一断言失败，未把其他任务中的修复带入 Goal 提交。Goal/存储/Core/Hosted 集成回归 105/105、UI 与协议回归 66/66；独立树的 Goal 控件（桌面英文/手机尺寸中文）和实际 SessionPane 16 场景浏览器回归均退出 0。这些集合与 Host 套件有重叠。独立树的结果与前述包含其他在途任务的工作树 570/570 分开记录，日志位于证据目录的 `commit-*.log`。

## Decisions

- 已确认：Goal 模式选择后直接提交可见文本作为目标并启动；保留 `/goal` 兼容命令。
- 已确认：Goal 运行期间普通文本引导当前目标，不替换目标；Goal 验证完成后退出 Goal 模式。
- 已确认：Goal、Plan、UI 设计三者互斥；任何未 `verified` Goal 都阻止切换到 Plan/UI。Stop/暂停保留可恢复目标，显式关闭结束目标并解除该限制；不通过修改局部草稿伪造 Host 退出。
- 已确认：Goal 首发附件及页面/选区上下文属于本次新增能力。计划要求 Host 把它们与 canonical objective 分开，并以稳定 command/input identity 原子持久化；session_input promotion 以 admitted ledger 载荷为准，一致重放复用原 transcript、冲突重放拒绝。CLI 崩溃后不自动恢复内存 queue。
