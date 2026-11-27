# Tasks

## 1. Page Composition

- [x] 1.1 Add the catalog summary strip to `PiModelCatalogSection` using the existing catalog view, and report Pi provider authentication figures from `PiProviderAuthSection` without a second `pi/providerAuth` call. Verify the summary omits figures it cannot know.
- [x] 1.2 Rebuild the provider tab: search field, add-provider action, rows with name/API/default chip/models, `设为默认` plus an overflow menu for edit, connection test, and delete. Verify search filtering and the empty-result state.
- [x] 1.3 Rebuild the default model tab: primary card with provider, model, API, context window, inline thinking-level control, and a model picker dialog with search; move title summary and compaction into one secondary card. Verify no-model, picker selection, and inline thought change.

## 2. OAuth Dialog

- [x] 2.1 Turn `PiProviderAuthSection` into a trigger button plus dialog: list only OAuth-capable providers with search, disable providers that store an API key, and keep status text for each provider.
- [x] 2.2 Add the guided authorization view driven by the existing view state: provider name, authorization link or device code, prompt form, progress, cancel, and return to the list on settlement. Verify cancel and close during a login keep the previous credential.

## 3. Verification

- [x] 3.1 Add unit coverage for the filtering helper and update the Desktop E2E fixture/script for the new entry point, dialog, and provider rows.
- [x] 3.2 Run affected package tests, `pnpm typecheck`, `pnpm lint`, and `pnpm architecture:check --changed`. Resolve regressions introduced by this change.
- [x] 3.3 Project configured providers and runtime-available models into both the model picker and searchable provider list, preserve configuration-only CRUD, and cover OAuth login/logout visibility in Desktop E2E.
- [x] 3.4 Recheck registered provider availability on catalog reads, refresh Desktop views on window focus, and cover external OAuth login/logout and failure recovery.
- [x] 3.5 Warm extension providers in the background, push monotonic `pi/modelCatalogChanged` notifications from runtime changes, bypass FIFO for `workspace/readPresentation`, and sync Settings and Chat UI without switching sessions.