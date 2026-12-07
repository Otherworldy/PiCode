# Spec Delta

## Purpose

Defines how PiCode exposes the actual Pi session JSONL file path for task-related path actions. This keeps copied and reported session paths aligned with the file Pi Host records, regardless of the session's supported storage location.

## ADDED Requirements

### Requirement: Task session path refers to the actual Pi JSONL file
Task-related session path actions SHALL use the actual JSONL file path recorded by Pi Host for the requested session, not a path derived from the workspace path and task ID.

#### Scenario: Copy task session path from the session list or header
- **GIVEN** a task has a Pi Host session with a recorded JSONL file path
- **WHEN** the user copies the task session path from the session list or session header
- **THEN** the copied value is the actual recorded Pi JSONL file path

#### Scenario: Include task session path in feedback context
- **GIVEN** a task has a Pi Host session with a recorded JSONL file path
- **WHEN** task feedback context includes a session path
- **THEN** it includes the same actual Pi JSONL file path used by the copy actions

### Requirement: Resolve supported Pi session storage locations
The task session path SHALL resolve the requested session's actual JSONL file across supported local, remote, current Pi, and legacy Hosted session storage locations.

#### Scenario: Session is stored in the current Pi session directory
- **GIVEN** the requested session is stored in Pi's current session directory
- **WHEN** a task session path is requested from the owning Host
- **THEN** the returned path identifies that session's recorded JSONL file

#### Scenario: Session is stored in legacy Hosted storage
- **GIVEN** the requested session exists in the supported legacy Hosted session directory
- **WHEN** a task session path is requested from the owning Host
- **THEN** the returned path identifies the legacy session's actual JSONL file

#### Scenario: Session belongs to a remote workspace
- **GIVEN** the requested task belongs to a remote workspace
- **WHEN** a task session path is requested
- **THEN** the path is resolved by the owning remote Host and is not synthesized from the local workspace path

### Requirement: Do not fabricate a session path when unavailable
When the actual Pi JSONL file path cannot be resolved, task-session path actions SHALL represent the path as unavailable rather than return a guessed or synthetic path.

#### Scenario: Session file has not been created or cannot be found
- **GIVEN** the requested session has no resolvable Pi JSONL file
- **WHEN** a task session path is requested
- **THEN** the result indicates that no path is available and path-copy actions are unavailable
- **AND** feedback context omits the session path

### Requirement: Keep structured log paths distinct
Task session path actions SHALL use the Pi session JSONL path and SHALL NOT replace the separate Agent structured-log path.

#### Scenario: Copy task log path
- **GIVEN** a task has an Agent structured log path
- **WHEN** the user copies the task log path
- **THEN** the copied value remains the Agent structured-log path and is not the Pi session JSONL path
