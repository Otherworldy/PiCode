# Spec Delta

## Purpose

Delivers workspace memory as an optional, standalone PiCode native plugin (`picode-memory`) managing `<workspace>/.pi/memory/` Markdown files with layered User/Workspace configuration, legacy config import, enhanced workspace and session UI, automatic and manual session extraction, and preview-confirmed workspace consolidation.

## ADDED Requirements

### Requirement: Plugin uses standard workspace memory Markdown layout without legacy global migration
`picode-memory` SHALL store workspace memories in `<workspace>/.pi/memory/` with `MEMORY.md` as the index file and one Markdown file per memory using normalized frontmatter (`name`, `description`, `category`, `type`, `source`, `confirmed`, `lastConfirmed`, `expires`). It SHALL reconcile dead links and orphan files, prune expired items, and SHALL NOT perform legacy global directory migration.

#### Scenario: Existing .pi/memory directory works seamlessly upon installing picode-memory
- **GIVEN** a workspace already contains `.pi/memory/MEMORY.md` and memory item Markdown files
- **WHEN** the user installs and authorizes `picode-memory` and enables memory for the workspace
- **THEN** the plugin lists, edits, reconciles, and injects the existing memory files without altering their directory location or requiring data migration

### Requirement: Layered plugin configuration supports User default switch and Workspace override
`picode-memory` SHALL declare non-sensitive `userConfig` fields (`enabled` default `false`, `autoExtract` default `true`, `extractModel` default empty, and `expiryDays` default `90`) so users can change global defaults in User settings and override them per project in Workspace settings.

#### Scenario: Changing global default enables memory across workspaces without workspace overrides
- **GIVEN** the user sets `enabled = true` in User-level settings for `picode-memory`
- **WHEN** the user opens a workspace that has no workspace override for `enabled`
- **THEN** `picode-memory` treats memory as enabled for that workspace while still allowing another workspace to explicitly override `enabled = false`

### Requirement: One-time legacy configuration import uses an irreversible sentinel
On first read of a workspace with no stored workspace overrides and no prior import sentinel, `picode-memory` SHALL read `.pi/picode.json` (and legacy `.pi/zcode.json`) `features.memory*` once via path-scoped read, write imported values into the workspace config layer, and persist an irreversible sentinel in plugin private storage without writing back to `.pi/picode.json`.

#### Scenario: Disabling memory after one-time legacy import does not re-import legacy config
- **GIVEN** a workspace contains `.pi/picode.json` with `features.memory = true`
- **AND** `picode-memory` already imported that setting once and recorded its import sentinel
- **WHEN** the user later disables memory or clears the workspace override
- **THEN** subsequent reads do not re-import `features.memory = true` from `.pi/picode.json`

### Requirement: Workspace memory side pane manages files and settings without an active session
`picode-memory` SHALL contribute a workspace-scoped `workspace.sidePane.tab` page (strict zero-inline CSP, zh-CN and en-US localized) reachable from `workspace.menu` and `app.commandPalette`. The pane SHALL work without an active session and provide search, category filtering, expiry/update indicators, Markdown preview/edit/create/delete, workspace configuration controls with a dynamic model selector from `app.models.read`, and a clear unsupported notice on remote workspaces.

#### Scenario: Opening memory management from workspace menu works with zero active sessions
- **GIVEN** a local workspace has no active Pi session
- **WHEN** the user triggers the plugin action in `workspace.menu` or `app.commandPalette`
- **THEN** the host opens the `picode-memory` side pane, lists `.pi/memory/` items, allows creating/editing/deleting memories, and allows updating workspace config and extraction model

#### Scenario: Remote workspace displays unsupported notice cleanly
- **GIVEN** the active workspace is a remote SSH workspace
- **WHEN** the user opens the `picode-memory` side pane
- **THEN** the pane displays a localized unsupported notice and disables local file mutations without crashing

### Requirement: Session capsule surfaces show memory activity and navigate to the memory pane
`picode-memory` SHALL contribute `session.capsule.section` (clickable in expanded capsule) and `session.capsule.badge` (compact badge when collapsed) to indicate background memory updates or active extraction/consolidation, and SHALL broadcast workspace invalidation signals after memory mutations so Desktop and paired Mobile Web panes refresh automatically.

#### Scenario: Session capsule reflects background memory updates and opens the memory pane
- **GIVEN** an active session completes background extraction that writes or updates memory items
- **WHEN** the extension publishes updated session memory status and broadcasts a workspace invalidation signal
- **THEN** the expanded `session.capsule.section` displays the update summary and opens the memory pane when clicked, the collapsed `session.capsule.badge` reflects the indicator, and any open memory pane on Desktop or paired Mobile Web refreshes its file list

### Requirement: Session Pi extension injects MEMORY.md and normalizes direct writes
While memory is enabled for the active local workspace, `picode-memory`'s `piExtension` SHALL inject `MEMORY.md` (with line and character truncation guards) into a named section in `event.systemPromptOptions.sections` during `before_agent_start`, and SHALL normalize frontmatter and reconcile `MEMORY.md` after successful `write` or `edit` tool calls targeting `.pi/memory/`.

#### Scenario: Toggling memory off stops prompt injection on the next turn without restarting session
- **GIVEN** an active session injected `MEMORY.md` on turn 1
- **WHEN** the user disables memory for that workspace before turn 2
- **THEN** the extension removes its named prompt section on turn 2 without restarting the session

### Requirement: Session Pi extension runs gated background extraction with persisted cursor
While memory and auto-extraction are enabled, `picode-memory`'s `piExtension` SHALL run background extraction via `pi.gui.completeModel` after `agent_end` when the 3-turn or 10-minute gate is satisfied (skipping turns with direct memory writes or trivial input), SHALL persist the extraction cursor in session history via `pi.appendEntry`, and SHALL prune expired memories on `session_shutdown`.

#### Scenario: Extraction cursor survives session reopen without duplicating extracted turns
- **GIVEN** background extraction processed turns 1–4 and recorded its cursor entry in session history
- **WHEN** the session is reopened later and turn 5 completes
- **THEN** extraction reads only turns after the persisted cursor and does not re-extract turns 1–4

### Requirement: Users can trigger immediate extraction from an active session
`picode-memory` SHALL register an active-session `/memory` slash command and a panel action allowing the user to extract memories immediately from the active session, bypassing the 3-turn / 10-minute automatic gate while respecting the persisted extraction cursor.

#### Scenario: Running /memory extracts new turns immediately
- **GIVEN** an active local session completed 1 substantive turn since the last extraction
- **WHEN** the user invokes `/memory` or clicks the immediate extraction button
- **THEN** the extension runs extraction immediately without waiting for 3 turns or 10 minutes and updates the persisted cursor upon success

### Requirement: Workspace Consolidation requires structured preview and explicit confirmation before disk writes
`picode-memory` SHALL provide workspace-level Consolidation runnable without an active session via the cancellable async job protocol. Consolidation SHALL reconcile index anomalies, identify expired items, call `app.models.complete` to propose deduplication or merges, and MUST return a structured add/update/delete preview with per-file `expectedSha256` / `expectedMissing` tokens without modifying disk until the user explicitly confirms.

#### Scenario: Consolidation previews proposed changes and writes only after user confirmation
- **GIVEN** a workspace has duplicate and expired memory files under `.pi/memory/`
- **WHEN** the user starts Consolidation from the memory panel
- **THEN** the plugin returns a structured preview listing proposed additions, updates, and deletions without modifying disk files
- **AND** when the user clicks Confirm, the plugin applies the batch atomically with optimistic hash preconditions and refreshes the memory list

#### Scenario: Concurrent disk edit between preview and confirmation rejects stale apply
- **GIVEN** the user generated a Consolidation preview for `.pi/memory/`
- **AND** a memory file in that preview was modified on disk before the user confirmed
- **WHEN** the user clicks Confirm
- **THEN** the host rejects the batch apply due to SHA-256 mismatch, leaves disk files untouched, and the UI prompts the user to re-run Consolidation preview

#### Scenario: User cancels an in-flight Consolidation preview
- **WHEN** the user clicks Cancel while Consolidation is waiting on the model
- **THEN** the plugin cancels the async job, aborts the in-flight model completion, and makes no disk changes
