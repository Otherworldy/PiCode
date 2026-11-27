# Spec Delta

## Purpose

Completely removes the built-in Workspace Memory subsystem from the PiCode host repository so memory capabilities are provided solely by optional native plugins with zero built-in memory UI or runtime code when uninstalled, while preserving historical config/payload deserialization compatibility and unrelated same-named modules.

## ADDED Requirements

### Requirement: Built-in workspace memory services, runtime hooks, and UI are removed from host
The PiCode host repository SHALL remove `IMemoryService`, `ServiceChannels.Memory` registration and RPC proxies, `packages/shared/src/node/workspaceMemory*.ts`, `apps/picode-cli/packages/pi-host/src/workspace-memory*.ts`, `session-registry` built-in memory extraction orchestration, `preparePiWorkspaceMemory`, legacy global memory directory migration (`migrateLegacyWorkspaceMemory`), built-in `WorkspaceMemoryDialog` and companion UI/i18n strings, and `core/src/memory/project-root.ts`.

#### Scenario: Zero memory entries appear when picode-memory plugin is not installed
- **GIVEN** `picode-memory` is not installed in PiCode
- **WHEN** the user opens a workspace context menu, side pane, command palette, or active session
- **THEN** no built-in project memory menu item, modal, side pane tab, or prompt injection is rendered or executed

### Requirement: Host code contains zero picode-memory business hardcoding
PiCode host packages (`packages/*` and `apps/picode-cli/*`) SHALL NOT hardcode the `picode-memory` plugin ID, `.pi/memory/` path assumptions, memory-specific tool names, memory-specific RPC channels, or memory-specific copy in runtime logic.

#### Scenario: Host static audit shows no plugin-specific coupling
- **WHEN** the codebase is searched for references to `picode-memory`, `IMemoryService`, `WorkspaceMemoryDialog`, or `workspace-memory` outside compatibility schemas and docs/archives
- **THEN** zero runtime references remain in PiCode host source files

### Requirement: Historical config and intent deserialization compatibility is preserved
The host SHALL retain backwards-compatible schema acceptance for legacy `setting.json` `memoryEnabled` and persisted `modelExecution.memoryExtraction: "skip"` fields so existing user configurations and persisted intents do not fail strict schema parsing.

#### Scenario: Legacy setting.json with memoryEnabled loads without error
- **GIVEN** an existing user `setting.json` contains `"memoryEnabled": true`
- **WHEN** PiCode parses and validates application settings on startup
- **THEN** validation succeeds without error and ignores the retired built-in flag

### Requirement: Unrelated memory-named modules remain untouched
Removing built-in Workspace Memory SHALL NOT delete or alter unrelated modules whose names contain "memory", including `picode-tool-projection-memory.ts`, `memoryDiagnostics.ts`, `chatSessionScrollMemory.ts`, `taskSidePaneMemory.ts`, `useTaskSidePaneMemoryBridge.ts`, and `in-memory-session-event-store.ts`.

#### Scenario: Unrelated tool projection and UI state memory modules remain intact
- **WHEN** built-in workspace memory removal is completed
- **THEN** tool projection input caching, process RAM diagnostics, chat scroll persistence, and task side pane persistence continue passing their test suites unchanged
