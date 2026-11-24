## Why

The model settings page has grown into a long vertical list: every Pi provider is rendered as a full row with up to four outline buttons, the OAuth section repeats that list again, and the default model choices are buried among equally-weighted setting rows. The approved redesign (designs/model-settings-redesign.html) turns the page into a summary-first layout with a single OAuth entry point, a searchable provider list, and a primary card for the active model.

## What Changes

- Add a compact summary of the current catalog (available models, provider count, OAuth credential count when the local Host reports them).
- Present the active default model as a primary card with inline thinking-level control and a dedicated model picker dialog.
- Group auxiliary model settings (title summary, context compaction) into one secondary card.
- Replace the always-expanded OAuth section with one `OAuth 登录` entry that opens a provider dialog; the dialog lists only OAuth-capable providers and switches to a guided authorization view while a login runs.
- Add provider search and collapse each provider's four actions into one default action plus an overflow menu.
- Keep all existing Host calls, credential ownership, and cancellation semantics unchanged; this change only re-composes the Settings UI.

## Capabilities

### New Capabilities
- `model-settings`: Layout, entry points, and interaction states of the model settings page.

### Modified Capabilities

None.

## Impact

- `packages/ui/src/settings`: `PiModelCatalogSection`, `DefaultModelCatalogTab`, `PiProviderAuthSection`, plus one pure filtering helper and its test.
- Localization: new `settings.modelProvider.pi.*` and `settings.piAuth.*` strings in `zh-CN` and `en-US`.
- Desktop E2E fixture and script assertions for the OAuth dialog.
- No protocol, Host, or persistence changes: the page continues to read and write the same `piModelsMutate` and `pi/providerAuth` requests.