# Spec Delta

## Purpose

约束「模型设置」页面的信息层级与交互入口，让用户在长列表场景下仍能快速确认当前模型、找到供应商，并在同一入口完成 OAuth 登录。

## ADDED Requirements

### Requirement: Summarize the current catalog first

The page SHALL show a summary of the catalog above the provider and model controls.

#### Scenario: Catalog summary is shown
- **WHEN** the model settings page has loaded the Pi catalog
- **THEN** it shows the number of models and providers in the combined configured and available catalog
- **AND** when the local Host reports Pi provider authentication, it also shows how many providers have a stored OAuth credential

#### Scenario: Catalog cannot be summarized
- **WHEN** the catalog is still loading or failed to load
- **THEN** the summary omits the unavailable figures instead of showing zero

### Requirement: Present the default model as the primary control

The page SHALL present the active default model as the primary control and keep auxiliary model settings secondary.

#### Scenario: Default model summary
- **WHEN** a default model is configured
- **THEN** the page shows its provider, model identifier, API, context window when known, and the supported thinking levels
- **AND** the thinking level can be changed from that summary without opening another row

#### Scenario: Change the default model
- **WHEN** the user activates the change action on the default model summary
- **THEN** a picker dialog lists all selectable models with search
- **AND** choosing one writes it as the default model and updates the summary

#### Scenario: No model is configured
- **WHEN** the catalog contains no usable model
- **THEN** the page explains that no model is configured and offers the path to add a provider

#### Scenario: Auxiliary models stay secondary
- **WHEN** the user configures title summarization or context compaction
- **THEN** both settings are grouped below the default model summary and never presented as another default model

### Requirement: Keep provider management scannable

The provider list SHALL stay searchable and show providers from both the configured and available model catalogs.

#### Scenario: Provider rows
- **WHEN** the provider list is shown
- **THEN** each row shows the provider name, its API, whether it is the default provider, and the same deduplicated models offered for that provider in the model picker
- **AND** only providers with a stored configuration offer editing, connection testing, and deletion from the row's overflow menu
- **AND** those configuration actions use only the stored configuration, not models discovered by the runtime

#### Scenario: Runtime provider availability changes after OAuth
- **WHEN** a successful login or logout refreshes the Pi model catalog
- **THEN** provider management shows models reported available by the Host without requiring a settings reopen or writing a provider configuration
- **AND** when the Host stops reporting a model as available and it is not explicitly configured, the model disappears from the row, and a runtime-only provider with no remaining models disappears as well
- **AND** a provider with models still available through another credential remains visible

#### Scenario: Search providers
- **WHEN** the user types in the provider search field
- **THEN** only matching providers remain visible and an empty result explains that nothing matched

### Requirement: Provide a single OAuth entry point

OAuth provider management SHALL be reachable from one entry beside the add-provider action on the provider management page, opening a dialog instead of an always-expanded provider list.

#### Scenario: OAuth dialog contents
- **WHEN** the user activates the OAuth entry
- **THEN** the dialog lists only providers whose reported methods include OAuth, with their credential status
- **AND** providers that already store an API key explain that OAuth sign-in is unavailable and disable the control

#### Scenario: Guided authorization view
- **WHEN** the user starts a login from the dialog
- **THEN** the dialog shows a guided view naming the provider with the authorization link or device code, any provider prompt, progress, and a cancel action

#### Scenario: Authorization settles
- **WHEN** the login completes, fails, or is cancelled
- **THEN** the dialog returns to the provider list, reports a safe result, and refreshes the catalog on success

#### Scenario: Leaving during a login
- **WHEN** the user closes the dialog or dismisses the guided view while a login is running
- **THEN** the login is cancelled and the previous credential state is preserved

### Requirement: Reconcile model availability with external Pi authentication

The Pi runtime SHALL reevaluate registered providers against the Pi credential store on settings catalog reads and workspace presentation catalog reads. Concurrent reads on the same runtime share the active availability check. A failed or cancelled check preserves the last available snapshot. A successful empty snapshot is a valid result. The runtime remains the owner of model availability.

#### Scenario: External Pi CLI login or logout
- **GIVEN** the Desktop local Host has already registered the provider and shares its Pi agent directory with the Pi CLI
- **WHEN** the user signs in or out in the CLI and opens model settings, returns focus to the Desktop window, or switches from settings back to the workspace chat view
- **THEN** the relevant settings or chat view requests a fresh catalog through its existing Host route and reflects the new availability
- **AND** the settings model picker and provider list use the same response, retaining any manually configured entries
- **AND** this refresh does not start sessions, load extensions, or request a network model catalog

### Requirement: Warm extension providers in the background

The Pi runtime SHALL non-blockingly pre-register enabled Pi extension providers in the background when catalog reads or provider authentication lists run before a session opens in a workspace. Pre-registration MUST NOT block initial read responses or run `session_start` hooks.

#### Scenario: Extension provider discovery before opening a session
- **GIVEN** a workspace agent process has not yet opened a Pi session and has an enabled Pi extension that registers an OAuth provider
- **WHEN** the user opens model settings or reads the workspace presentation
- **THEN** the initial read completes without waiting for extension loading
- **AND** once background extension registration completes, the runtime emits a catalog update notification with the newly registered provider and its available models

### Requirement: Push runtime catalog updates and bypass serial queueing

The CLI server SHALL emit a monotonic `pi/modelCatalogChanged` notification whenever the runtime's available or registered catalog changes, and the protocol transport SHALL execute `workspace/readPresentation` outside the session serial queue.

#### Scenario: Runtime refresh or concurrent presentation read
- **WHEN** a session extension refresh, background warmup, or credential change updates the runtime catalog, or `workspace/readPresentation` runs while session loading occupies the serial queue
- **THEN** `workspace/readPresentation` completes without waiting behind queued session requests
- **AND** active Desktop chat selectors, settings lists, and OAuth provider lists update from the pushed snapshot without switching sessions or allowing stale reads to overwrite newer snapshots

### Requirement: Keep the layout honest about host capability

The page SHALL only offer provider authentication where the local Desktop Host supports it.

#### Scenario: OAuth entry is unavailable
- **WHEN** the settings view is not backed by the local Desktop Host
- **THEN** the OAuth entry is not shown and the model catalog remains readable