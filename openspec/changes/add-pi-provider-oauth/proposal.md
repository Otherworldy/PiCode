# Proposal

## Why

Pi supports OAuth authentication for model providers, but PiCode currently exposes model configuration primarily through `models.json` API keys and does not provide a first-class way to start or manage Pi's provider login flow. Users therefore cannot use Pi-supported OAuth-backed models from PiCode even though the Pi runtime is already the owner of model execution.

## What Changes

- Add a Pi model authentication capability for Desktop's local Pi Host, reusing Pi's provider login, credential storage, and refresh lifecycle.
- Expose authentication provider discovery, status, login, and logout through a Host-owned interface that the Desktop UI can invoke and present.
- Keep Pi model OAuth credentials owned by the Pi Host and separate from PiCode account OAuth credentials.
- Exclude Web and remote Host authorization flows from this change.

## Capabilities

### New Capabilities
- `pi-model-auth`: Manage OAuth authentication for Pi model providers through the local Pi Host.

### Modified Capabilities

None.

## Impact

- Pi Host runtime and its `ModelRuntime` integration in `apps/picode-cli/packages/pi-host`.
- Host protocol and Desktop host-client plumbing for authentication discovery and login/logout interactions.
- Desktop model/settings UI for presenting provider authentication state and completing Pi's login interaction.
- Tests for Host authentication lifecycle, credential ownership, cancellation/errors, and the Desktop authorization workflow.
- PiCode account OAuth services and credential storage remain unchanged; no new OAuth implementation or token mirroring is introduced.
