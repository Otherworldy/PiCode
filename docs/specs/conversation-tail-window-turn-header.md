# 会话尾窗与最后一轮的 turnHeader

## 现象

会话仍在运行（`control.phase === "running"`、输入框显示排队、底部统计在跳），
但最后一轮下方的运行行「⟳ 用时 X · 调用 N 次工具」整行消失。

## 根因

下发快照只带最后 `snapshotTailWindowRows`（60）行（`conversation-topic-publisher.ts`）。
`turnHeader` 落在每一轮的**起点**，长轮次必然被切到窗口外。UI 判断「本轮是否在跑」
读的是 header：

- 有 header → `resolveTurnRunning` 只看 `header.state === "running"`
  （`packages/ui/src/v4/conversationTurnRenderUnits.ts`）。
- 无 header → 退化成「窗口里有没有仍会阻塞完成的运行行」
  （`isCompletionBlockingWorkRowRunning`）。它排除 `backgrounded` 行；模型正在思考、
  或后台子代理刚回结果时，窗口里剩下的工具行全部已落定。

于是 `shouldShowTurnChatLoading` 的 `isRunning` 为假，整行不渲染
（`packages/ui/src/v4/chatLoadingVisibility.ts`）。

实测（真实会话 `sess_6919a824…`「Response格式思考等级解析排查」重放）：

| 重放方式  | running 采样 | 丢运行行    |
| --------- | ------------ | ----------- |
| 完整窗口  | 3829         | 0           |
| 60 行尾窗 | 3829         | 1156（30%） |

1156 次全部是「header 不在窗口内」。近 25 个真实会话 46 个轮次的窗口行数中位数 33、
p90 247、最大 518；UI 自动补拉上限 `LEADING_TURN_AUTOLOAD_PAGES = 3`（180 行），
**17.4% 的轮次超过该上限**，补拉救不回来。

## 决定

两处都改，职责分开，不互相兜底成第二条事实源。

### 1. 下发侧：严格连续尾窗 + 旁路 `rows.leadingTurnHeader`

所有者仍是 `ConversationTopicPublisher.getWireSnapshotForProfile`。为避免在 `rows.window` 头部硬塞更早的 `turnHeader` / `userInput` 导致轮次内部出现不可补拉的 rowId 空洞（尤其是含中途 GUIDE 输入或尾部压缩标记的长轮次），窗口规则定为：

- `rows.window` **严格连续**：只返回可见行的最后 `snapshotTailWindowRows`（60）行（`visibleRows.slice(-limit)`），不向前插塞非相邻行。窗口行数不变式为 `window.length <= snapshotTailWindowRows`。
- **旁路 `rows.leadingTurnHeader`**（`rowsWindowSchema` 可选增量字段）：当 `rows.window[0]` 所属轮次（`window[0].turnId`）的 `turnHeader` 位于 `rows.window[0]` 之前（即不在 `rows.window` 内）时，下发该 `turnHeader` 行作为 `rows.leadingTurnHeader`；若 `window[0]` 所属轮次的 `turnHeader` 已在窗口内则省略。
- **实时增量同步**（`@picode/shared/picode-protocol-v4/apply.ts` 不可变与 mutable 两版）：
  - `row.upserted` 命中 `rows.leadingTurnHeader.rowId` 时，就地更新 `rows.leadingTurnHeader`（保证长轮结束后 `state`、工时、`usage`、`fileChanges`、`workSegments` 正常收口，不会永久卡在 `running`）。
  - `row.removed` 且 `fromRowId <= rows.leadingTurnHeader.rowId` 时，清除 `rows.leadingTurnHeader`。
- **客户端向上补拉清理**（`ConversationProjectionStore.loadOlder` / `loadAllOlder`）：一旦前插历史使 `rows.window[0].rowId <= rows.leadingTurnHeader.rowId`，立即清除 `rows.leadingTurnHeader`，由窗口内的真实 `turnHeader` 行接管。
- **批量 hydration 字节预算**（`ConversationTopicPublisher.tryBatchHydration`）：若存在 `leadingTurnHeader`，将其 `rowId` 纳入 wire 跟踪集合并计入保守 16 MiB 帧上限估算。
- `rows.firstRowId` 仍是全序首行，`hasOlderRows`（`window[0].rowId > firstRowId`）与 `rows/range`（`beforeRowId = window[0].rowId`）严格连续无空洞。

理由：`turnHeader` 是轮次的权威边界，不是可裁的展示细节；将其外置为 `rows.leadingTurnHeader` 既让客户端首帧即知「在跑 / 工时 / 用量 / 文件变更 / 工作分段」，又完全保持 `rows.window` 连续性与游标分页正确性。

### 2. 客户端：优先绑定 `rows.leadingTurnHeader`，旧宿主仍保留窄兜底

- `buildConversationTurnRenderUnits` 接收可选的 `leadingTurnHeader`：当某个 render unit 缺少行内 `header` 且其 `turnId === leadingTurnHeader.turnId` 时，将 `leadingTurnHeader` 绑定为该 unit 的 `header`（不仅限于最后一轮，新轮开启后旧截断轮仍可保留用量/文件变更/分段信息，直到历史加载补回真实行）。
- 兼容未发送 `rows.leadingTurnHeader` 的旧 CLI：`shouldShowTurnChatLoading` 仍保留**窄**兜底——仅当最后一个 render unit 仍无 header 时，才接受 `sessionPhase === "running"` 作为 `isRunning` 的依据。
- 有 header 时行为完全不变：header.state 是权威，陈旧 running 历史轮不会被相位重新点亮（`conversationTimelineLiveDuration.ts` 与 `ConversationTimeline.tsx` 的 `liveUnitTickable` 语义保持）。
- 兜底同时要求 `isLastTurn`：中间轮次缺 header 不是「在跑」，只是冷快照截断。

补充口径（同一次改动内定稿，避免二次返工）：

- 缺 header 的最后一轮（仅见于旧宿主兼容路径），`workStatus.durationMs` 算不出（没有 `startedAt`）。运行行因此只报次数（`chat.history.foldedTools`），不写「用时 0 秒」。这比编一个假工时要诚实。
- 缺 header 时 `executionKind` 未知，按 `agent` 处理（`controlOnly` 轮次不产生运行行，但这类轮次也不会是长轮次被截断的对象）。

## 不做什么

- 不把 `snapshotTailWindowRows` 从 60 调大：那是所有会话的常驻 wire 成本，且不能根治（更长的轮次依然会被切）。
- 不把非相邻的 `turnHeader` 或 `userInput` 插塞进 `rows.window`：那会制造内部 rowId 空洞并破坏 `hasOlderRows` 与 `rows/range` 游标分页。
- 不改 `control.phase` 语义，不因缺 header 就回写 phase 或伪造 header 行。
- 不让客户端拿 `control.phase` 覆盖**存在**的 header.state：计划审查、后台子代理收口时两者本来就会短暂分叉（`projector.ts` 的 `holdPlanReview`）。

## 验收场景

1. 旧宿主无 `leadingTurnHeader`、60 行尾窗且最后一轮 header 被切掉、窗口内工具行全部已落定 → 运行行照常出现，文案为「调用 N 次工具」。
2. 同上，但 `sessionPhase` 是 `completedSuccess` → 不出现运行行。
3. header 在窗口内或通过 `rows.leadingTurnHeader` 存在且 `state: "running"` → 正常展示「用时 X · 调用 N 次工具」，且后续 `row.upserted` 收口为 `completedSuccess` 时实时更新 `leadingTurnHeader` 并停止计时。
4. header（行内或 `leadingTurnHeader`）`state: "completedSuccess"`，但 phase 仍是 running → **不**出现运行行（不回归计划审查/后台子代理的既有分叉语义）。
5. 非最后一轮缺 header → 不因相位点亮；若该截断轮是 `window[0]` 且带 `leadingTurnHeader`，其 `usage` / `fileChanges` / `workSegments` 仍正常显示。
6. 下发快照：最后一轮长于 60 行（含中途 GUIDE 或尾部 compact marker）→ `rows.window` 为严格连续的最后 60 行（`window.length === 60`，无内部 rowId 跳跃），`rows.leadingTurnHeader` 携带该轮 `turnHeader`，`rows.firstRowId` 指向全序首行，向上 `rows/range` 可无空洞补回首条 `userInput` 与全部中间行，加载到 `turnHeader` 后自动清空 `leadingTurnHeader`。
7. 下发快照：窗口首行所属轮次的 `turnHeader` 已在最后 60 行内 → `rows.window` 仍是最后 60 行，`rows.leadingTurnHeader` 为空。
