# PiCode Native Plugin Capabilities

PiCode native plugins extend the desktop and paired Web GUI via the unified **Plugin GUI Bridge (`nativePlugin/gui`)** and **PiCode Host API**, and may bundle standard **Pi Agent extensions (`piExtensions`)** in the same `.picode-plugin` package. Standard `mcpServers` remain independent and never serve as a fallback for native GUI surfaces.

- **Two orthogonal layers**: Agent tools, lifecycle hooks, and slash commands live in bundled `piExtensions` via Pi `ExtensionAPI`; cross-client GUI surfaces (`desktop-continuous` and `web-remote-replayable`) live in PiCode native UI contributions.
- **Self-communication vs. host permissions**: Plugin backends (`getPluginGui(pi)` or workspace `runner`) communicate with their own frontend surfaces (`publishState`, `pushStream`, `call`, `openSurface`, `requestInteraction`) without inventing business-specific host permissions. Host capabilities (`workspace.files.read`, `workspace.git.read`, `session.read`, `platform.*`, etc.) are independently granted and enforced against `ui.epoch`.
- **Zero-contribution silence**: Mount points with zero active contributions render `null`; `native` root nodes whose `when` evaluates falsy omit outer wrappers and dividers; dynamic `badge` action triggers (such as `session.composer.toolbar`) stay hidden when empty.

## Manifest (`.picode-plugin/plugin.json`) & Localization (`i18n`)

Top-level manifest metadata and contributions support full localization (`zh-CN`, `en-US`, and up to 32 locale tags per map), plus `toolLabels` for agent tools registered by bundled `piExtensions`:

```json
{
  "name": "example-process-plugin",
  "version": "1.0.0",
  "displayName": "Background Processes",
  "displayNameI18n": {
    "en-US": "Background Processes",
    "zh-CN": "后台进程"
  },
  "description": "Manage background shell processes with live log streaming.",
  "descriptionI18n": {
    "en-US": "Manage background shell processes with live log streaming.",
    "zh-CN": "管理后台命令进程并实时查看流式输出日志。"
  },
  "piExtensions": ["extensions/processes.ts"],
  "toolLabels": {
    "process_start": {
      "title": "Start process",
      "titleI18n": { "en-US": "Start process", "zh-CN": "启动进程" }
    }
  },
  "contributions": {
    "schemaVersion": 1,
    "entries": [
      {
        "id": "composer-processes",
        "kind": "ui",
        "version": 1,
        "slot": "session.composer.toolbar",
        "scope": "session",
        "surfaceId": "capsule",
        "targetSurfaceId": "process-logs",
        "renderer": "native",
        "title": "Processes",
        "titleI18n": { "en-US": "Processes", "zh-CN": "进程" },
        "icon": "terminal",
        "badge": { "$bind": "badge", "fallback": "" },
        "view": { "type": "badge", "label": { "$bind": "badge", "fallback": "" }, "tone": "neutral" }
      },
      {
        "id": "process-logs",
        "kind": "ui",
        "version": 1,
        "slot": "workspace.sidePane.tab",
        "scope": "session",
        "surfaceId": "process-logs",
        "renderer": "native",
        "title": "Processes",
        "titleI18n": { "en-US": "Processes", "zh-CN": "进程" },
        "icon": "terminal",
        "actions": [
          { "id": "selectProcess", "title": "Select process", "titleI18n": { "en-US": "Select process", "zh-CN": "选择进程" }, "access": "read", "requires": [] },
          { "id": "stop", "title": "Stop", "titleI18n": { "en-US": "Stop", "zh-CN": "停止" }, "access": "write", "requires": [], "gesture": true }
        ],
        "view": {
          "type": "column",
          "gap": "none",
          "children": [
            {
              "type": "row",
              "density": "toolbar",
              "gap": "xs",
              "wrap": true,
              "when": { "$bind": "hasMultiple" },
              "children": [
                {
                  "type": "list",
                  "direction": "row",
                  "wrap": true,
                  "gap": "xs",
                  "each": { "$bind": "processes", "fallback": [] },
                  "template": {
                    "type": "button",
                    "title": { "$bind": "$item.displaySummary", "fallback": "" },
                    "action": "selectProcess",
                    "tone": "ghost",
                    "active": { "$bind": "$item.selected" },
                    "size": "xs",
                    "params": { "id": { "$bind": "$item.id" } }
                  }
                }
              ]
            },
            {
              "type": "log",
              "presentation": "panel",
              "running": { "$bind": "activeRunning" },
              "streamId": { "$bind": "activeStreamId", "fallback": "none" },
              "maxLines": 2000
            }
          ]
        }
      }
    ]
  }
}
```

- **`piExtensions`**: package-relative `.ts`/`.mts`/`.mjs`/`.js` entries (up to 16) validated against directory escape and symlinks.
- **`toolLabels`**: optional map (up to 64 entries) providing localized tool summary labels so plugins do not need to override `session.tool.renderer` just to localize tool titles.
- **Dynamic & declarative `$i18n`**: display fields (`text`, `status.label`, `badge.label`, `button.title`, `list.emptyText`, `table.columns[]`, `form` labels/placeholders/submitTitle), `$bind.fallback`, and runtime state values published via `gui.publishState(...)` support `{ "$i18n": Record<string, string>, "params"?: Record<string, PluginUiBindable<PluginUiScalar>> }`. Desktop and paired mobile clients resolve the active locale independently from the same shared state.
- **Retired contracts**: `backgroundProcessSnapshot`, `local-ipc-v1`, `process.stop`, and `process.output` are retired and rejected during manifest validation.

## Declarative `PluginUiNode` Primitives

All 13 approved node types support `when: { "$bind": string, "fallback"?: boolean }`:

- `text`: `text` (literal / `$i18n` / `$bind`), `tone` (`default | subtle | subtlest | mono`), `size` (`sm | base`), `weight` (`normal | medium`), `clamp` (`1 | 2 | 3`), `strikethrough` (boolean or `$bind`), `elapsedSince` (`$bind` timestamp in ms for client-side second ticking).
- `status` / `badge`: `label` (literal / `$i18n` / `$bind`), `tone` (literal or `$bind`: `neutral | info | warning | danger | success`).
- `icon`: `name` (literal or `$bind` from `terminal | cpu | activity | stop | play | logs | refresh | trash | clock | check | alert | chevronRight | lightbulb | layout | target | listChecks`), `tone`.
- `stepGlyph`: `status` (literal or `$bind` from `pending | in_progress | inProgress | completed`), rendering PiCode's 14px step indicator (hollow ring / animated running arc / solid green check).
- `collapsible`: `header` (`PluginUiNode`), `body` (`PluginUiNode`), `variant` (`section | composerDrawer`), `defaultOpen` (boolean), `persistKey` (optional non-empty string, up to 128 characters; remembers the open state on this client for session-scoped root nodes in `session.capsule.section`).
- `row` / `column`: `gap` (`none | xs | sm | md`), `justify` (`start | between | end`), `align` (`start | center | stretch`), `density` (`default | compact | header | item | toolbar`), `grow`; `row` also accepts `wrap` and click interactions (`action`, `params`, `openSurface`).
- `list`: static `items` or dynamic `each` + `template` (`$item` scope), `direction` (`column | row`), `wrap`, `gap` (`none | xs | sm`), `emptyText`.
- `table`: `columns` (supports `$i18n`), `rows`.
- `log`: `streamId` or static `lines`, `maxLines` (`1..5000`), `presentation` (`card | panel` for full-height frameless pane logs), `running`.
- `form`: `fields`, `submitAction`, `submitTitle`, `submits?: "session-input"`, `textField`.
- `button`: `title`, `action`, `tone` (`default | primary | destructive | ghost`), `size` (`xs | sm`), `icon`, `active` (boolean or `$bind`, highlights active selection via `aria-pressed` & `bg-selected`), `disabled`, `params`, `openSurface`, `submits`, `adds`.

## Session Mode Plugins, Dynamic `toolPolicy`, and Review Holds

Plugins can declare host-arbitrated session modes and mode-scoped tightening policies in `.picode-plugin/plugin.json`:

- **Declarative modes (`kind: "mode"`)**: supports `modeId`, `title`/`titleI18n`, `description`/`descriptionI18n`, `icon`, `exclusive` (default `true`), `exclusiveGroup` (default `"session-mode"`), optional `slashCommand` (e.g. `"plan"`), and optional static `promptSection`. Pre-selected draft modes activate atomically via `createSession.config.activePluginMode` before the first turn; zero enabled mode plugins render zero extra Composer UI.
- **Dynamic `toolPolicy` (`whenMode` / `readOnly`)**: `whenMode` binds a policy to a `modeId` in the same plugin so it applies only while active; `readOnly: true` allows only built-in read-only tools plus whitelisted plugin `tools`; any active policy automatically blocks nested bypass entries (`codemode`, `node_repl`/`js`, `picode_subagent`).
- **Pi Extension mode & review-hold API (`pi.gui`)**: `getActiveMode()`, `onModeChange((active, modeId) => ...)`, `requestModeChange(modeId | null)` (scoped to the plugin's own mode), and `beginReviewHold(holdId, { modeId? })` / `settleReviewHold(holdId)` (auto-settled on mode exit, global Stop, or plugin revocation).

### Tool visibility and branch-local panels

Install the [branch-plan example directory](../apps/picode-cli/packages/bootstrap/test/fixtures/branch-plan). Before approval the model sees `plan_submit`; the user's approval writes a version-1 snapshot, exits Plan mode, and selects only `plan_progress` via `toolVisibility.set(["plan_progress"])`. This affects only this package's tool declarations, not execution policy. `clear()` restores defaults, `set([])` hides all of its tools, and `pending` means assembly is incomplete.

On `branchState.onChange`, re-read `read("plan",[1])`. An empty branch requires an empty panel, not an approval. Pass the returned `branch` to asynchronous writes; on `stale_branch` discard and read again. Do not replace an incompatible schema. Existing Pi custom entries remain readable through their original API: migrate explicitly on the selected branch into your own key; never rewrite history or inherit approval from a parent session.

## Unified Mount Matrix (4 Containers × 31 Slots)

- **Panel containers (`PluginPaneHost`, `native` & `page`)**: `app.mainView`, `workspace.sidePane.tab`, `workspace.bottomPane.tab`, `app.dialog`, `settings.tab` (`< 768px` viewports adapt side/bottom tabs into full-screen dismissible Sheets).
- **Section & card containers (`PluginSectionHost`, `native` & `page`)**: `session.capsule.section`, `session.header`, `session.tool.renderer` (keeps PiCode `<ToolLayout>` single-line summary & timing shell; plugin content mounts in the expanded body), `session.inline`, `session.interaction`, `session.composer.above`, `workspace.git.actions`, `workspace.files.actions`, `settings.section`.
- **Action & badge items (`PluginActionItems`, `native` only)**: `app.sidebar.nav`, `app.commandPalette`, `workspace.header.actions`, `workspace.menu`, `session.menu`, `session.row.badge`, `workspace.files.menu`, `session.capsule.badge`, `session.tool.actions`, `session.message.actions`, `session.selection.actions`, `session.composer.toolbar`, `session.composer.actionMenu`, `session.composer.modelMenu`, `session.composer.modelPopup`, `session.composer.footer`.
- **Mention source (`PluginMentionHost`, `native` only)**: `session.composer.contextProvider`.

### Composer model menu actions

Use `session.composer.modelPopup` for a row directly below the model name in the compact Composer popup. Each native action adds one row. The full menu remains separate. Both slots share workspace/session scoping, `frozenContext.modelMenu`, and the selection and confirmation rules below. Popup actions remain accessible without effort levels or Fast mode. A check mark indicates the selected configured model. Older hosts may not recognize this slot.

Each `native` contribution to `session.composer.modelMenu` adds one action to the Composer model menu. The host renders its text and icon from `title`, `titleI18n`, and `icon`. A simple native node satisfies the manifest's required `view` field.

- `scope: "workspace"` is available in new-session drafts and existing sessions. The host always dispatches it to the workspace without a session ID.
- `scope: "session"` appears only when the Composer has a session and dispatches to that session.
- Set `targetSurfaceId` to open a `native` or `page` panel or dialog from the same plugin. If you omit it, the host calls `actions[0].id`, falling back to the contribution `id` when no actions are declared. Implement the method in a workspace `runner` or register it with `gui.onCall` in the session extension.

A successful action can return `{ "kind": "selectModel", "providerId": "my-provider", "modelId": "my-model" }`. PiCode checks that the model is still available in the current Composer. It then shows the selected model in the picker and uses that selection for the next message.

This `.picode-plugin/plugin.json` adds an action that opens a workspace dialog.

```json
{
  "name": "example-model-notes",
  "version": "1.0.0",
  "contributions": {
    "schemaVersion": 1,
    "entries": [
      {
        "id": "open-model-notes",
        "kind": "ui",
        "version": 1,
        "slot": "session.composer.modelMenu",
        "scope": "workspace",
        "renderer": "native",
        "title": "Model notes",
        "titleI18n": { "zh-CN": "模型备注" },
        "icon": "lightbulb",
        "targetSurfaceId": "model-notes",
        "view": { "type": "text", "text": "Model notes" }
      },
      {
        "id": "model-notes",
        "kind": "ui",
        "version": 1,
        "slot": "app.dialog",
        "scope": "workspace",
        "renderer": "native",
        "title": "Model notes",
        "view": { "type": "text", "text": "Choose a model that fits the task." }
      }
    ]
  }
}
```

## Isolated Pages (`renderer: "page"`), `guiBridge`, and Untrusted HTML Preview

Any `panel` or `section` slot accepts `"renderer": "page"` with `"page": { "entry": "ui/index.html" }` (sandboxed `allow-scripts`, opaque `"null"` origin, strict CSP, per-instance token). Sending `{ type: "ready", guiBridge: true }` with a transferred `MessagePort` connects the isolated page to `nativePlugin/gui` (the host also pushes read-only `{ type: "hostAppearance", theme: "light" | "dark", locale }` frames on connect and whenever theme/locale changes):
- Page → Host: `guiSubscribe`, `guiCall`, `guiOpenSurface`, `guiRegisterHtmlPreview`
- Host → Page: `guiState`, `guiStream`, `guiCallResult`, `guiPreviewConfig`, `guiRegisterHtmlPreviewResult`

Bundle `@picode/plugin-sdk/page` with your page and call `connectPage({ onEvent })` instead of implementing the handshake. State is per surface; bounded logs are shared within the plugin’s corresponding workspace/session scope. Replace the log tail on `reset`. `supportsJobs` only describes the page bridge; the Host still checks each job action. A `request_timeout` is a missing receipt, not proof that a write failed. Disposing or reopening a page does not replay calls.

See the [compiled SDK examples](../apps/picode-cli/packages/plugin-sdk/examples/observation/) and the [subscribing runner](../apps/picode-cli/packages/bootstrap/test/fixtures/session-history-sidebar/runner.mjs). The separately granted `session.status.read` takes `{}` and returns only `{state:"busy"|"idle"}`. History access does not grant status access. A status invalidation is not a receipt for a plugin execution.

| Target | Status and history changes |
| --- | --- |
| Local Desktop | Only a mounted, live session with a granted reader, wired producer and negotiated runner receives notifications. |
| Paired Web | Same Host and grants; remount and read the current value on reconnect, without replaying actions. |
| SSH, cold session, old Host | No local-path fallback or synthetic notification. Old Hosts cannot negotiate availability. |

Use `page.queryApi({ kind: "capability", id: "platform.copy-text", versions: [1] })` to check the current page. A granted Desktop copy still requires a gesture (`gesture_required`); paired LAN Web without a clipboard endpoint cannot borrow the Desktop clipboard. The Host checks the actual action separately. Session mounts are bound independently; do not probe by sending a write to an old Host.

For plugins that preview untrusted HTML inside a nested sandbox (e.g. `picode-ui-design`):
- Declare `capabilities: ["platform.untrusted-html-preview"]` (workspace scope) and optional `page.previewBridge` (`.js` asset located within the `page.entry` directory, served with `Cross-Origin-Resource-Policy: cross-origin`).
- When granted, only the authorized instance receives `previewBridgeToken`, `guiPreviewConfig`, and narrows the outer page CSP `frame-src`/`child-src` to a **dedicated third HTTP origin** (loopback `127.0.0.1:0` on Desktop, pairing LAN port on Mobile Web); all other outer page CSP directives remain strictly locked (`script-src 'self'`, `style-src 'self'`, `connect-src 'none'`).
- HTML bytes (`<= 2 MiB`, bounded LRU `<= 4` entries per instance, cleared on close/generation/revocation) live strictly in the CLI Host and are read via single-use 256-bit `previewToken` URLs under an offline self-contained preview CSP (`sandbox allow-scripts allow-modals; default-src 'none'; script-src 'unsafe-inline' <previewOrigin> data: blob:; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'`). Expired doc tokens serve a minimal zero-inline-script page (`/preview/gone.js`) posting `{ type: "plannotator-frame-gone" }` for automatic re-registration.
- **Residual boundary**: Because the outer plugin page runs in an opaque `"null"` origin, preview responses omit `frame-ancestors`/`X-Frame-Options` and rely on 256-bit short-lived capability tokens, header-level `sandbox` (without `allow-same-origin`), and zero network egress.

## Workspace-Scoped Primitives (Layered Config, Scoped File Write, Model Completion & Async Jobs)

- **Layered config (`plugin.config.read` / `plugin.config.write` + `pi.gui.readConfig()`)**: Reads merged non-sensitive `userConfig` values and per-key sources (`default | user | workspace`), strictly omitting `sensitive: true` fields; `plugin.config.write` writes only the workspace override layer while keeping `plugin.settings.*` private KV storage unchanged. Bundled `piExtensions` get built-in read-only `await gui.readConfig()`.
- **Path-constrained file access (`workspace.files.read` / `workspace.files.write`)**: `workspace.files.write` requires normalized relative `pathPrefixes` constraints in manifest and persisted grants (prefix expansion triggers re-review); `workspace.files.read` accepts optional `pathPrefixes`. The host enforces traversal/`.git`/reserved-name/per-segment `lstat` symlink checks, bounded `list` & `readBatch` (with SHA-256 digests), atomic optimistic-concurrency `applyBatch` (`expectedSha256` / `expectedMissing`), a shared per-workspace lock (`gui.withWorkspaceFileLock`), and lightweight `guiWorkspaceInvalidated` notifications across Desktop and paired Mobile Web.
- **Governed background model completion (`app.models.complete`, cross-scope `app.models.read`, `execution: "job"`)**: `workspace` contributions may declare read-only `app.models.read` alongside `app.models.complete` (`scope: "workspace"`, `access: "write"`), backed by the host model runtime with concurrency = 1 per `(pluginId, workspaceKey)`, sliding rate limits, 128 KiB prompt cap, 60s timeout, immediate abort on revoke/detach, body-free `info` audit logs, and shared access via `pi.gui.completeModel()`. Long-running actions declare `"execution": "job"` and execute over `guiStartJob` / `guiGetJob` / `guiCancelJob` + `guiJobUpdated` (90s runner lease + 5-minute result retention for Mobile Web reconnect).
- **Tail system prompt coalescing**: `picode-system-prompt-coalesce` runs at the end of `before_agent_start` to deterministically fold dynamic `event.systemPromptOptions.sections` into a single head system message without overwriting sibling plugins or breaking native caching when no dynamic sections exist.

See [docs/specs/picode-native-plugin-capabilities.md](specs/picode-native-plugin-capabilities.md) and [docs/specs/picode-native-plugin-host-api.md](specs/picode-native-plugin-host-api.md).


#### First-input references: migrating a session provider

Install [context-tickets](../apps/picode-cli/packages/plugin-sdk/examples/context-tickets/), search for `@42`, and expand the chip to inspect version v2 before sending. Removing it or switching composers does not deliver anything. Instead of returning a legacy session `payload`, declare `contextReferenceVersion: 1` and two read-only runner actions: `searchReferences` for candidates and `previewReference` for versioned text. Workspace providers also work before a conversation exists. If the preview cannot be reverified, the user must select it again or remove it; do not silently substitute the latest version.

### Recoverable session execution

The [review ZIP example](../apps/picode-cli/packages/plugin-sdk/examples/review-run/) uses a workspace runner. Request `session.execution.create`, `bind`, `submit`, `read` and `cancel` independently. Legacy creation/input grants do not authorize execution. Only use a session the plugin created or the user explicitly handed over from the session menu; a bare ID is not a grant. Submission can incur model charges.

Persist a UUIDv7 attempt key **before** each action. Create returns a session reference. Save the reference, the exact text (up to 16 KiB) and a new submission key before submitting. After a lost ACK use `lookup` with that session reference and original key, never a fresh key. Keys last 24 hours. Changed parameters conflict; expiry or insufficient evidence is not permission to resubmit. Use `get/changes/wait` and refresh the snapshot on cursor reset. A wait timeout (up to 15 seconds) does not stop the agent. Read only the bounded (16 KiB) output identified by its result reference. Cancellation must target this execution; never turn `cannot_cancel` into a session-wide stop.

After building the CLI, desktop and Web assets, run `pnpm exec tsx packages/desktop/scripts/native-plugin-context-e2e.mjs --public-apis` from the repository root to pack and install the example and exercise both authenticated clients across a Host restart.

### Durable review decisions

In a workspace runner, request `plugin.decisions.write` to register, replace or withdraw a proposal and `plugin.decisions.read` to get a receipt or page through pending decisions. Use the version-1 shapes in [review-run](../apps/picode-cli/packages/plugin-sdk/examples/review-run/runner.mjs). Save the business key, content version and decision reference. Replacing a pending version requires its original reference in `replaces`. Registering different content under the same version conflicts.

Only the trusted **Review pending decisions** controls can answer the version shown. A decision does not approve tools or submit a task. Deduplicate the receipt ID in the plugin’s own business state. On reopen, read the existing receipt instead of advancing the workflow again.

### Structured completion, private revisions and Git HEAD

Negotiate version 2 of the respective capability. Send `{version:2,op:"completeObject",providerId,modelId,prompt,schema}` to the workspace runner's app.models.complete port. The root is a closed object (properties, required, additionalProperties:false). Nested closed objects, arrays with items, and string/boolean/integer/number/null are supported; no references or other keywords. Limits: 8 KiB schema, depth 5, 64 nodes, 24 properties/object, 128 items/array, 16 KiB result and at most 4096 output tokens. Native structured output only; invalid_schema, unsupported_model and invalid_output are distinct. No repair call; quotas are shared with text completion.

Read private settings with {version:2} for values and a revision. Write with {version:2,expectedRevision,set,clear}; a conflict changes nothing and returns no stored values. Re-read before deciding whether to merge. Legacy requests keep their shapes. Versioned access upgrades the same document; stop writers, back up, and explicitly export scalar values before downgrading. Git's {view:"head"} takes no ref or directory; branch/detached/unborn/unavailable describe the observed commit, not the working tree.

### Navigate on the client that requested it

`navigation.open` is not read permission. A contribution also needs the source permission: `session.read` for sessions/messages, prefix-scoped `workspace.files.read` for files, or `workspace.git.read` for a diff. In the button handler, check the route before requesting a reference:

```js
const api = await page.queryApi({ kind: "capability", id: "navigation.open", versions: [1] });
if (api.status !== "gesture_required") return;
const ref = await page.issueResource({ kind: "file", path: "docs/notes.txt" });
if (ref.kind === "reference") {
  await page.openResource({ resourceRef: ref.resourceRef, startLine: 2, endLine: 3 });
}
```

Confirmation in the Host opens the destination **only on this client**. Files open as revalidated snapshots, not in a system application. Sessions and messages use the session frozen at page open; a diff is tied to its file, staging state and observed version. References last at most five minutes. Select again after a page change, revocation, file replacement or content change. An old Host, unpaired Web client or SSH workspace does not fall back to a local open.

An existing `app.commandPalette` contribution can declare a stable `commandId` such as `locate-message`. There is no default binding: the user chooses a key in shortcut settings. A legacy `shortcut` is display text only. Both input methods use the same action and authorization; uninstall, disable, a session mismatch, IME composition or an ineligible focus must not dispatch to another target. Compatible upgrades from the same proven origin retain bindings; another source with the same package name does not inherit them. The command palette works without a physical keyboard.

### Workspace operations and their lifetime

| Goal | Declaration and first call | Retry and retirement |
| --- | --- | --- |
| Manually run an existing automation | Authorize both `workspace.automations.read` and `workspace.automations.runNow`. Select a task from the workspace list, call `page.issueResource({kind:"automation",automationId})`, then request trusted confirmation with `page.openResource({resourceRef,actionKey})`. | Save the UUIDv7 action key **before** submitting. After reconnecting, obtain a fresh reference to the original task and use `page.lookupAutomation({resourceRef,actionKey})`: lookup does not dispatch. An `accepted` receipt and `runRef` mean admitted, not finished. Reusing the key with a different target conflicts. Never automatically replace an expired or unverifiable key. |
| Read the Git baseline | Negotiate `workspace.git.read` version 2 and send `{view:"head"}` with no directory, ref, command or range. | Distinguish a branch, detached HEAD, an unborn branch and unavailable. A non-repository has no invented commit. Use only negotiated readers on older Hosts. |
| Observe readable files | Subscribe to `workspace.files.changed` and declare and obtain non-empty `pathPrefixes` for `workspace.files.read`. When the event query is `available`, the runner sends `{op:"changes"}` and passes each returned `cursor` back unchanged. | Only relative paths within the granted prefixes are delivered. A move across the boundary exposes only its visible end. Reread on `reset` after overflow, interruption or a stale cursor. Use `{op:"changes",close:true}` to release. Revoked or retired subscriptions cannot deliver queued results. Legacy `workspace.changed` remains pathless. |
| Index without opening a panel | One workspace runner contribution declares `activateOnWorkspace:"index"` and a matching non-gesture, non-job action. Its permissions are restricted to workspace file/Git reads and private settings reads/writes. | After the desktop opens and prepares the workspace, the Host attempts activation at most once per plugin per enabled generation. Refresh and paired reconnect do not start it again. The ten-second action is cancellable. Undeclared plugins do not start; failed actions are not retried in the background. Store checkpoints in the existing private store. |

The [installable review-run example](../apps/picode-cli/packages/plugin-sdk/examples/review-run/) includes client-local navigation, manual task selection, Git HEAD, file observation and a [no-panel indexer](../apps/picode-cli/packages/plugin-sdk/examples/review-run/index.mjs). With the local CLI, Desktop and Web built, `pnpm exec tsx packages/desktop/scripts/native-plugin-context-e2e.mjs --public-apis` builds a ZIP from those sources, installs it, pairs a client and verifies delivery without real model credentials. If a query reports an unsupported or ungranted operation, disable it rather than probing with a business call. Manual receipts are added to the existing `v2/tasks-index.sqlite` in the run-claim transaction. To roll back, stop writers and back up the original database; do not delete existing runs.
