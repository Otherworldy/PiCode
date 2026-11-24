# Spec Delta

## Purpose

让用户通过本地 Pi Host 管理 Pi 模型供应商的认证，并复用 Pi runtime 持有的凭据完成模型请求，同时与 PiCode 账户登录状态隔离。

## ADDED Requirements

### Requirement: Discover Pi model authentication methods

The system SHALL show the model authentication methods reported by the local Pi runtime and their configured status without exposing credential contents.

#### Scenario: Authentication methods are available

- **WHEN** a user opens Pi model authentication settings
- **THEN** the settings show a single OAuth entry point instead of an expanded list of every provider
- **AND** activating it opens a dialog listing providers with OAuth support and their credential status
- **AND** starting or ending OAuth from the dialog shows immediate progress or a safe actionable error

#### Scenario: No OAuth provider is available

- **WHEN** the local Pi runtime reports no OAuth-capable provider
- **THEN** the UI indicates that Pi model OAuth login is unavailable

#### Scenario: OAuth picker has no available providers

- **WHEN** the user opens the OAuth dialog and no provider supports OAuth
- **THEN** the dialog explains that no OAuth providers are available rather than displaying an empty list

### Requirement: Complete provider login through Host-owned interaction

The system SHALL run each Pi provider login in the local Pi Host and route its prompts and events through a workspace-scoped interaction that does not require a session.

#### Scenario: Pi requests user input

- **WHEN** Pi requests text, secret, selection, or manual-code input during login
- **THEN** Desktop settings presents the matching prompt and returns the answer only to the matching workspace and login operation

#### Scenario: Pi reports authorization progress

- **WHEN** Pi reports information, an authorization URL, a device code, or progress
- **THEN** Desktop settings presents that event without receiving any credential object or token

#### Scenario: Login completes

- **WHEN** the user completes the Pi provider flow
- **THEN** Pi stores the credential in its own agent directory and the Host reports the provider's updated status
- **AND** its eligible models become selectable in Desktop settings and chat without restarting the Host

#### Scenario: Desktop settings opens from a remote workspace

- **WHEN** the user opens Pi model settings while a remote workspace is active
- **THEN** the model catalog and provider authentication both use the Desktop local Host

#### Scenario: Provider login fails

- **WHEN** the provider login fails before the credential is saved
- **THEN** Desktop shows a safe error and retains the provider's previous credential status

#### Scenario: Built-in OAuth flow is available from the bundled agent

- **WHEN** a user starts OAuth through the Desktop agent built with the bundled Pi SDK
- **THEN** the local Host resolves the Pi provider flow from the bundle's registered OAuth loaders
- **AND** a supported flow reaches its first interaction instead of failing on a source-relative runtime import

#### Scenario: Browser callback dismisses manual input

- **WHEN** Pi withdraws an outstanding manual-code prompt after accepting the browser callback
- **THEN** Desktop dismisses that prompt and the login continues toward completion

### Requirement: Cancel and clean up provider login

The system SHALL cancel a provider login when requested and clear its pending interaction state when the operation settles or its owning Host closes.

#### Scenario: User cancels before a prompt appears

- **WHEN** the user cancels an accepted login while Pi is waiting for the provider
- **THEN** the Host requests cancellation without requiring a prompt to exist

#### Scenario: Cancellation arrives before credential mutation starts

- **WHEN** Pi aborts login before it starts writing the credential
- **THEN** Desktop reports cancellation and the previous credential is preserved

#### Scenario: Cancellation arrives after the credential mutation starts

- **WHEN** Pi commits the credential despite a concurrent cancellation
- **THEN** Desktop reports the resulting credential status and shows a safe refresh error if catalog synchronization failed

#### Scenario: Sensitive interaction data crosses the protocol

- **WHEN** the flow relays a prompt answer, authorization link, device code, or provider failure
- **THEN** diagnostics and persisted UI state exclude those payloads and errors presented to the user omit raw SDK error details

#### Scenario: A stale prompt response arrives

- **WHEN** a response arrives for an unknown, completed, cancelled, or different-workspace operation or from a different attachment
- **THEN** the Host ignores it and does not resolve another operation's prompt

#### Scenario: Settings leaves the owning target during login

- **WHEN** Settings closes or switches targets, or the initiating attachment disconnects during login
- **THEN** cancellation is requested for the original operation and late results do not update the new view

#### Scenario: Host closes during login

- **WHEN** the local Host closes while a login is pending
- **THEN** the Host aborts the operation and clears all pending prompt state it owns

### Requirement: Use Pi-owned credentials for model requests

The system SHALL use Pi runtime-managed credentials for eligible model requests without copying them into PiCode account OAuth storage.

#### Scenario: Authenticated model request

- **WHEN** a session requests a model whose provider has a valid Pi-managed credential
- **THEN** Pi supplies the credential to the request

#### Scenario: Expired credential can be refreshed

- **WHEN** the provider supports refresh and Pi successfully refreshes an expired OAuth credential
- **THEN** the model request uses the refreshed credential

#### Scenario: Provider authentication is unavailable

- **WHEN** a model request requires provider authentication that is missing or cannot be refreshed
- **THEN** the request fails with an actionable authentication error that directs the user to provider login

### Requirement: Log out of a Pi model provider

The system SHALL let a user remove a provider's stored OAuth credential while preserving PiCode account login, API-key configuration, and other providers' credentials.

#### Scenario: Provider logout

- **WHEN** a user logs out of a provider with a stored OAuth credential
- **THEN** Pi removes that credential and Desktop displays any API-key access that still applies
- **AND** the model directory drops models that no longer have access, including when the resulting directory is empty

#### Scenario: Provider has a stored API key

- **WHEN** the provider's stored Pi credential is an API key
- **THEN** the OAuth controls leave that credential intact and explain why OAuth sign-in is unavailable for that provider

#### Scenario: Provider login is still settling

- **WHEN** the user requests logout while a login for the same provider is still settling in the Host
- **THEN** the Host rejects the logout as busy and the user can retry after settlement
