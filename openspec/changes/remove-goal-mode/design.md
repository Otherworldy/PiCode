# Design: Remove Built-in Goal Mode

## Architecture After Removal

```text
User / Composer / Mobile Web
   │
   ├─ sendText / compact / stop / setPluginSessionMode (V4 Command)
   ▼
Bootstrap V4 Command Executor & Server Operations
   │  (no sendGoalCommand / pauseGoal / resumeGoal / clearGoal / session/goal)
   ▼
Pi Host SessionRegistry & CommandBridge
   │  - Session mode authority: activePluginMode only (via NativePluginCapabilityHost)
   │  - Run / queue ownership: standard sendText + compact only
   │  - Legacy context guard: skip historical custom_message(customType="goal-state")
   ▼
Pi AgentSession + JSONL + SQLite (migrations preserved; session_target unused)
   │
   ▼
Projector → V4 Snapshot/Delta (no snapshot.goal, no goalStatus, no goalVerify/goalSet)
   │
   ├─ Desktop Renderer (desktop-continuous)
   └─ Mobile Web (web-remote-replayable)
```

## Key Design Boundaries

### 1. Retained Infrastructure (Must NOT Be Deleted)
- **`SessionManager.prototype.flush()` & `@earendil-works__pi-coding-agent@1.5.0.patch`**: Still used by `apps/picode-cli/packages/pi-host/src/host-capabilities.ts` for Subagent final-state persistence, bare branch navigation, and `AuthStorage` exports/guards. Only remove Goal references in `apps/picode-cli/packages/pi-host/SPEC.md`.
- **SQLite Migration History (`apps/picode-cli/packages/adapters/src/storage/session-store/migrations.ts`)**: Keep historical `session_target` table DDL untouched so existing user databases pass migration checksums and open cleanly. Remove runtime `session-target.ts` reads/writes.
- **V4 `compact` Command**: `goal-compact.ts` currently mixes Goal handlers with `compact` error types (`goal-compact-error.ts`). Preserve `compact.ts` and rename/keep the compact rejection error cleanly.

### 2. Read-Only Compatibility for Existing Sessions & Drafts
- **Legacy JSONL `goal-continuation` & `goal-state` messages**:
  - Display: Both were persisted with `display: false` or as `custom` entries; `jsonl-history.ts` and `projector.ts` skip `display === false` messages, and `conversation-message-projection-policy.ts` retains minimal read-only text detection (`isZCodeGoalContinuationReminderText`) so old session titles/previews never expose `<system-reminder source="goal-continuation">`.
  - Model context: `session-factory.ts` applies a lightweight context filter that omits historical `custom_message` entries with `customType === "goal-state"` so resuming an old session does not inject stale Goal instructions into the LLM.
- **Legacy SQLite `goal_verification` parts**: `transcript-hydration.ts` and legacy readers silently ignore unknown/legacy `goal_verification` timeline parts instead of throwing.
- **Legacy Tool Rows (`GoalCreate` / `GoalUpdate`)**: Removing the dedicated renderer and `toolIdentity.ts` special cases lets existing historical rows render through the standard Fallback tool card.
- **Legacy Composer Drafts**: `composerDraftStore.ts` uses whitelist reconstruction in `parseDraft()`; deleting `goalModeEnabled` and `restoredGoalInput` silently strips those fields from stored drafts without blocking submission.
- **Legacy Conversation Shares**: `decodeConversationShareRows()` already degrades unknown row kinds/markers safely row-by-row.

### 3. Preserving Non-Goal Test Coverage
- `packages/ui/test/session-pane-goal-browser.mjs` currently contains a non-Goal browser regression test covering Subagent background-activity panel visibility and manual-collapse persistence across session switches (`running=1/ended=0` and `running=0/ended=1`).
- Extract that test into a dedicated `packages/ui/test/session-pane-subagent-panel-browser.mjs` (using an ordinary snapshot update instead of `projectGoal()`) before deleting `session-pane-goal-browser*` and `goal-mode-browser*`.

### 4. Dual-End Synchronization (`desktop-continuous` & `web-remote-replayable`)
- Both Desktop and paired Mobile Web consume the same V4 `ConversationSnapshot`, `StatePatch`, and `SessionSummary` schemas from `@picode/shared/picode-protocol-v4`. Removing Goal fields across shared schemas, CLI bootstrap/projector, services, and UI keeps both transports strictly aligned with zero drift.
