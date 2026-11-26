# Proposal: Remove Built-in Goal Mode

## Why

Goal mode currently spans ~40+ files across `pi-host`, `bootstrap`, `contracts`, `core`, `adapters`, `shared`, `services`, and `ui` (`HostedGoalController`, `GoalInputLedger`, `session_target` SQLite table, 4 dedicated V4 commands, legacy `session/goal` RPC, composer submission/restore plumbing, and verification timelines). After evaluating pluginization alternatives, the Goal mode feature itself does not provide enough value to justify either maintaining the host engine or building a replacement `picode-goal` plugin. Removing Goal mode eliminates the last built-in session-mode runtime from the host, leaving session modes exclusively to the native plugin platform (`activePluginMode`).

## What Changes

1. **Remove Goal Runtime & Storage Operations**: Delete `HostedGoalController` and all `goal-*.ts` modules from `@picode/pi-host`; remove Goal RPC/V4 command handlers (`sendGoalCommand`, `pauseGoal`, `resumeGoal`, `clearGoal`, `session/goal`), Goal transcript hydration, and `session_target` runtime read/write helpers across `bootstrap`, `adapters`, `core`, and `contracts`.
2. **Remove Goal Wire Protocol & Service Adapters**: Remove Goal fields from V4 (`command.ts`, `snapshot.ts`, `delta.ts`, `rows.ts`, `input-intent.ts`, `sessions-index.ts`, `core.ts`), legacy `session/goal` protocol definitions, `/goal` slash command help, and `packages/services` Goal adapters and share filters.
3. **Remove Goal UI & E2E Plumbing**: Remove Goal controls, mode switching/exclusivity, summary banners, verification timeline dividers, dedicated `GoalCreate`/`GoalUpdate` renderer, `goalModeEnabled`/`restoredGoalInput` draft fields, and Goal i18n keys (`chat.goal*`, `chat.target.*`, `mode.goal*`) from `packages/ui`. Migrate the non-Goal Subagent activity panel regression test out of `session-pane-goal-browser.mjs` before deleting Goal browser tests.
4. **Preserve Safe Read-Only Historical Compatibility**: Keep SQLite `migrations.ts` history intact so existing databases open cleanly; silently ignore legacy `goal-continuation` / `goal-state` JSONL entries, `goal_verification` legacy parts, and `goalModeEnabled` / `restoredGoalInput` composer drafts; route historical `GoalCreate`/`GoalUpdate` tool rows to the generic Fallback card.
5. **Sync Specs, Docs & Memory**: Update `pi-host/SPEC.md`, `ui/src/v4/SPEC.md`, native plugin specs, remove `plans/goal-mode.md`, and clean stale memory entries.

## Out of Scope

- Creating a replacement `picode-goal` native plugin (explicitly declined).
- Removing `SessionManager.prototype.flush()` or `patches/@earendil-works__pi-coding-agent@1.5.0.patch` (still required by Subagent settlement, bare branch navigation, and `AuthStorage`).
- Altering or dropping historical SQLite migration statements in `migrations.ts`.
- Changing generic plugin session modes (`setPluginSessionMode` / `activePluginMode`) or `compact` command behavior.
