# pi-history-and-guide-projection Specification

## Purpose

Ensures Pi Host history projection preserves full active-branch conversation history across compaction and visible context edits during both live reloads and cold JSONL recovery, and keeps mid-turn GUIDE user inputs and work segments structurally consistent between live streaming and cold replay.

## Requirements

### Requirement: Full active-branch history preservation across compaction reloads
Pi Host timeline reloads triggered by tree navigation, edit, retry, or abandoned-branch summarization SHALL replay the complete active branch from root to current leaf in chronological order, preserving all pre-compaction messages alongside compaction markers.

#### Scenario: Editing or retrying a message in a compacted session preserves pre-compaction history
- **GIVEN** a Pi session has messages before a compaction entry, a compaction entry, and messages after compaction
- **WHEN** the user triggers edit, retry, session-tree resume, or abandoned-branch summary causing the live projector to reload from the active branch
- **THEN** the reloaded projection retains all pre-compaction user/assistant/tool rows before the compaction marker, the compaction marker itself in its chronological position, and the post-compaction active branch rows
- **AND** switching away and re-entering the session continues to expose all pre-compaction history

#### Scenario: Multiple compactions along the active branch remain visible in order
- **GIVEN** an active session branch contains two or more compaction entries separated by conversation turns
- **WHEN** the session is reloaded via active-branch replay or cold-opened from JSONL
- **THEN** all turns and all compaction markers appear in chronological order without reordering compaction markers ahead of retained pre-compaction messages

### Requirement: Parent-chain-safe visible context_edit application in live and cold replay
Visible non-null `context_edit` entries SHALL be applied consistently in both live active-branch reloads and cold JSONL history hydration strictly after active-branch parent-chain resolution, without breaking ancestor traversal.

#### Scenario: Branch containing visible context_edit followed by newer messages does not truncate earlier history
- **GIVEN** an active branch contains earlier messages (including pre-compaction turns), a non-null `context_edit` entry trimming an assistant message at a tool call, and subsequent user/assistant messages whose `parentId` links through the `context_edit` entry
- **WHEN** Pi Host replays the branch either during a live tree reload or on cold JSONL session open
- **THEN** parent-chain resolution preserves every ancestor before the `context_edit` entry
- **AND** the edited assistant message renders with its trimmed visible content in both live reload and cold recovery

#### Scenario: Null replacement context_edit remains hidden from LLM only
- **GIVEN** an active branch contains a `context_edit` entry with `replacement: null` (such as omitting a failed assistant message for error continuation)
- **WHEN** Pi Host replays the branch for timeline projection
- **THEN** the original assistant message remains visible in the conversation timeline and the branch chain remains intact

### Requirement: Consistent GUIDE work-segment projection across live and cold replay
Mid-turn GUIDE user inputs consumed inside an already-running turn SHALL project within the same `turnId` with `guided: true` and corresponding `turnHeader.workSegments` in both live projection and cold JSONL recovery, while inputs that start a new turn SHALL NOT be marked guided.

#### Scenario: Mid-turn GUIDE message matches between live run and cold JSONL reload
- **GIVEN** a running turn has already received its initial user input and produced intermediate assistant/tool activity
- **WHEN** a GUIDE message is consumed mid-turn by Pi SDK and persisted to JSONL
- **THEN** live projection appends the consumed `userInput` row in the same `turnId` with `guided: true`, updates `turnHeader.workSegments` (closing the prior segment and opening the guided segment), and synchronizes `workSegments[].triggerEntityId` when the persisted `entryId` is bound
- **AND** persisting the consumed message records `guided: true` on its `picodeInput` metadata so cold JSONL replay reconstructs the same `turnId`, `guided: true`, timestamps (`at`), and `turnHeader.workSegments`

#### Scenario: GUIDE submitted right as prior turn finishes or consumed after abort starts a new turn
- **GIVEN** a user submits a GUIDE input, but the prior turn finishes during preparation (so SDK starts a brand-new turn via `agent_start`) OR the prior turn aborts before consuming the GUIDE and a subsequent turn consumes it as its first user message
- **WHEN** the message is projected live and persisted to JSONL
- **THEN** the user input is NOT marked `guided: true` in either the live row or persisted `picodeInput` metadata
- **AND** cold JSONL replay places it in its own new turn rather than merging it into the previous completed/aborted turn

#### Scenario: Truncated tail window starting directly on a guided userInput preserves segment identity
- **GIVEN** a turn with multiple work segments exceeds 60 rows such that `rows.window[0]` is a `guided: true` `userInput` row and `rows.leadingTurnHeader` carries `workSegments`
- **WHEN** the UI builds visual work segments for that turn
- **THEN** the leading guided `userInput` is bound as `triggerRow` for its segment so segment duration and status match the corresponding `workSegments` entry by `triggerEntityId` instead of falling back to segment 0

#### Scenario: Legacy JSONL without guided metadata remains readable
- **GIVEN** an existing JSONL file written before this change contains user entries without `picodeInput.guided`
- **WHEN** Pi Host cold-replays that session
- **THEN** the session hydrates without error using existing turn-splitting behavior
