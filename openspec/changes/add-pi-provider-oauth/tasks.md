# Tasks

## 1. Pi Host Authentication Adapter

- [x] 1.1 Implement and test a Host adapter over the verified Pi 1.5.x runtime API for provider/method discovery, safe configured status, OAuth login and logout, and supported prompt/event variants. Verify stored OAuth is distinguished from API-key access, OAuth controls preserve an existing stored API key, and outputs exclude credentials and raw SDK errors.
- [x] 1.2 Add Host-owned login state with prompt correlation, prompt-only abort, whole-operation cancellation, and cleanup on success, failure, cancellation, and Host shutdown. Test cancellation before the first prompt and on both sides of the credential mutation boundary, including a committed write whose availability synchronization fails. Verify same-provider login/logout exclusion holds until settlement.

## 2. Workspace-Scoped Protocol

- [x] 2.1 Define strict schemas for start acknowledgement with an operation ID, credential status, prompts, prompt dismissal, events, answers, outcomes, and cancellation. Verify malformed payloads fail validation.
- [x] 2.2 Route Pi auth interactions using the initiating local attachment, resolved workspace identity, operation ID, and prompt request ID. Verify the caller receives the operation ID before interactions, and responses from the wrong attachment or workspace, duplicate responses, and late responses cannot settle a prompt. Verify disconnect aborts the operation and clears pending state.
- [x] 2.3 Connect the protocol route to the local Pi Host. Verify credentials stay in Pi's store and auth interaction payloads, prompt answers, and raw SDK errors are excluded from protocol traces, logs, telemetry, and persisted UI state.

## 3. Desktop Settings Workflow

- [x] 3.1 Add Desktop Settings controls to list methods and status, start OAuth login, answer text/secret/select/manual-code prompts, show info/auth-url/device-code/progress events, cancel, and log out. Verify the empty state, prompt dismissal, and success, cancellation, and failure in focused tests.
- [x] 3.2 Bind Settings actions and results to the initiating local attachment and workspace. Verify closing Settings or switching targets cancels the original operation, including close before start acknowledgement, and late events cannot update the next view. Add a Desktop E2E scenario covering login from Settings and cancellation or dismissal.

## 4. Integration Verification

- [x] 4.1 Verify an eligible model becomes selectable after login and can run requests through Pi. Cover successful refresh, a sign-in path on missing auth or refresh failure, preservation of account OAuth and unrelated providers, and continued access through any applicable `models.json` or environment API key after OAuth logout.
- [x] 4.2 Run affected package tests, the Desktop E2E scenario, `pnpm typecheck`, `pnpm lint`, and `pnpm architecture:check --changed`. Resolve regressions introduced by this change.

## 5. Bundled Pi OAuth Runtime

- [x] 5.1 Register the bundled Pi SDK OAuth loaders before creating the built-in ModelRuntime, keep the separately loaded global SDK path unchanged, and add a CommonJS bundle regression test proving a provider flow reaches its first prompt.
