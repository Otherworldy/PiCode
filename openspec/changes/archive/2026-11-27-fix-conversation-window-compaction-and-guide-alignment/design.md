# Design

## Context

See `proposal.md` for user-visible motivation. Current repository architecture and constraints relevant to this design:

- **V4 Protocol & Delivery**: `ConversationTopicPublisher` (`apps/picode-cli/packages/bootstrap/src/picode-protocol-v4/conversation-topic-publisher.ts`) keeps the full active-branch row array in memory and slices it on wire snapshot emission via `wireTailRows` (`projection-rows.ts`). Both `desktop-continuous` and `web-remote-replayable` profiles share `getWireSnapshotForProfile`, `getRowsRange`, and `@picode/shared/picode-protocol-v4`'s `applyConversationDelta(s)` / `applyConversationDeltaMutable`.
- **Pagination Invariant**: `ConversationProjectionStore` (`packages/ui/src/v4/conversationProjectionStore.ts`) determines `hasOlderRows` solely by `window[0].rowId > snapshot.rows.firstRowId`, and `loadOlder` / `loadAllOlder` fetch `rowId < window[0].rowId`. Any non-contiguous row prepended ahead of the tail suffix breaks both `hasOlderRows` and cursor pagination.
- **Pi Host History**: Cold open reads JSONL via `readPiJsonl` (`apps/picode-cli/packages/pi-host/src/jsonl-history.ts`), which walks the active branch via `activeEntries()`. Live tree reloads (`navigateTree`, `resumeAt`, `summarizeAbandoned`) call `pi.contextEvents()` (`session-tree.ts`), which currently calls Pi SDK `sessionManager.buildContextEntries()` (compaction-pruned LLM context) and strips `context_edit` nodes before calling `readPiJsonl`.
- **UI Timeline**: `ConversationTimeline.tsx` uses `@tanstack/react-virtual` with `scrollMargin: headerSlotHeight` and bottom-anchor following (`followingRef`), while `SessionPane.tsx` separately runs a 3-page `shouldAutoLoadIncompleteLeadingTurn` effect.
- **GUIDE Semantics**: `rows.ts` and `packages/ui/src/v4/SPEC.md` already define mid-turn GUIDE inputs as staying inside the same `turnId` with `userInput.guided = true` and `turnHeader.workSegments`. `ProductProjection` implements this, while `PiToV4Projector` and `jsonl-history.ts` currently diverge.

## Goals / Non-Goals

**Goals:**
- Make `ConversationSnapshot.rows.window` strictly contiguous on every wire snapshot so switching sessions/resyncing never drops intermediate rows or creates unpaginatable holes.
- Preserve out-of-window `turnHeader` authority (running state, elapsed active time, usage, file changes, work segments) via an additive `rows.leadingTurnHeader` field synchronized across live deltas, truncation, and `rows/range` merges.
- Guarantee pre-compaction messages survive live tree reloads (`editUserQuery`, `retryTurn`, `navigateSessionTree`, `summarizeAbandoned`) and cold JSONL hydration, with consistent parent-chain-safe visible `context_edit` handling.
- Ensure re-entering any session with `hasOlderRows === true`—especially right after compaction when folded rows render shorter than one viewport—can reliably load older history on both desktop and mobile Web.
- Align live and cold-replayed mid-turn GUIDE inputs on `turnId`, `guided: true`, and `turnHeader.workSegments` without misclassifying inputs that actually started a new turn.

**Non-Goals:**
- Do NOT increase `PROTOCOL_V4_LIMITS.snapshotTailWindowRows` (stays 60) or arbitrarily expand wire snapshots to whole turns.
- Do NOT alter Pi SDK's LLM context compaction (`buildContextEntries()` / `buildSessionProjection()` remains untouched for model calls).
- Do NOT introduce a separate `leadingUserInput` side-channel in this change; initial user inputs of ultra-long turns (>240 rows) remain reachable losslessly via `rows/range`.
- Do NOT change `CommandInbox`, `HostQueue`, pending guide cancellation, or workspace identity / owner-lease routing.

## Ownership & Event Sequence

### 1. Out-of-band `leadingTurnHeader` & Contiguous Tail Window

```text
Authoritative owners:
- Full active rows & wire snapshot slicing: ConversationTopicPublisher (CLI bootstrap)
- Snapshot + delta state reduction: @picode/shared/picode-protocol-v4/apply.ts
- Client window & rows/range merging: ConversationProjectionStore (UI)
- Render unit header resolution: buildConversationTurnRenderUnits (UI)

Sequence (long running turn > 60 rows, switch away & back):
CLI Publisher                       UI Store                         UI Timeline
     |                                 |                                  |
     |-- snapshot(window=[N-59..N],    |                                  |
     |    firstRowId=1,                |                                  |
     |    leadingTurnHeader=H(turn:k)) |                                  |
     |-------------------------------->| replace snapshot atomically      |
     |                                 |--------------------------------->| attach H to unit(turn:k)
     |                                 |                                  |
     |-- delta: row.upserted(H') ----->| H.rowId === leadingTurnHeader.rowId
     |   (state=completedSuccess,      | => update rows.leadingTurnHeader=H'
     |    usage, fileChanges)          |--------------------------------->| unit(turn:k) settles
     |                                 |                                  |
     |<-- rows/range(beforeRowId=N-59)-| loadOlder()                      |
     |-- rows=[...H'..., N-60] ------->| mergeOlderRows(); window[0].rowId <= H'.rowId
     |                                 | => clear rows.leadingTurnHeader  |
     |                                 |--------------------------------->| H' now in rows.window
```

### 2. Pi Host History & GUIDE Consumption Persistence

```text
Authoritative owners:
- Active branch persistence & tree links: Pi SessionManager (JSONL)
- Mid-turn consumption fact: session-factory / PiToV4Projector (at message_start & appendMessage)
- Active-branch timeline replay: readPiJsonl (single replay pipeline for disk + live tree)

Sequence (mid-turn GUIDE):
CommandBridge -> Pi SDK steer()
  -> SDK consumes during active turn (no new agent_start; turn already saw a user message)
  -> PiHost emits message_start(user, picodeInput)
     * PiToV4Projector sees turnId active && turnHasUserInput === true
       -> emits userInput(guided=true) + upserts turnHeader.workSegments
  -> Pi SDK calls sessionManager.appendMessage(userMsg)
     * session-factory sees turn already has a persisted/started user message since last agent_start
       -> attaches picodeInput.guided = true before writing JSONL
     * emits notePersistedMessage(entryId)
       -> PiToV4Projector.bindPersistedUserEntry updates userInput.entityId
          AND matching turnHeader.workSegments[].triggerEntityId
  -> Later cold reload / navigateTree -> getBranch() -> readPiJsonl()
     * activeEntries() resolves full root->leaf branch (keeping pre-compaction entries)
     * entriesWithVisibleContextEdits() applies non-null context_edit AFTER activeEntries()
     * user entry with picodeInput.guided === true & inTurn === true stays in same turn
       and emits message_start(at=timestamp, picodeInput) -> identical turnId + workSegments
```

## Decisions

### Decision 1: Pure contiguous `wireTailRows` + `rows.leadingTurnHeader` scoped to `window[0].turnId`
- **Choice**:
  - Change `wireTailRows(rows, limit)` in `apps/picode-cli/packages/bootstrap/src/picode-protocol-v4/projection-rows.ts` to return strictly `rows.length <= limit ? [...rows] : rows.slice(-limit)`.
  - Add a dedicated helper (e.g., `extractLeadingTurnHeader(visibleRows, window)`) that inspects `window[0]?.turnId`: if `window` does not already contain a `turnHeader` with that `turnId`, find the matching `turnHeader` in `visibleRows` (with `rowId < window[0].rowId`) and return it as `rows.leadingTurnHeader`.
  - Add `leadingTurnHeader: turnHeaderRowSchema.optional()` to `rowsWindowSchema` in `packages/shared/src/picode-protocol-v4/snapshot.ts`.
  - Update both `applyConversationDelta` and `applyConversationDeltaMutable` in `packages/shared/src/picode-protocol-v4/apply.ts`:
    - `row.upserted`: if `delta.row.kind === "turnHeader" && snapshot.rows.leadingTurnHeader?.rowId === delta.row.rowId`, update `rows.leadingTurnHeader` to `delta.row`.
    - `row.removed`: if `snapshot.rows.leadingTurnHeader && delta.fromRowId <= snapshot.rows.leadingTurnHeader.rowId`, delete/unset `rows.leadingTurnHeader`.
  - In `ConversationTopicPublisher.tryBatchHydration`, include `leadingTurnHeader?.rowId` in `wireRowIds` and reserve `+1 * HYDRATION_ACTION_BYTES_PER_WIRE_ROW` when `leadingTurnHeader` is present so 16 MiB upper-bound checks stay conservative.
  - In `ConversationProjectionStore.loadOlder` and `loadAllOlder`, after `mergeOlderRows`, clear `rows.leadingTurnHeader` whenever `window[0].rowId <= current.rows.leadingTurnHeader.rowId`.
  - In `buildConversationTurnRenderUnits`, accept optional `leadingTurnHeader` and bind it to any draft unit where `!unit.header && unit.turnId === leadingTurnHeader.turnId` (passed from both `ConversationTimeline.tsx` and `SessionPane.tsx` share-selection rendering). Keep the narrow `isLastTurn && sessionPhase === "running"` fallback when no header is available (old CLI compatibility).
- **Rationale**: Scoping `leadingTurnHeader` to `window[0].turnId` handles both single-turn >60-row windows and cross-turn windows where an older turn sits at the top while a newer turn appends below. Updating it in `apply.ts` prevents settled turns from staying permanently `running`.
- **Alternatives considered**:
  - *Only binding `leadingTurnHeader` to the last render unit*: rejected because starting Turn N+1 while Turn N is still truncated immediately drops Turn N's `usage`/`fileChanges`/`workSegments`.
  - *Expanding `wireTailRows` to include the entire last turn*: rejected because 500+ row turns break bounded snapshot wire budgets and contradict `docs/specs/conversation-tail-window-turn-header.md`.

### Decision 2: Move `entriesWithVisibleContextEdits` into `readPiJsonl` after `activeEntries()`, switch `contextEventsOf` to `getBranch()`
- **Choice**:
  - Change `SessionTreeSource["getBranch"]` in `apps/picode-cli/packages/pi-host/src/session-tree.ts` to return full branch entries (`TreeEntry[]`) and update `contextEventsOf` to serialize `source.getBranch()` instead of `source.buildContextEntries()`.
  - Move `entriesWithVisibleContextEdits` execution into `readPiJsonl` (`apps/picode-cli/packages/pi-host/src/jsonl-history.ts`) **immediately after** `activeEntries(linesOf(content))` has resolved the root-to-leaf active path.
  - Keep `entriesWithVisibleContextEdits` exported from `session-tree.ts` (or re-exported from `jsonl-history.ts`) if tests import it directly, without running it prior to `activeEntries()`.
- **Rationale**: Pi SDK's `buildContextEntries()` intentionally strips all entries prior to `firstKeptEntryId` of the latest compaction and places the compaction entry before kept entries—appropriate for LLM prompts, wrong for user-facing conversation history. Furthermore, `context_edit` entries are real tree nodes whose IDs serve as `parentId` for later entries; stripping them before `activeEntries()` breaks the parent chain and truncates everything above the edit. Running visible `context_edit` folding *after* `activeEntries()` inside `readPiJsonl` simultaneously eliminates the parent-chain break, preserves pre-compaction history on live reload, and makes cold JSONL hydration honor visible `context_edit` trims identically to live reload.
- **Alternatives considered**:
  - *Keeping `entriesWithVisibleContextEdits` in `contextEventsOf` while re-linking `parentId`*: rejected because it still leaves cold JSONL recovery out of sync with live `context_edit` trimming and adds fragile parent-rewiring logic.

### Decision 3: Unified bounded opening autoload + visible `scrollMargin`-aware fallback control (Approach 1)
- **Choice**:
  - Consolidate opening auto-pagination (incomplete leading turn + underfilled viewport) under a single shared page budget per `(sessionId, subscriptionId)` (default 3 pages) so `SessionPane` and `ConversationTimeline` cannot race or double-spend budgets.
  - Trigger underfilled-viewport auto-load only when `canLoadOlder && !loadingOlder && !backgroundScrollLocked && rows.length > 0 && element.scrollHeight <= element.clientHeight + UNDERFILL_EPSILON_PX` (e.g., `16px`), observing `totalSize`, `rowCount`, `canLoadOlder`, `loadingOlder`, and scroll container `ResizeObserver` height changes (catching post-measure height shrink when folded tool blocks settle). Never trigger opening autoload from `scrollTop <= historyPrefetchTriggerPx`.
  - Keep `followingRef.current === true` during automatic opening autoload so the user remains anchored to the latest messages while scrollable history fills in above.
  - Render a lightweight visible "Load older messages" button in a top slot container measured together with `headerSlot` for virtualizer `scrollMargin`, so virtualized row `translateY` coordinates stay exact. The slot renders only while `canLoadOlder && !loadingOlder`: the existing top loading pill already owns the in-flight state and both would overlap at the same edge.
  - On user-initiated load (clicking the top button, or desktop upward `wheel` / `PageUp` / `ArrowUp` when `scrollTop <= 0 && scrollHeight <= clientHeight + UNDERFILL_EPSILON_PX`), explicitly call `commitFollowing(false)` and capture the virtual prepend anchor before calling `onLoadOlder()`, preventing the bottom-anchoring `useLayoutEffect` from snapping the viewport back to the bottom.
- **Rationale**: Covers both desktop and mobile Web (touch devices emit no `wheel` event when `scrollHeight <= clientHeight`). Integrating the fallback button into the measured top `scrollMargin` container prevents 36–44px virtualizer offset drift.
- **Alternatives considered**:
  - *Using `scrollTop <= triggerPx` (2 viewports) for auto-load*: rejected because any normal session < 3 screens tall opened pinned to bottom would eagerly fetch older pages.
  - *Only adding an upward `wheel` handler without a visible button*: rejected because mobile Web / touch devices cannot fire `wheel` when non-scrollable, and users have no discoverable affordance when auto-load hits its 3-page budget.

### Decision 4: Record `guided: true` at actual consumption/persistence boundary and align `workSegments`
- **Choice**:
  - Extend `PiInputIdentity` (`apps/picode-cli/packages/pi-host/src/types.ts` & `pi-input-identity.ts`) with optional `guided?: true` (read only when `input.guided === true`; old JSONL omitting it stays valid).
  - Do **NOT** stamp `guided: true` inside `CommandBridge.admitSend` at submission time. Instead:
    - In `session-factory.ts`: track per-turn user message consumption (`turnHasUserMessage`, reset on `agent_start` and `agent_end`/`agent_settled` when not retrying, and when a `compaction` occurs if needed—specifically reset on `agent_start` since every new turn emits `agent_start`). When a user message is consumed mid-turn (`turnHasUserMessage === true`), attach `guided: true` to its `picodeInput` before `manager.appendMessage` persists it (and on the `message_start` event forwarded to the projector, or derived identically in both).
    - In `PiToV4Projector`: track `turnHasUserInput` per active turn (reset in `startTurn`/`reload`, set in `appendUser`). When `appendUser` runs with `this.turnId !== ""` and `this.turnHasUserInput === true` (or `identity?.guided === true` during an active turn), emit `guided: true` on `userInput` and maintain `turnHeader.workSegments` (initializing segment 0 at `turnHeader.startedAt`, closing the previous open segment at the guided message timestamp, and opening the new segment with `triggerEntityId: row.entityId` and `startedAt`). On `settleTurn`, close the last open work segment (`endedAt`, `activeMs`).
    - In `PiToV4Projector.bindPersistedUserEntry`: when updating a `userInput`'s `entityId` from provisional `row:${rowId}` to the persisted Pi `entryId`, also update any matching `turnHeader.workSegments` entry whose `triggerEntityId === previousEntityId` (and `segmentId` if derived from it) via `row.upserted`.
  - In `jsonl-history.ts`:
    - On `role === "user"`: parse `picodeInput = readPiInputIdentity(message.picodeInput)`. Only stay in the current turn (`!endTurn()`) when `inTurn && picodeInput?.guided === true`; otherwise call `endTurn(); beginTurn(timestamp)`.
    - Always pass `...(timestamp > 0 ? { at: timestamp } : {})` on user `message_start` events and call `noteAt(timestamp)` so `workSegments` durations reconstruct from real JSONL timestamps instead of `Date.now()`.
  - In `packages/ui/src/v4/conversationTurnWorkSegments.ts`: update `splitVisualWorkSegments` so if `current.orderedRows.length === 0 && isUserInputRow(row) && row.guided === true`, `current.triggerRow = row` is still recorded.
- **Rationale**: Tying `guided: true` to actual mid-turn consumption eliminates race conditions where a GUIDE submitted near turn completion or left queued across abort actually starts a new turn. Updating `bindPersistedUserEntry` and `splitVisualWorkSegments` ensures segment durations stay accurate both live and under truncated tail windows.
- **Alternatives considered**:
  - *Option 4b (split GUIDE into its own `turnId` in live and cold)*: rejected because it conflicts with `rows.ts` / `packages/ui/src/v4/SPEC.md` ("guide does not split product turn", cumulative turn counts, whole-turn tool count & `fileChanges`, and produces empty completed turns under `steeringMode: "all"`).

## Risks / Trade-offs

- **[Ultra-long single turn (>240 rows) initial user query scrolled above initial window]** → Mitigation: With contiguous `rows.window` and 3-page opening autoload (up to 240 rows), typical long turns (p90 = 247 rows in prior measurement) either fit or are 1 click / upward scroll away with zero internal holes, and `leadingTurnHeader` preserves full running status, elapsed active duration, usage, and file changes immediately on frame 1.
- **[`rows.leadingTurnHeader` stale state if a future delta path mutates `turnHeader` indirectly]** → Mitigation: All `turnHeader` mutations in both `ProductProjection` and `PiToV4Projector` emit `row.upserted` deltas, which `applyConversationDelta` and `applyConversationDeltaMutable` handle uniformly; golden tests verify `snapshot(W) + deltas ≡ full replay` including `leadingTurnHeader` updates and removal.
- **[`topSlot` button height changing dynamically when `canLoadOlder` flips `true -> false` at the very top]** → Mitigation: Because the button lives in the same `ResizeObserver`-measured container as `headerSlot` (`scrollMargin`), `headerSlotHeight` updates synchronously/via observer; prepend anchoring uses virtual item keys (`turnId`) so the user's current reading turn does not jump when history finishes loading.
- **[Legacy JSONL sessions with pre-change mid-turn GUIDE entries]** → Mitigation: Legacy entries lack `picodeInput.guided`, so `readPiJsonl` falls back cleanly to separate turns with zero data loss or schema breakage.
- **[Dual protocol specs in `docs/specs/` becoming stale]** → Mitigation: Explicitly update `docs/specs/conversation-tail-window-turn-header.md` and `docs/specs/pi-guide-input-delivery.md` before or alongside code changes as tracked in `tasks.md`.

## Migration Plan

- Purely additive wire schema change (`rowsWindowSchema.leadingTurnHeader` optional) and additive JSONL metadata (`picodeInput.guided` optional). No data migration or breaking RPC version bump is required.
- Old clients safely ignore `rows.leadingTurnHeader`; new clients fall back to `isLastTurn && sessionPhase === "running"` when talking to old hosts.
- Rollback is a straightforward revert of the change commits with no persistent format incompatibility.
