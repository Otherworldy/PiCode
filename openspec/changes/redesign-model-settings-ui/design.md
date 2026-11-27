## Context

See proposal.md for the approved mock (designs/model-settings-redesign.html) and the spec delta for behavior. The page already reads `piModelsMutate` for the catalog and `pi/providerAuth` for provider authentication; this change re-composes the UI and adds no new protocol surface.

## Goals / Non-Goals

**Goals:**

- One summary strip, one primary card, one searchable provider list, one OAuth dialog.
- Every existing capability (default model, thinking level, title summary, compaction, provider add/edit/test/delete, OAuth login/logout) stays reachable.
- **Reuse Host routes.** Settings and workspace presentation retain their existing catalog requests and the runtime owns availability.

**Non-Goals:**

- No change to credential ownership, cancellation rules, or protocol schemas.
- No new provider grouping derived from data the Host does not report (for example "unconfigured providers"); the list only shows providers that exist in `models.json` plus the models the runtime makes available.
- No mobile-specific layout work; the existing responsive Settings column is kept.

## Decisions

- **Single owner stays the section.** `PiModelCatalogSection` keeps the catalog view, mutation path, and tab state, and renders the summary strip from that view. Provider authentication keeps a single `usePiProviderAuth` instance inside `PiProviderAuthSection`, which reports provider statuses upward for the OAuth figure; the section never calls `pi/providerAuth` itself.
- **OAuth entry is a trigger, not a section.** `PiProviderAuthSection` renders only an `OAuth 登录` button and its dialog, so the entry sits beside the add-provider action on the provider tab and the dialog owns the guided flow.
- **Guided flow is a dialog state, not a route.** `busy` plus the provider the user started determines the guided view; cancelling or closing during the flow calls the existing `cancel` action, so credential semantics stay with the current view state machine.
- **Searching is a pure helper.** Provider and model filtering live in `modelCatalogFilters.ts` so the filter rules are unit-testable without rendering.
- **Overflow menu reuses `dropdown-menu`.** Row actions become `设为默认` plus a kebab menu to keep row width stable at 320px columns and variable translations.

## State and Event Order

```text
Settings tab          PiModelCatalogSection        PiProviderAuthSection          Host
    |  select providers     |                          |                          |
    |----------------------->|  piModelsMutate(get)     |                          |
    |                        |-----------------------------------------------> (local) |
    |                        |<-----------------------------------------------|
    |                        |  summary counts          |                          |
    |                        |  onProvidersLoaded --->  | list providers           |
    |                        |                          |------------------------> |
    |  press OAuth 登录       |                          |  open dialog             |
    |                        |                          |                          |
    |  press 登录             |                          |  start -> activate       |
    |                        |                          |------------------------> |
    |                        |                          |  prompt/notice events    |
    |                        |                          |<------------------------ |
    |  cancel / close dialog  |                          |  cancel                  |
    |                        |                          |------------------------> |
```

Closing the dialog mid-login only routes to the existing cancel path; late events are already dropped by operation id and workspace checks.

## Risks / Trade-offs

- [OAuth credential count can lag the catalog after login] -> The auth section reloads its provider list and the dialog reports the outcome; the summary refreshes with the next catalog or auth load rather than inventing a count.
- [Overflow menu hides destructive actions] -> Deletion stays in the menu but keeps its existing confirmation-free mutation; a follow-up can add a confirmation when the mutation supports it.
- [Extra dialog for model picking] -> Reuses the same `allModels` list the selects used, so no additional request is introduced.

The provider list and model picker project the same catalog snapshot. `providers` owns stored configuration and `availableModels` owns runtime-only availability. The projection groups by provider and model ID, keeps configured metadata on overlap, and passes the original configuration to edit, test, and delete actions. An OAuth outcome triggers the existing catalog read; replacing that snapshot updates both views without storing OAuth models in `models.json`.

```text
Pi runtime OAuth settlement -> catalog refresh -> one catalog snapshot
                                                 |-> model picker
                                                 `-> provider rows
```

## External Pi credential changes

Settings opens with an availability check. On desktop window focus, visible settings or the active local workspace requests the catalog again through its existing route. The Host coalesces concurrent availability checks per Pi runtime. A failed check leaves the last runtime snapshot in place. The settings view uses the latest read response for both lists, and workspace presentation publishes its catalog through the existing model selection service. Web and remote clients retain their existing read triggers and routes.

```text
Pi CLI -> shared Pi credential store
                      |
Settings get / workspace presentation -> Pi ModelRuntime availability check
                                         |-> settings picker and provider list
                                         `-> workspace presentation and chat picker
```

## Extension warmup, live catalog push, and FIFO bypass

1. **Non-blocking extension provider warmup:** When `listPiCatalog`, `mutatePiCatalog`, or `createProductionPiProviderAuth` runs for a workspace before any session has opened, `pi-host` triggers a single idempotent background `DefaultResourceLoader` pass (excluding disabled extensions via `zcodePluginLoaderExtras`, skipping skills/prompts/themes/context files, and without firing `session_start`) and flushes queued `registerProvider` / `registerNativeProvider` / `registerVirtualModel` registrations onto `productionRuntime`. If a session already loaded extensions for that `(agentDir, cwd)`, warmup is skipped.
2. **Runtime observation & monotonic push:** `pi-host` observes `ModelRuntime` provider/refresh/credential mutations and emits a debounced change callback whenever the registered providers or available models fingerprint changes. The CLI protocol server assigns a strictly increasing `catalogSeq` and sends `pi/modelCatalogChanged` (carrying only non-sensitive model/default metadata) without re-running `refreshPiModelAvailability`.
3. **Host projection & stale guards:** `picodeAgentService` consumes `pi/modelCatalogChanged` (accepting only higher `catalogSeq` per workspace) and guards `readWorkspacePresentation` with a per-workspace monotonic request/change generation so slow concurrent reads cannot overwrite newer pushed or read snapshots. Updating `piModelCatalog` fires `IModelSelectionService.onDidChange`, keeping Desktop chat (`desktop-continuous`) and mobile/replayable clients (`web-remote-replayable`) synchronized.
4. **Transport bypass & UI sync:** `workspace/readPresentation` bypasses both the serial FIFO queue and `lastQueuedMessageStarted` in `transport.ts` so slow session index/load operations do not stall catalog display. `App.tsx` also refreshes on `isWorkspaceVisible` transitions from `false` to `true` (settings -> chat in the same window), and `PiModelCatalogSection` / `PiProviderAuthSection` subscribe to `modelSelectionService.onDidChange` to reflect background updates without reopening settings.

```text
Extension warmup / session_start refresh -> ModelRuntime mutation -> catalog observer (fingerprint + 25ms debounce)
                                                                           |
  workspace/readPresentation (FIFO bypass)                                 v
                     |                                     pi/modelCatalogChanged (catalogSeq)
                     v                                                     |
             picodeAgentService (per-workspace monotonic seq guard) <------+
                     |
                     v
       publishPiModelCatalog -> IModelSelectionService.onDidChange -> Chat Composer & Settings UI
```

## Migration Plan

No data migration. The UI keeps reading and writing the same requests; rollback restores the previous section layout without touching stored settings.