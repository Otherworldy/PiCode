# Spec Delta

## Purpose

Enables workspace-scoped native plugins to read the configured model catalog, run governed single-turn background text completions through the host's model runtime, and execute long-running cancellable workspace actions safely across Desktop and paired Mobile Web clients.

## ADDED Requirements

### Requirement: Workspace UI contributions can request read-only model catalog access
The platform SHALL allow `workspace`-scoped UI contributions to declare and use the read-only `app.models.read` capability alongside workspace-scoped capabilities without failing manifest scope validation or runner binding assembly.

#### Scenario: Workspace contribution reads configured models
- **GIVEN** a `workspace`-scoped plugin panel declares `app.models.read` and `plugin.config.read` and both are granted
- **WHEN** the workspace runner requests the model catalog
- **THEN** the host verifies the binding and returns the available `{ providerId, modelId, name, contextWindow, thoughtLevels }` catalog entries

### Requirement: Host provides governed single-turn model completion capability
The platform SHALL add `app.models.complete` (`scope: "workspace"`, `access: "write"`) backed by the host's production model runtime (inheriting OAuth, API keys, proxies, and custom providers). It SHALL perform single-turn text completion without tool execution or agent loops, and SHALL be accessible to both authorized workspace runners and the same plugin's in-session `pi.gui` handle under the same workspace grant.

#### Scenario: Authorized completion returns model text using configured credentials
- **GIVEN** `app.models.complete` is granted for a plugin in the active workspace
- **WHEN** the plugin requests a completion with `{ providerId, modelId, system, prompt }`
- **THEN** the host executes a single-turn completion through the production model runtime and returns the assistant text

#### Scenario: Unauthorized or revoked completion is rejected
- **GIVEN** `app.models.complete` has not been granted or was revoked for that workspace
- **WHEN** either the workspace runner or the in-session Pi extension requests a completion
- **THEN** the host rejects the request with a capability-denied error without contacting any model provider

### Requirement: Background model completions enforce concurrency, budget, cancellation, and audit guardrails
For every `app.models.complete` invocation, the host SHALL enforce per-plugin per-workspace concurrency limit of 1, a bounded rate limit, bounded prompt input size, bounded wall-clock timeout, immediate cancellation when aborted or when grant/attachment is revoked, and structured `info`-level audit logging (`pluginId`, `providerId`, `modelId`, duration, outcome) that never logs prompt or response bodies.

#### Scenario: Second concurrent completion from the same plugin is rejected
- **GIVEN** a plugin already has an active `app.models.complete` request running in workspace A
- **WHEN** the same plugin starts a second completion request in workspace A before the first settles
- **THEN** the host rejects the second request with a busy/concurrency-limit error while allowing the first to finish

#### Scenario: Revoking grant cancels in-flight completion
- **GIVEN** a plugin has an in-flight `app.models.complete` call
- **WHEN** the user revokes `app.models.complete` or detaches the workspace
- **THEN** the host aborts the underlying model stream promptly and does not deliver late results to the plugin

### Requirement: Long-running workspace plugin actions execute via cancellable async job protocol
The platform SHALL support declaring long-running workspace runner actions (such as actions requiring `app.models.complete`) that execute through a host-managed cancellable async job lifecycle (`start` → status/result query → `cancel`) with bounded runner lifetime and extended job timeout, so calls exceeding the 15-second synchronous GUI RPC timeout succeed reliably on both `desktop-continuous` and `web-remote-replayable` clients.

#### Scenario: Completion exceeding 15 seconds completes without RPC timeout
- **GIVEN** a workspace plugin action takes 25 seconds to run a model completion
- **WHEN** the client starts the action through the async job protocol
- **THEN** the start request returns a job handle promptly, the runner remains alive until job settlement or cancellation, and the client receives the completed result

#### Scenario: Paired Mobile Web client reconnects and recovers job result
- **GIVEN** a paired Mobile Web client started a long-running workspace plugin job and temporarily disconnected
- **WHEN** the Mobile Web client reconnects and queries the job handle within its retention window
- **THEN** the host returns the current running status or settled result from the same Local Host job registry without restarting the job

#### Scenario: User cancels an in-flight async job
- **WHEN** the client sends a cancel request for an active job handle
- **THEN** the host aborts the runner call and any in-flight `app.models.complete` stream and transitions the job to `cancelled`
