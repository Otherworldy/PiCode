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

## Unified Mount Matrix (4 Containers × 31 Slots)

- **Panel containers (`PluginPaneHost`, `native` & `page`)**: `app.mainView`, `workspace.sidePane.tab`, `workspace.bottomPane.tab`, `app.dialog`, `settings.tab` (`< 768px` viewports adapt side/bottom tabs into full-screen dismissible Sheets).
- **Section & card containers (`PluginSectionHost`, `native` & `page`)**: `session.capsule.section`, `session.header`, `session.tool.renderer` (keeps PiCode `<ToolLayout>` single-line summary & timing shell; plugin content mounts in the expanded body), `session.inline`, `session.interaction`, `session.composer.above`, `workspace.git.actions`, `workspace.todos.actions`, `workspace.files.actions`, `settings.section`.
- **Action & badge items (`PluginActionItems`, `native` only)**: `app.sidebar.nav`, `app.commandPalette`, `workspace.header.actions`, `workspace.menu`, `session.menu`, `session.row.badge`, `workspace.files.menu`, `session.capsule.badge`, `session.tool.actions`, `session.message.actions`, `session.selection.actions`, `session.composer.toolbar`, `session.composer.actionMenu`, `session.composer.modelMenu`, `session.composer.footer`.
- **Mention source (`PluginMentionHost`, `native` only)**: `session.composer.contextProvider`.

### Composer model menu actions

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
