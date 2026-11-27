# Design

## Context

See `proposal.md` for motivation and scope. This design grounds the implementation in current PiCode runtime constraints discovered directly in checked-out source:

1. **Workspace UI runner already works without an active session**, via `PluginPaneHost` → `guiBridge` → `native-plugin-gui.ts` → `ensureGuiWorkspaceRunner`. However, current hard limits break multi-file LLM workflows:
   - `nativePluginAttachment.ts` enforces `NATIVE_PLUGIN_REQUEST_TIMEOUT_MS = 15_000`.
   - `native-plugin-ui-runner-types.ts` sets `callTimeoutMs = 30_000` and `idleStopMs = 0` (runner stops immediately after a call settles).
   - `runner-wire.ts` caps each call at `maxHostReadsPerCall = 16` and `maxHostWritesPerCall = 8`.
2. **Layered config vs private storage are separate in `PluginSettingsOwner`**:
   - Settings UI uses `PluginSettingsOwner.read/write` (manifest `userConfig` schema, User default + Workspace override).
   - `native-plugin-runtime-runner.ts` wires `plugin.settings.read/write` exclusively to `readPrivateStorage/writePrivateStorage` (`settings-private/`) and instantiates the owner without `persistence` or `schema`.
   - `PluginGuiSessionHandle` (`pi.gui`) does not yet expose plugin config reading.
3. **Capability scoping & constraints**:
   - `plugin-sdk/src/native-ui/parse.ts` currently parses `capabilities` as `string[]` and rejects `capability.scope !== entry.scope` (which blocks `workspace` contributions from declaring `app.models.read`).
   - `capability-grants.ts` stores `{ id, version, scope, workspaceKey, grantedAt }` without constraint parameters.
   - `workspace.files.read` does not filter dotfiles; combining unrestricted read with `app.models.complete` would create a workspace secret exfiltration path.
4. **Pi SDK system prompt delivery**:
   - `AgentSession._installAgentForcedPromptProjection()` folds all `role: "system"` messages into a single head system message only when `forceSystemPrompt` is set; mutating `sections` emits mid-conversation system delta messages that providers such as lens/deepseek drop.
   - `inlineExtensions` execute after disk/package `piExtensions` (`resource-loader.js`), making the tail of `inlineExtensions` the exact deterministic coalescing point.
5. **Dual-client & surface routing**:
   - `guiBridge.ts` filters GUI events by `config.sessionId ? eventSessionId === config.sessionId : !eventSessionId`, so session-scoped `publishState` events do not reach `workspace`-scoped panels (`sessionId === undefined`).
   - `app.dialog` currently renders as a `100vw × 100dvh` sheet (`PluginGlobalDialogHost`), whereas `workspace.sidePane.tab` already docks on desktop and adapts to a sheet on `<768px` / mobile.

## Goals / Non-Goals

**Goals:**
- Keep `.pi/memory/` on disk as the single authoritative source of truth for memory contents; never cache duplicate memory bodies in Host memory or UI stores.
- Keep `PluginSettingsOwner` as the single authoritative owner for layered `userConfig` values (`User` default + `Workspace` override).
- Keep all four new host primitives strictly generic and reusable by any third-party native plugin, with zero `picode-memory` hardcoding in host code.
- Guarantee safe concurrency, strict path/symlink containment, bounded token/rate budgets, and identical authoritative semantics across Electron Desktop (`desktop-continuous`) and paired Mobile Web (`web-remote-replayable`).

**Non-Goals:**
- Do not support remote SSH workspaces for `picode-memory` (remote native plugin `piExtensions` remain out of scope; remote workspaces display a clean unsupported notice).
- Do not preserve legacy global memory directory migration (`migrateLegacyWorkspaceMemory`).
- Do not modify `PluginGlobalDialogHost` into a desktop centered modal; converge memory management onto `workspace.sidePane.tab`.
- Do not allow plugins to write User-layer global settings or read `sensitive: true` credential fields.

## Architecture, State Ownership & Event Order

### Single Owners

| State | Single Owner | Writers / Readers |
| --- | --- | --- |
| Memory Markdown files (`.pi/memory/*.md`, `MEMORY.md`) | Workspace filesystem (protected by Host per-workspace path lock) | Written via Host `workspace.files.write` (runner) & Host `pi.gui` scoped file helper / `write`/`edit` tool (session); never duplicated in Host RAM |
| Layered plugin config (`enabled`, `autoExtract`, `extractModel`, `expiryDays`) | `PluginSettingsOwner` (`user` + `workspace` layers) | Settings UI (`user` + `workspace`), `plugin.config.read/write` (runner, `workspace` write only), `pi.gui.readConfig()` (session, read-only) |
| Legacy import sentinel (`legacyConfigImportedAt`) | `PluginSettingsOwner` private storage (`plugin.settings.read/write`) | Written once by `picode-memory` runner/extension after one-time `.pi/picode.json` read |
| Session extraction cursor (`lastExtractedEntryId`) | Pi session JSONL (`pi.appendEntry`) | Owned by `picode-memory` `piExtension`; restored from `ctx.sessionManager.getBranch()` |
| Long-running workspace job status & result | Local Host `NativePluginJobRegistry` (window-scoped) | Created/polled/cancelled via `nativePlugin/gui` job ops; retained for bounded TTL (e.g. 5 min) after settlement |
| Workspace refresh sequence | Local Host `PluginGuiHub` workspace invalidation bus | Bumped on file writes / background extraction; carries `{ pluginId, workspaceKey, revision }` only |

### Consolidation Preview → Confirm Sequence (Desktop & Mobile Web)

```text
Desktop (desktop-continuous) ── live guiEvent stream ──┐
                                                       ├─▶ Local Host (Single Owner)
Mobile Web (web-remote-replayable) ─ snapshot/getJob ──┘        │
                                                                │
1. UI calls gui.startJob("consolidatePreview", params) ────────▶│ Create JobId in JobRegistry
   ◀── returns { jobId, status: "running" } (<15s) ─────────────┤ Keep runner alive for job TTL
                                                                │
2. Runner calls hostRead("workspace.files.read", readBatch) ───▶│ Verify grant + pathPrefixes [".pi/memory"]
   ◀── files[] + sha256 per file ───────────────────────────────┤ Acquire read snapshot
                                                                │
3. Runner calls hostWrite("app.models.complete", prompt) ──────▶│ Verify grant + concurrency=1 + rate limit
   ◀── JSON consolidation proposal (bounded 60s, abortable) ────┤ completePiPrompt() + info audit log
                                                                │
4. Runner computes deterministic preview + expectedSha256 ─────▶│ Job transitions → "completed"
   (zero disk writes)                                           │ Emit guiEvent { type: "jobUpdated" }
                                                                │
5. User inspects add/update/delete preview & clicks Confirm ───▶│
   UI calls gui.call("consolidateApply", { ops, expectedHashes})│
   Runner calls hostWrite("workspace.files.write", applyBatch) ▶│ Acquire shared workspace path lock
                                                                │ Re-verify pathPrefixes + lstat + expectedSha256
                                                                │ All pass? atomic writes/deletes; else abort batch
                                                                │ Broadcast workspaceInvalidated { revision++ }
6. Both Desktop & Mobile Web open panes receive invalidation ──▶│ Re-fetch authoritative file list from disk
```

## Decisions

### Decision 1: Add `plugin.config.read` / `plugin.config.write` + built-in `pi.gui.readConfig()` instead of overloading `plugin.settings.*`
- **Choice**: Keep `plugin.settings.read/write` bound strictly to private KV storage (`settings-private/`). Add `plugin.config.read` (`scope: "workspace"`, `access: "read"`) and `plugin.config.write` (`scope: "workspace"`, `access: "write"`) wired to a full `PluginSettingsOwner` (with `persistence` + `schema`, without credential exposure). Add read-only `pi.gui.readConfig()` directly on `PluginGuiSessionHandle` bound to the extension's own `pluginId` and active workspace.
- **Rationale**: `catalog.ts` forbids breaking existing capability semantics, and `native-plugin-runtime-runner.ts` enforces empty payload for `plugin.settings.read`. Separating `plugin.config.*` preserves backward compatibility, cleanly separates private internal state (e.g. `legacyConfigImportedAt` sentinel) from user-facing `userConfig` (Settings UI + plugin panel), and avoids silent no-op failures in `piExtension` when a user enables a plugin in Settings UI without realizing a separate config-read grant was needed.
- **Alternative considered**: Adding a `mode: "userConfig"` flag to `plugin.settings.read/write`. Rejected because it violates published capability immutability and mixes private KV persistence with schema-validated layered configuration.

### Decision 2: Path-prefix constraints (`pathPrefixes`) in manifest, grants, install review, batch I/O, and shared path lock
- **Choice**:
  - Extend manifest capability declarations in `kind: "ui"` to accept either a capability ID string (backward compatible) or an object `{ id: string, pathPrefixes?: string[] }`.
  - `workspace.files.write` (`scope: "workspace"`, `access: "write"`) MUST specify a non-empty normalized relative `pathPrefixes` array. `workspace.files.read` MAY specify `pathPrefixes` (strongly recommended whenever combined with `app.models.complete`; `picode-memory` constrains read to `[".pi/memory", ".pi/picode.json", ".pi/zcode.json"]` and write to `[".pi/memory"]`).
  - Persist sorted normalized `pathPrefixes` inside `PluginUiCapabilityGrantItem`; grant matching compares both `(id, version, scope, workspaceKey)` and exact normalized `pathPrefixes` so expanding prefixes requires re-approval.
  - Provide bounded operations on the host side: `list` (under prefix), `readBatch` (up to 256 files / 2 MiB total, returning `{ path, content, bytes, mtimeMs, sha256 }`), and `applyBatch` (up to 64 ops / 2 MiB total, with per-file `expectedSha256` or `expectedMissing: true`, executed atomically inside a per-workspace lock).
  - Expose a lightweight workspace-locked file helper on `pi.gui` (or shared host path lock module) so `piExtension` writes and `workspace runner` writes serialize cleanly instead of racing on `MEMORY.md`.
- **Rationale**: Solves all three problems at once — prevents secret exfiltration from unrestricted dotfile reads + LLM completion, bypasses the 16-read / 8-write runner call cap without raising global runner ceilings, and eliminates dual-writer race conditions.
- **Alternative considered**: Raising `maxHostReadsPerCall` globally or letting `piExtension` write via unlocked `node:fs`. Rejected because unlocked dual writers risk corrupting `MEMORY.md` and raising per-call quotas still leaves 100+ memory files slow and non-atomic.

### Decision 3: Governed `app.models.complete` (`scope: "workspace"`, `access: "write"`) + cross-scope `app.models.read`
- **Choice**:
  - Allow `workspace`-scoped UI contributions to declare read-only `app.models.read` in `parse.ts` (`acceptsCapabilityScope`) and permit mixed `app` read-only bindings inside `createNativePluginRuntimeUiRunner` without weakening workspace-scope isolation for workspace capabilities.
  - Add `app.models.complete` (`scope: "workspace"`, `access: "write"`) backed by `completePiPrompt` (reusing `getProductionModelRuntime()`). Enforce: per-`(pluginId, workspaceKey)` concurrency = 1, sliding-window rate limit (e.g. 20/hour), max prompt payload = 128 KiB, max timeout = 60s, abort propagation on cancel/revoke/detach, and `info`-level audit logging without prompt/response bodies.
  - Expose `pi.gui.completeModel(request)` backed by the exact same host gate and workspace grant so `picode-memory` session extraction and workspace consolidation share one governed completion pipeline.
- **Rationale**: Workspace-scoped authorization ensures untrusted repositories cannot trigger outbound paid model calls without explicit per-workspace approval, while inheriting OAuth/proxy/custom providers with zero credential exposure to plugins.
- **Alternative considered**: Having `piExtension` call `@earendil-works/pi-ai` directly and omitting workspace-level consolidation. Rejected because user explicitly requires workspace-level Consolidate without an active session, and unified governance prevents credential/rate-limit drift.

### Decision 4: Cancellable Async Job Protocol for Long-Running Workspace Runner Actions
- **Choice**:
  - Extend manifest action declarations (`actions[]`) with optional `execution: "sync" | "job"` (default `"sync"`).
  - Add `startJob`, `getJob`, `cancelJob` operations to `nativePlugin/gui` protocol and `guiBridge`, backed by a window-scoped `NativePluginJobRegistry` in CLI bootstrap.
  - `startJob` returns `{ jobId, status: "running" }` immediately (well under the 15s RPC timeout), acquires a runner job lease (preventing `idleStopMs = 0` teardown while running) with extended job timeout (90s), streams `jobUpdated` events for Desktop (`desktop-continuous`), and retains settled status/results in memory for a bounded TTL (5 min, capped per workspace) so Mobile Web (`web-remote-replayable`) recovers results via `getJob` after reconnect without restarting the job.
  - Preview data returned by `consolidatePreview` is completely stateless on the server after delivery: the client passes `{ ops, expectedHashes }` to synchronous `consolidateApply`, which completes quickly via `applyBatch`.
- **Rationale**: Keeps the 15s synchronous RPC timeout protective for normal UI calls while cleanly supporting 20–60s LLM jobs and Mobile Web reconnection semantics.
- **Alternative considered**: Raising `NATIVE_PLUGIN_REQUEST_TIMEOUT_MS` globally to 90s. Rejected because hung synchronous UI calls would freeze user feedback for 90s and Mobile Web disconnect mid-request would lose the result.

### Decision 5: Tail System Prompt Coalescing (`picode-system-prompt-coalesce`)
- **Choice**:
  - Add a built-in hidden inline extension at the very end of `session-factory.ts`'s `extensionFactories` list (which executes after all package `piExtensions` and built-in mode extensions).
  - Track dynamic sections added in `event.systemPromptOptions.sections` (any keys beyond Pi's built-in base section set, including `plugin_mode` and plugin-defined keys like `workspace_memory`).
  - If dynamic sections exist:
    - When `forceSystemPrompt` is unset: render the full combined prompt via `event.systemPrompt` and assign `event.systemPromptOptions.forceSystemPrompt`.
    - When an earlier handler explicitly set `forceSystemPrompt`: append deterministic XML-wrapped blocks for dynamic sections not already present (tracked by a clean marker) so later plugins are never silently dropped.
  - If zero dynamic sections exist and no extension set `forceSystemPrompt`, leave `forceSystemPrompt` unset to preserve native Pi section diffing and prompt caching.
- **Rationale**: Eliminates load-order coupling between `picode-plan`, `picode-ui-design`, `picode-memory`, and third-party extensions while maintaining compatibility with providers that drop mid-conversation system messages.
- **Trade-off**: Whenever a dynamic section (like `MEMORY.md`) changes mid-session, folding into the head system message invalidates prefix prompt cache for that turn; `picode-memory` minimizes churn by keeping `MEMORY.md` concise and gating background extraction to ≥3 turns / ≥10 minutes.

### Decision 6: Converge `picode-memory` UI onto `workspace.sidePane.tab` + Capsule & Command Entries
- **Choice**:
  - Use a single workspace-scoped `page` surface (`id: "memory-pane"`, `slot: "workspace.sidePane.tab"`) as the unified management UI. On desktop it docks cleanly in the side pane; on `<768px` / Mobile Web it automatically renders as a full-screen sheet via `PluginPaneHost`.
  - Wire `workspace.menu` and `app.commandPalette` actions to open `"memory-pane"`. Do NOT duplicate the same UI in `app.dialog` (avoiding full-screen desktop sheet mismatch and surface-ID routing collisions).
  - Contribute `session.capsule.section` (native declarative row showing active memory update/extraction status with a clickable button opening `"memory-pane"` in expanded capsule) and `session.capsule.badge` (compact indicator when capsule is collapsed / narrow).
  - Register `/memory` slash command in `piExtension` (active session only) to trigger immediate session extraction.
  - Broadcast lightweight workspace invalidation (`{ type: "workspaceInvalidated", pluginId, workspaceKey, revision }`) routed to workspace-scoped surfaces (bypassing `sessionId` filtering when `event.sessionId === undefined`) so open panes refresh immediately on Desktop and Mobile Web.

### Decision 7: One-Time Legacy `.pi/picode.json` Import Sentinel & Stateless Consolidate Flow
- **Choice**:
  - When `picode-memory` reads workspace config and finds (a) no `legacyConfigImportedAt` key in `plugin.settings` private storage AND (b) no workspace-layer overrides in `plugin.config.read`, it performs a single read of `.pi/picode.json` (and fallback `.pi/zcode.json`) via its path-constrained `workspace.files.read`, maps `features.memory` → `enabled`, `features.memoryModel` → `extractModel`, `features.memoryExpiryDays` → `expiryDays`, writes them via `plugin.config.write` (workspace layer), and immediately persists `legacyConfigImportedAt` via `plugin.settings.write`.
  - Never writes back to `.pi/picode.json`.
  - Consolidate always splits into `consolidatePreview` (async job, zero writes, returns `{ summary, expiredDeletes, modelChanges, expectedHashes, stats }`) → user confirmation UI → `consolidateApply` (atomic `applyBatch` with `expectedSha256` / `expectedMissing`).

## Risks / Trade-offs

- **[Risk] Prefix prompt cache invalidation when `MEMORY.md` updates mid-session** → Mitigation: Only fold into `forceSystemPrompt` when dynamic sections exist; keep 3-turn / 10-minute extraction gate so `MEMORY.md` changes infrequently; document trade-off clearly.
- **[Risk] `piExtension` runs in CLI Node process while `workspace runner` is sandboxed** → Mitigation: Document transparently that path-prefix containment governs isolated runner processes, while `piExtension` and runner share the same host workspace path lock and `app.models.complete` governance gate to prevent corruption and unauthorized model spend.
- **[Risk] Accidental deletion of unrelated "memory"-named host files during removal** → Mitigation: Explicit preserve list in spec & tasks (`picode-tool-projection-memory.ts`, `memoryDiagnostics.ts`, `chatSessionScrollMemory.ts`, `taskSidePaneMemory.ts`, `useTaskSidePaneMemoryBridge.ts`, `in-memory-session-event-store.ts`), verified by targeted test suites.
- **[Risk] Long-running job leakage on client disconnect or rapid retries** → Mitigation: Per-plugin concurrency = 1, 90s job hard timeout, 5-minute settled result TTL with bounded per-workspace entry cap, and immediate abort on workspace detach or grant revocation.
- **[Risk] Stale Consolidation apply overwriting concurrent user edits or auto-extraction** → Mitigation: Mandatory per-file `expectedSha256` / `expectedMissing` checked inside the host workspace path lock; any mismatch aborts the entire batch and prompts re-preview.

## Migration Plan

Execute in 5 clean, independently verifiable phases (each producing atomic commits):
1. **Phase 1 — Platform Contracts, Grants & Host Primitives (`ZCode`)**: SDK/protocol schemas (`plugin.config.*`, `pathPrefixes` constraints, `workspace.files.write`, `app.models.complete`, async jobs, workspace invalidation), grant persistence & UI review updates, runner & `pi.gui` wiring, and `picode-system-prompt-coalesce`.
2. **Phase 2 — UI Bridge & Authorization Surfaces (`ZCode`)**: `guiBridge` async job + workspace invalidation routing, install review & capability panel display of `pathPrefixes` and new capability i18n copy.
3. **Phase 3 — Standalone `picode-memory` Plugin (`PiCode_Plugins/picode-memory`)**: Shared memory domain logic (frontmatter/index/expiry/extraction/consolidation), `piExtension`, workspace `runner`, zero-inline-CSP React/Vite `page` UI (zh-CN + en-US), unit/CSP/Playwright tests, deterministic `scripts/pack.py` zip archive.
4. **Phase 4 — Remove Built-In Workspace Memory (`ZCode`)**: Remove `IMemoryService`, `shared/node/workspaceMemory*`, `pi-host/workspace-memory*`, `session-registry` extraction orchestration, `preparePiWorkspaceMemory` + `migrateLegacyWorkspaceMemory`, `WorkspaceMemoryDialog` & built-in UI/i18n, update specs/docs while preserving minimal schema compatibility and unrelated memory-named modules.
5. **Phase 5 — Full Verification & Packaged Smoke**: `typecheck`, `lint`, `architecture:check`, full unit/vitest suites, Desktop & Web builds, packaged `zcode.cjs` end-to-end smoke test installing `picode-memory-0.1.0.zip` (covering layered config, legacy `.pi/picode.json` one-time import, prompt injection, direct-write normalization, background extraction + cursor persistence, Consolidate preview/conflict/confirm, and Mobile Web job recovery).

Rollback safety: Because built-in removal is deferred to Phase 4 after `picode-memory` passes standalone & packaged verification in Phase 3, Phases 1–3 are purely additive and leave existing built-in memory intact until Phase 4.
