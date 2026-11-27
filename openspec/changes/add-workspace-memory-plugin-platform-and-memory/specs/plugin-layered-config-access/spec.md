# Spec Delta

## Purpose

Provides native plugins with controlled access to their own non-sensitive layered configuration (User global default merged with Workspace override) across both workspace UI runners and in-session Pi extensions, without breaking existing private key-value storage.

## ADDED Requirements

### Requirement: Distinct layered configuration capabilities preserve private storage semantics
The platform SHALL introduce `plugin.config.read` (`scope: "workspace"`, `access: "read"`) and `plugin.config.write` (`scope: "workspace"`, `access: "write"`) in the native plugin UI capability catalog without altering the request schema or private storage target of existing `plugin.settings.read` and `plugin.settings.write`.

#### Scenario: Existing private storage plugin continues unaffected
- **WHEN** a plugin declares `plugin.settings.read` or `plugin.settings.write`
- **THEN** the host continues routing those calls exclusively to the plugin's workspace private storage without requiring `userConfig` schema changes

#### Scenario: New layered config capability requires explicit workspace authorization
- **WHEN** a workspace UI contribution declares `plugin.config.read` or `plugin.config.write`
- **THEN** the host surfaces the capability in install review and plugin capability management and rejects calls until granted for that workspace

### Requirement: Workspace runner reads merged non-sensitive configuration and sources
When `plugin.config.read` is granted for a workspace, the host SHALL return the plugin's own merged effective values from the User default layer and Workspace override layer, along with per-key source indicators (`default`, `user`, or `workspace`), excluding all fields marked `sensitive: true`.

#### Scenario: Merged values reflect User default overridden by Workspace layer
- **GIVEN** a plugin declares `enabled` (default `false`) and `expiryDays` (default `90`) in `userConfig`
- **AND** the User layer sets `enabled = true` and `expiryDays = 30`, while the Workspace layer sets `enabled = false`
- **WHEN** the plugin workspace runner invokes `plugin.config.read`
- **THEN** the host returns effective values `{ enabled: false, expiryDays: 30 }` with sources `{ enabled: "workspace", expiryDays: "user" }`

#### Scenario: Sensitive fields are never disclosed
- **GIVEN** a plugin declares a field with `sensitive: true` in `userConfig`
- **WHEN** the plugin workspace runner invokes `plugin.config.read`
- **THEN** the response omits that sensitive field value and never exposes stored credentials

### Requirement: Workspace runner writes only non-sensitive workspace overrides
When `plugin.config.write` is granted for a workspace, the host SHALL allow setting or clearing only non-sensitive `userConfig` fields in the plugin's Workspace layer, and SHALL reject writes targeting the User layer, undeclared keys, invalid types, or sensitive fields.

#### Scenario: Setting and clearing workspace overrides updates effective view immediately
- **WHEN** the workspace runner writes `{ set: { enabled: true }, clear: ["expiryDays"] }` via `plugin.config.write`
- **THEN** the host persists `enabled = true` in the Workspace layer, removes any Workspace override for `expiryDays` so it inherits from the User layer, and Settings UI reflects the change

#### Scenario: Attempting to write sensitive or undeclared keys is rejected
- **WHEN** the workspace runner invokes `plugin.config.write` with a sensitive field key or an undeclared key
- **THEN** the host rejects the write with a validation error and leaves stored configuration unchanged

### Requirement: In-session Pi extension reads its own effective non-sensitive configuration
The host SHALL expose a built-in read-only configuration reader on the plugin's session GUI handle that returns the plugin's own merged non-sensitive User + Workspace `userConfig` values for the active session's workspace without requiring an extra workspace capability grant.

#### Scenario: Session extension observes live config edits without restarting session
- **GIVEN** an active session has a plugin Pi extension loaded
- **WHEN** the user updates the plugin's User or Workspace configuration in Settings UI or the plugin panel
- **THEN** the extension's next configuration read returns the updated merged effective values without recreating the session

#### Scenario: Session extension cannot read another plugin's configuration or sensitive fields
- **WHEN** a plugin Pi extension calls its built-in configuration reader
- **THEN** the host binds the lookup strictly to that extension's own plugin ID and active workspace and excludes all `sensitive: true` fields
