# conversation-history-window Specification

## Purpose

Guarantees that V4 conversation snapshots deliver a strictly contiguous row tail window with out-of-band leading turn metadata and lossless cursor pagination, ensuring users on both desktop continuous and mobile replayable clients can always view and load earlier conversation history even when turns are long or the initial viewport is underfilled.

## Requirements

### Requirement: Strictly contiguous wire tail window
The V4 conversation snapshot wire projection SHALL always emit a strictly contiguous suffix of visible rows (`rows.window`) up to the configured tail window limit, without inserting non-adjacent earlier rows into `rows.window`.

#### Scenario: Long turn with mid-turn GUIDE message re-entered via snapshot
- **GIVEN** a conversation turn exceeding 60 visible rows contains an initial user message, intermediate tool/reasoning/assistant rows, a mid-turn GUIDE user message, and subsequent rows
- **WHEN** a client subscribes or resyncs and receives a wire snapshot frame under either `desktop-continuous` or `web-remote-replayable`
- **THEN** `rows.window` contains only the contiguous trailing slice of visible rows up to the tail window limit, with no missing row IDs between `rows.window[0].rowId` and the last row
- **AND** `rows.firstRowId` remains the first visible row ID of the full active branch so older rows before `rows.window[0].rowId` remain continuously loadable via `rows/range`

#### Scenario: Long turn followed by compaction marker re-entered via snapshot
- **GIVEN** a long turn exceeds 60 visible rows and ends with a compaction timeline marker
- **WHEN** a client receives a wire snapshot frame
- **THEN** `rows.window` preserves contiguous trailing rows without jumping `rows.window[0]` back to the turn header and dropping intermediate work rows
- **AND** paginating upward with `beforeRowId = rows.window[0].rowId` recovers all preceding work rows and pre-compaction turns without gaps

### Requirement: Out-of-band leadingTurnHeader synchronization
When the leading row of a wire snapshot (`rows.window[0]`) belongs to a turn whose `turnHeader` row lies before `rows.window[0]`, the snapshot SHALL expose that `turnHeader` via an optional additive `rows.leadingTurnHeader` field and keep it synchronized across live deltas, truncations, and older-row merges.

#### Scenario: Running long turn updates leadingTurnHeader on live deltas and settlement
- **GIVEN** a client receives a wire snapshot for an active turn exceeding 60 rows where `rows.leadingTurnHeader` holds the turn's running `turnHeader`
- **WHEN** subsequent live delta frames emit `row.upserted` updates targeting that `turnHeader`'s `rowId` (such as usage updates, file-change updates, or final settlement to `completedSuccess`/`completedInterrupted`/`failed`)
- **THEN** the client updates `rows.leadingTurnHeader` in place so running state, duration, usage, and file changes reflect the authoritative settled header instead of staying stuck in `running`

#### Scenario: New turn starts while previous turn remains truncated at window start
- **GIVEN** a client holds a snapshot whose leading truncated turn uses `rows.leadingTurnHeader`
- **WHEN** a new turn starts and appends rows to `rows.window` so the truncated turn is no longer the last render unit
- **THEN** the client continues associating `rows.leadingTurnHeader` with the render unit matching `leadingTurnHeader.turnId` until that turn's real `turnHeader` row is loaded into `rows.window`

#### Scenario: Older-row merge or branch truncation clears obsolete leadingTurnHeader
- **GIVEN** a client snapshot contains `rows.leadingTurnHeader` with `rowId = H`
- **WHEN** `loadOlder` or `loadAllOlder` prepends rows such that `rows.window[0].rowId <= H`, OR a `row.removed` delta arrives with `fromRowId <= H`
- **THEN** `rows.leadingTurnHeader` is cleared so no duplicate or stale out-of-window header remains

#### Scenario: Hydration payload budget accounts for leadingTurnHeader
- **GIVEN** a publisher performs batch hydration replay on a session whose trailing window omits the leading turn's `turnHeader`
- **WHEN** the publisher tracks wire row visibility and payload upper bounds against the 16 MiB logical frame limit
- **THEN** upserts targeting `leadingTurnHeader.rowId` and its action budget are included in the conservative upper-bound calculation

#### Scenario: Backward compatibility with older clients and older hosts
- **GIVEN** a newer host sends `rows.leadingTurnHeader` to an older client, OR an older host omits `rows.leadingTurnHeader` for a newer client
- **WHEN** the wire snapshot is parsed and rendered
- **THEN** the snapshot parses without schema rejection in both directions
- **AND** a newer client without `rows.leadingTurnHeader` retains the narrow `isLastTurn && sessionPhase === "running"` fallback for running-row visibility

### Requirement: Underfilled-viewport bounded auto-loading and fallback pagination
When older history exists (`hasOlderRows` is true), the conversation timeline SHALL ensure users can always reach earlier messages even if the initially rendered tail window does not overflow the viewport height, using a single bounded automatic page budget plus a visible manual fallback trigger.

#### Scenario: Re-entering a compacted session whose tail renders shorter than the viewport
- **GIVEN** a session has pre-compaction history (`hasOlderRows === true`) and its initial tail window (for example, folded tool blocks plus a compaction marker) renders with `scrollHeight <= clientHeight`
- **WHEN** the timeline finishes measuring initial layout and item heights
- **THEN** the timeline automatically fetches older history pages under a single unified page budget (shared with incomplete-leading-turn autoloading) until either the container becomes vertically scrollable, the budget is reached, or `firstRowId` is reached
- **AND** initial bottom-following remains pinned to the latest content during automatic opening autoload

#### Scenario: Budget exhausted while viewport remains underfilled or user manually triggers load
- **GIVEN** automatic opening pagination has reached its page budget (or has not yet loaded all history) and `hasOlderRows === true`
- **WHEN** the user sees the top of the timeline on desktop or mobile Web
- **THEN** a lightweight visible "Load older messages" action is rendered at the top of the timeline without shifting virtualized item positions (its height is included in virtualizer `scrollMargin` measurement)
- **AND** clicking that action (or scrolling upward at `scrollTop === 0` when underfilled on desktop) explicitly detaches bottom-following before fetching older rows so newly prepended history stays visible instead of snapping back to the bottom

#### Scenario: Normal tall session opened at bottom does not over-fetch
- **GIVEN** a multi-turn session with `hasOlderRows === true` whose initial tail window already overflows the viewport (`scrollHeight > clientHeight`) and whose leading turn already has a `turnHeader`
- **WHEN** the user opens the session pinned to the bottom
- **THEN** underfilled-viewport auto-loading does NOT fire until the user actually scrolls upward into the prefetch zone
