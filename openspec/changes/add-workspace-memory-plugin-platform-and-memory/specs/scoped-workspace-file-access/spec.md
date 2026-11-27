# Spec Delta

## Purpose

Enables native plugins to read, write, and delete workspace files strictly inside manifest-declared relative path prefixes with persisted grant constraints, bounded batch operations, optimistic concurrency checks, filesystem safety enforcement, cross-operation locking, and lightweight cross-client workspace refresh notifications.

## ADDED Requirements

### Requirement: Path-prefix constraints are declared, reviewed, and bound to persisted grants
The platform SHALL add `workspace.files.write` (`scope: "workspace"`, `access: "write"`) requiring a non-empty normalized relative `pathPrefixes` constraint in the plugin manifest, and SHALL support an optional `pathPrefixes` constraint on `workspace.files.read`. The host SHALL persist normalized constraints inside each capability grant record and display them in install review and plugin capability management.

#### Scenario: Manifest declaring workspace.files.write without pathPrefixes fails validation
- **WHEN** a plugin manifest declares `workspace.files.write` without a valid non-empty `pathPrefixes` list
- **THEN** manifest validation rejects the contribution with an explicit error and refuses to load that capability

#### Scenario: Expanding pathPrefixes invalidates existing grant
- **GIVEN** a user previously granted `workspace.files.write` scoped to `[".pi/memory"]`
- **WHEN** an updated plugin package changes `pathPrefixes` to `[".pi/memory", "docs"]`
- **THEN** the host treats the previous grant as not matching and blocks writes until the user explicitly approves the expanded scope

### Requirement: Host enforces strict filesystem safety on every scoped file operation
For every operation under `workspace.files.write` or path-constrained `workspace.files.read`, the host SHALL enforce relative path normalization, reject `..` traversal, absolute paths, control characters, Windows reserved device names, any `.git` path segment (case-insensitive), and symlinks on every path component including intermediate directories created on demand, and SHALL write files atomically within a bounded per-file size limit.

#### Scenario: Path escaping prefix or targeting .git is rejected
- **WHEN** a plugin runner requests a write to `.pi/memory/../.git/config` or `/etc/passwd`
- **THEN** the host rejects the operation before touching the filesystem and returns a path-rejected error

#### Scenario: Symlinked parent directory or target file is rejected
- **GIVEN** `.pi/memory` or a file inside it is a symbolic link pointing outside the workspace
- **WHEN** a plugin runner requests reading, listing, writing, or deleting that path
- **THEN** the host detects the symlink via `lstat` traversal and rejects the operation without following the link

#### Scenario: Windows reserved device name is rejected
- **WHEN** a plugin runner requests writing `.pi/memory/nul.md` or `.pi/memory/CON.md`
- **THEN** the host rejects the filename across all platforms before creating any file

### Requirement: Scoped file access supports bounded batch reads and atomic optimistic-concurrency batch writes
The host SHALL support listing entries under an allowed prefix, reading a bounded batch of files with SHA-256 digests, and applying a bounded batch of writes and deletes with per-file optimistic preconditions (`expectedSha256` or `expectedMissing: true`) within a single authorized host call.

#### Scenario: Batch read returns file contents and SHA-256 hashes in one call
- **GIVEN** an authorized plugin needs to inspect 40 files under `.pi/memory`
- **WHEN** the workspace runner invokes the bounded batch read operation
- **THEN** the host returns the files, sizes, mtimes, and SHA-256 digests in one host read call without tripping per-call read limits

#### Scenario: Batch write aborts when a file changed concurrently
- **GIVEN** a plugin submits a batch write with `expectedSha256` for `.pi/memory/MEMORY.md`
- **AND** `.pi/memory/MEMORY.md` was modified on disk before the batch executes
- **WHEN** the host validates preconditions inside the workspace write lock
- **THEN** the host rejects the entire batch with a conflict error and leaves all target files unmodified

### Requirement: Scoped writes serialize with in-session plugin writes via a shared path lock
The host SHALL provide a workspace-scoped file lock shared between `workspace.files.write` runner calls and an in-session `pi.gui` scoped file write/lock helper so concurrent updates from background session extensions and workspace UI runners cannot interleave or corrupt files.

#### Scenario: Concurrent runner write and extension write execute serially
- **GIVEN** an in-session Pi extension and a workspace UI runner both target `.pi/memory/` at the same time
- **WHEN** both perform writes through the host lock boundary
- **THEN** one write completes atomically before the second reads preconditions or writes, preventing lost updates

### Requirement: Workspace-scoped plugins can broadcast lightweight invalidation signals to open clients
The host SHALL allow a plugin's workspace runner and in-session Pi extension to emit a lightweight workspace invalidation event (carrying `pluginId`, `workspaceKey`, and monotonic revision metadata, without duplicating large file payloads) that reaches workspace-scoped surfaces attached to both Desktop and paired Mobile Web clients without filtering out by `sessionId`.

#### Scenario: In-session write notifies an open workspace side pane across Desktop and Mobile Web
- **GIVEN** a workspace-scoped side pane for a plugin is open with no `sessionId` bound on Desktop and on a paired Mobile Web client
- **WHEN** an active session's Pi extension updates workspace files and emits a workspace invalidation signal
- **THEN** both clients receive the invalidation event and can re-fetch authoritative state from disk
