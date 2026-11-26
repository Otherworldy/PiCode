# Specification: Remove Built-in Goal Mode

## ADDED Requirements

### Requirement: Complete Removal of Goal Mode Feature Surface
The host, protocol, services, and UI MUST NOT expose a built-in Goal mode, Goal lifecycle commands, Goal slash command, or Goal composer/status UI.

#### Scenario: Composer and slash command surface contain no Goal mode
- **WHEN** a user opens the composer mode switcher or slash command autocomplete in Desktop or Mobile Web
- **THEN** no built-in Goal mode option or `/goal` slash command is presented
- **AND** session modes come exclusively from installed native plugins (`activePluginMode`)

#### Scenario: Goal protocol commands and RPC methods are absent
- **WHEN** inspecting V4 command schemas (`@picode/shared/picode-protocol-v4`) and legacy protocol methods (`@picode/shared/picode-protocol`)
- **THEN** `sendGoalCommand`, `pauseGoal`, `resumeGoal`, `clearGoal`, and `session/goal` are not defined or accepted
- **AND** V4 `ConversationSnapshot`, `StatePatch`, `SessionSummary`, `ConversationRow`, and `InputIntent` contain no Goal-specific fields or markers
- **AND** `compact` remains supported without regression

#### Scenario: Mode exclusivity no longer depends on Goal
- **WHEN** a user or plugin switches `activePluginMode` via `setPluginSessionMode`
- **THEN** the host validates only plugin mode registry rules and CAS revision
- **AND** no Goal state or Goal queue guard blocks mode transitions

### Requirement: Read-Only Compatibility for Historical Goal Artifacts
Removing Goal mode MUST NOT crash or corrupt existing user databases, historical sessions, or locally stored composer drafts created before removal.

#### Scenario: Opening an existing SQLite database containing legacy `session_target` table
- **WHEN** the CLI initializes against a SQLite database created by an earlier version with a `session_target` table and historical migrations
- **THEN** database initialization succeeds cleanly without migration mismatch or runtime SQL errors

#### Scenario: Opening and continuing a historical session with legacy Goal JSONL entries
- **WHEN** a user opens an older session containing `goal-continuation` or `goal-state` entries or legacy `goal_verification` timeline parts
- **THEN** hydration succeeds without error
- **AND** hidden `goal-continuation` reminders are not rendered as visible user bubbles or used as session titles
- **AND** legacy `goal-state` custom messages are excluded from subsequent LLM context projections

#### Scenario: Rendering historical `GoalCreate` / `GoalUpdate` tool rows
- **WHEN** a historical session contains persisted `GoalCreate` or `GoalUpdate` tool calls
- **THEN** the UI renders them cleanly through the generic Fallback tool card

#### Scenario: Reading legacy composer drafts with `goalModeEnabled` or `restoredGoalInput`
- **WHEN** `composerDraftStore` deserializes a persisted draft containing deprecated `goalModeEnabled` or `restoredGoalInput` keys
- **THEN** those deprecated keys are silently stripped and the remaining draft text/attachments load normally

### Requirement: Preservation of Shared Infrastructure and Non-Goal Regression Coverage
Removing Goal mode MUST preserve non-Goal infrastructure and test coverage previously colocated with Goal code.

#### Scenario: Subagent settlement flush remains intact
- **WHEN** `pi-host` flushes a Subagent settlement custom entry on early cancellation
- **THEN** `SessionManager.prototype.flush()` and the Pi SDK patch remain present and functional

#### Scenario: Subagent panel browser regression remains covered
- **WHEN** Goal browser E2E scripts are removed from `packages/ui/test`
- **THEN** the Subagent background-activity panel collapse/session-switch browser regression continues to run in a dedicated non-Goal browser test
