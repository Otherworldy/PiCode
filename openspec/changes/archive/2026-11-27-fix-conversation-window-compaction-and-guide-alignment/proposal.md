# Proposal

## Why

Two session-reentry history loss bugs share a broken contract between PiCode's V4 conversation tail window, Pi Host history replay, and UI history pagination:

1. **Content disappears between user and GUIDE (steering) messages after switching sessions and returning**: When a running turn exceeds the 60-row wire tail window (`snapshotTailWindowRows`), `wireTailRows` / `includeLeadingTurnAnchors` prepends every earlier `turnHeader` and `userInput` of the last turn directly into `rows.window`. This removes all intermediate reasoning, tool calls, and assistant responses between the first user input and the mid-turn GUIDE message (or before a trailing compact marker), and sets `window[0].rowId` to the turn start so `hasOlderRows` becomes false or `loadOlder` permanently skips the internal gap.
2. **Pre-compaction messages intermittently become unreachable after re-entering a compacted session**: First, `pi-host`'s `contextEventsOf` rebuilds UI projections from Pi SDK's compaction-pruned `buildContextEntries()` instead of the full active branch (`getBranch()`), wiping all pre-compaction rows from the live projector whenever edit, retry, tree navigation, or branch summary runs on a compacted session (while also exposing a parent-chain break when `context_edit` entries are stripped before `activeEntries`). Second, when a re-entered session's tail window renders shorter than the viewport height (common right after compaction or when tool blocks fold), `ConversationTimeline` only triggers `loadOlder` on `scroll` events, leaving users with no scrollbar and no way to fetch older pre-compaction history.

Additionally, live Pi Host projection (`PiToV4Projector`) keeps mid-turn GUIDE inputs in the same turn without setting `guided: true` or `workSegments`, whereas cold JSONL replay (`readPiJsonl`) splits every user message into a new turn, causing inconsistent turn structure before and after restart.

## What Changes

- **Strictly contiguous wire tail window with out-of-band `leadingTurnHeader` (Option A)**:
  - Keep `ConversationSnapshot.rows.window` strictly contiguous (`visibleRows.slice(-limit)`) so internal row holes never occur and `rows/range` cursor pagination (`beforeRowId = window[0].rowId`) is always lossless.
  - Add an optional additive field `rows.leadingTurnHeader` to `rowsWindowSchema` carrying the out-of-window `turnHeader` for `window[0].turnId` when the leading visible turn is truncated by the tail window.
  - Keep `rows.leadingTurnHeader` live-synchronized in delta reducers (`row.upserted`, `row.removed`), hydration payload estimation (`tryBatchHydration`), and `loadOlder`/`loadAllOlder` merges; inject it in `buildConversationTurnRenderUnits` for any unit matching `turnId` without a header row.
  - Update `docs/specs/conversation-tail-window-turn-header.md` and `docs/specs/pi-guide-input-delivery.md` (Acceptance Scenario 2) to align with the contiguous window + out-of-band header contract.
- **Preserve full active-branch history across compaction and visible `context_edit`**:
  - Switch `contextEventsOf` in `pi-host` from `buildContextEntries()` to `getBranch()` so edit, retry, tree navigation, and branch summary never drop pre-compaction history or reorder compaction markers.
  - Move visible `context_edit` application inside `readPiJsonl` strictly after `activeEntries()` resolves the active branch, preventing broken `parentId` chains and unifying live reload and cold JSONL recovery behavior.
- **Underfilled-viewport bounded auto-load and visible fallback trigger (Approach 1)**:
  - Unify incomplete-leading-turn and underfilled-viewport auto-pagination under a single bounded page budget so a session with `hasOlderRows === true` and no vertical scroll headroom automatically loads older pages while preserving bottom-follow on initial open.
  - Provide a visible lightweight "Load older messages" fallback control (participating in virtualizer `scrollMargin` measurement) and upward-wheel handling at the top of an underfilled viewport, explicitly detaching `following` on user-initiated loads so newly prepended history is never snapped back to the bottom.
- **Align live and cold GUIDE projection (`guided: true` + `workSegments`)**:
  - Mark mid-turn consumed user inputs as `guided: true` and project `turnHeader.workSegments` in `PiToV4Projector` only at the actual consumption boundary (a running turn that already has a user input), persisting `guided: true` on `picodeInput` at write time only when actually consumed mid-turn (never statically at submission time).
  - Update `readPiJsonl` to keep persisted `picodeInput.guided === true` entries within the active turn and forward `at: timestamp` on user `message_start` events so cold replay produces matching `turnId`, `guided`, and `workSegments`.
  - Keep `turnHeader.workSegments[].triggerEntityId` synchronized in `bindPersistedUserEntry` and ensure `splitVisualWorkSegments` preserves `triggerRow` when a truncated tail window starts directly on a `guided: true` user row.

## Capabilities

### New Capabilities
- `conversation-history-window`: Strictly contiguous V4 conversation tail window, out-of-band `leadingTurnHeader` synchronization, and underfilled-viewport bounded auto-loading with manual fallback pagination across desktop continuous and mobile replayable clients.
- `pi-history-and-guide-projection`: Full active-branch history preservation across compaction and `context_edit` replays, plus consistent live and cold-replay GUIDE work-segment projection in Pi Host.

### Modified Capabilities
<!-- No existing specs under openspec/specs/. Related repository specs under docs/specs/ will be updated during implementation. -->

## Impact

- **Shared V4 Protocol** (`packages/shared/src/picode-protocol-v4/`): `snapshot.ts` (`rowsWindowSchema` additive `leadingTurnHeader`), `apply.ts` (immutable and mutable delta reducers), and protocol golden/round-trip tests.
- **CLI Bootstrap / V4 Publisher** (`apps/picode-cli/packages/bootstrap/src/picode-protocol-v4/`): `projection-rows.ts` (`wireTailRows` contiguous slice + leading turn header extraction), `conversation-topic-publisher.ts` (wire snapshot assembly and `tryBatchHydration` size upper bound), and wire tests.
- **Pi Host** (`apps/picode-cli/packages/pi-host/src/`): `session-tree.ts`, `jsonl-history.ts`, `session-factory.ts`, `pi-input-identity.ts`, `projector.ts`, `types.ts`, and corresponding unit/SDK tests.
- **Shared UI V4 Timeline** (`packages/ui/src/v4/` & `packages/ui/src/i18n/`): `conversationProjectionStore.ts`, `conversationTurnRenderUnits.ts`, `conversationTurnWorkSegments.ts`, `ConversationTimeline.tsx`, `SessionPane.tsx`, `timelineScrollAnchor.ts`, locale strings, and unit/DOM/E2E tests.
- **Repository Product Specs** (`docs/specs/`): `docs/specs/conversation-tail-window-turn-header.md` and `docs/specs/pi-guide-input-delivery.md`.
