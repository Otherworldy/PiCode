# Design

## Context

See `proposal.md` for motivation and `specs/pi-session-file-path/spec.md` for required behavior. UI currently obtains `taskSessionFile.path` through `getTaskSessionFilePath`; the adapter synthesizes a `.zcode-session` path. Pi Host's `HostedSession` already carries the actual `sessionFile`, while Pi sessions may also reside in legacy Hosted storage. Session IDs are task IDs in this service path. Remote workspaces are served through their owning Host and must not resolve paths against the local machine.

## Goals / Non-Goals

**Goals:**
- Make Pi Host the sole authority for resolving a session ID to its recorded JSONL path.
- Preserve local and remote workspace routing and support current Pi and legacy Hosted storage.
- Make the UI's session-path actions and feedback context consume one consistent result, while keeping structured log lookup separate.

**Non-Goals:**
- Move or migrate session files.
- Change task identity, workspace identity, or session deletion behavior.
- Expose additional filesystem details beyond the session JSONL path.

## Decisions

- Add a Host-owned session-file-path query, keyed by the existing workspace identity/path and session ID. Reuse Host session registry/file lookup as the source of truth: return `HostedSession.sessionFile` when resident, otherwise resolve the existing JSONL by session ID across supported current and legacy Host storage. Do not derive the path from workspace path or infer the timestamped filename in UI/service code.
- Route the query through the existing task service / Host boundary so a remote workspace resolves on its owning Host. Keep the existing task-service API as the UI-facing seam where practical, adjusting its result to allow an unavailable path; avoid adding a second UI query mechanism.
- Treat a missing or unresolved JSONL as unavailable (`path: null`, `exists: false`). UI copy actions remain disabled and feedback omits the session-path field. Do not return guessed paths for sessions whose Pi JSONL has not been created.
- Keep `getTaskNativeSessionLogFile` and “copy log path” unchanged; that path identifies the Agent structured log, not a conversation transcript.
- Update all existing `taskSessionFile.path` consumers together: session-list and header copy actions, and task feedback context. Preserve the existing workspace path action and session ID action.

Alternatives considered: UI-side path construction was rejected because Pi controls its encoded-cwd directory and timestamped filename; scanning local Pi directories in the service was rejected because it breaks remote routing and duplicates Host storage rules; reusing the Agent structured log was rejected because it is a different artifact.

## Risks / Trade-offs

- [Host query may not find an inactive session if lookup only checks resident sessions] → Resolve non-resident session IDs through the same registry/file lookup used by Host history and include current and legacy storage.
- [Path can become stale after query if the session is deleted or relocated] → Return the actual path at query time; do not promise the file remains present after copying.
- [Changing the result to nullable may affect consumers] → Update service types, hook state, copy-action disabled conditions, and feedback formatting in the same change; add tests for unavailable paths.

## Migration Plan

No data migration is required. Deploy the Host query and task-service wiring with the UI consumer changes. Rollback by restoring the previous service implementation and UI behavior; persisted sessions are untouched.
