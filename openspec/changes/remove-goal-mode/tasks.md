# Tasks: Remove Built-in Goal Mode

## 1. Shared Protocol, Contracts, Adapters & Core Cleanup
- [x] 1.1 Remove Goal V4 schemas and types from `packages/shared/src/picode-protocol-v4/` (`command.ts`, `command.test.ts`, `snapshot.ts`, `delta.ts`, `rows.ts`, `input-intent.ts`, `sessions-index.ts`, `core.ts`) and legacy `session/goal` + Goal types from `packages/shared/src/picode-protocol/` and `picode-task-types*` / `picode-slash-command-help.ts`, keeping read-only legacy continuation text filtering in `conversation-message-projection-policy.ts`.
- [x] 1.2 Remove Goal runtime modules from `apps/picode-cli/packages/contracts/`, `apps/picode-cli/packages/core/`, and `apps/picode-cli/packages/adapters/` (`session-target.ts` and store methods) while preserving historical `session_target` DDL in `migrations.ts` and tolerant reading of legacy `goal_verification` parts.

## 2. Pi Host Removal
- [x] 2.1 Delete `apps/picode-cli/packages/pi-host/src/goal-*.ts` modules and all Goal unit tests (`goal-*.test.ts`, `projector-goal-availability.test.ts`, `sdk-goal-*.test.ts`).
- [x] 2.2 Remove Goal integration from `session-registry.ts`, `command-bridge.ts`, `projector.ts`, `session-factory.ts`, `types.ts`, `jsonl-history.ts`, `fake-session.ts`, `index.ts`, and `pi-host.test.ts`; add lightweight read-only filtering of legacy `goal-state` custom messages in context projection; keep `SessionManager.flush()` intact.

## 3. Bootstrap Removal
- [x] 3.1 Delete Goal command handlers (`goal-clear.ts`, `goal-compact.ts`), `session-goal.ts` (+ test), `pi-goal-input-recovery.ts` (+ test), and `hosted-goal*` integration tests/fixtures; preserve `compact.ts` and clean up `goal-compact-error.ts`.
- [x] 3.2 Remove Goal references from `executor.ts`, `handlers/*`, `cold-event-merge.ts`, `conversation-topic-publisher.ts`, `event-normalizer.ts`, `product-projection.ts`, `stable-fork-target.ts`, `transcript-hydration.ts` (silently skipping legacy `goal_verification` parts), `pi-session-record.ts`, `server-operations.ts`, `server.ts`, `slash-command-surface.ts`, `session-facade.ts`, `app/types.ts`, and `pi-hosted-contract.test.ts`.

## 4. Services & UI Removal
- [x] 4.1 Remove `goalSession`, Goal stats/verification timeline adapters, `goalStatus` index syncing, and Goal share filters from `packages/services/`.
- [x] 4.2 Delete `goalModeSubmission.ts` (+ test), `conversationGoalSummaryModel.ts`, `ToolCallBlocks/renderers/goal.tsx`, and Goal browser test suites (`goal-mode-browser*`, `session-pane-goal-browser*`, `test:e2e:goal-mode` script); migrate the non-Goal Subagent panel collapse regression test into a dedicated browser test.
- [x] 4.3 Clean Goal state, controls, badges, dividers, tool identity special cases, draft fields (`goalModeEnabled`, `restoredGoalInput` silently stripped with regression test), and i18n keys (`chat.goal*`, `chat.target.*`, `mode.goal*`, etc.) from `packages/ui/`.

## 5. Docs, Memory, Review & Verification
- [x] 5.1 Update `apps/picode-cli/packages/pi-host/SPEC.md`, `packages/ui/src/v4/SPEC.md`, `docs/specs/picode-native-plugin-session-{capsule,selection}.md`, `plans/picode-native-plugin-capabilities-v1.md`, delete `plans/goal-mode.md`, and clean `.pi/memory/goal-mode-plan.md` / `MEMORY.md` / `picode-plugin-platform-direction.md`.
- [x] 5.2 Run full validation: `openspec validate remove-goal-mode --strict`, `pnpm typecheck`, `pnpm architecture:check`, `pnpm lint`, `pnpm verify:pre-push`, CLI & Desktop/Web builds, unit tests, migrated browser test, and `zcode.cjs` smoke test.
- [x] 5.3 Run independent `reviewer` check, fix any findings, and split into clean atomic commits.
