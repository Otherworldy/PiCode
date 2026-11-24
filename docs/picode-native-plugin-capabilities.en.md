# PiCode native plugin capabilities

Native plugins call the **PiCode Host API**, without Pi SDK or MCP dependencies. A plugin may also declare `mcpServers`, but those servers provide only standard MCP tools, resources, and MCP Apps. The host does not negotiate or fall back to native capabilities over MCP.

After installation and authorization in local Electron, paired Web uses the same window host to open the fixture's panel, capsule, project row, settings section, and standalone page. Both clients can save plugin user configuration and allowlisted host preferences. Check the SDK catalog and the host grant for the current binding. [Dual-renderer ZIP acceptance record](../openspec/changes/add-native-plugin-platform/dual-renderer-zip-acceptance.md)

## Manifest

In `.picode-plugin/plugin.json`, declare `contributions` with `schemaVersion: 1` and an `entries` array:

```json
{
  "id": "report-progress",
  "kind": "status",
  "version": 2,
  "entry": "src/status.mjs",
  "tool": {
    "name": "report_progress",
    "description": "Report progress on the current operation",
    "inputSchema": { "type": "object", "properties": {} }
  }
}
```

- `ask` v2 and `status` v2 use the same executable contribution contract. Each declares its own tool and a relative `.mjs` entry inside the plugin root. Do not declare `server` on native contributions.
- `skill` and `toolPolicy` are declarative: the host loads or evaluates them without launching plugin code.
- `command` is declarative too: only when the plugin is enabled, `command` is granted and the install digest still matches, the host writes `contributions.entries` commands into the already-owned command directory; revocation drops them on the next discovery. Top-level `manifest.commands` and `commands/` keep their behaviour, and the `prompt` kind is not wired. See [declarative command contributions](specs/picode-native-plugin-command-contribution.md).
- The former MCP-based `ask`/`status` v1 and `backgroundWork` v1 are no longer supported. Move native calls into a Host API entry; keep standard MCP declarations as needed. Capabilities without a production host implementation, such as `backgroundWork`, `turnSignal`, and `review`, are not enabled.

## Invocation protocol

The host starts a separate process per tool invocation. The entry exports `main()` and completes only when the invocation is finished. When run directly by ordinary Node, the entry should start the same `main()`. Use one JSON frame per line on stdin/stdout and send diagnostics to stderr.

| Sender        | Frame                                                                                                     |
| ------------- | --------------------------------------------------------------------------------------------------------- |
| Host          | `{ "type": "invoke", "version": 1, "args": {} }`                                                          |
| `ask` tool    | `{ "type": "ask", "questions": [...] }`, at most once                                                     |
| Host          | `{ "type": "answer", "result": { "answers": ... } }`; cancellation is `{ "cancelled": true }` in `result` |
| `status` tool | `{ "type": "status", "key": "step", "text": "Checking" }`                                                 |
| `status` tool | `{ "type": "progress", "id": "items", "label": "Checking", "current": 1, "total": 3 }`                    |
| Plugin        | `{ "type": "result", "text": "Done" }` or `{ "type": "error", "message": "Failed" }`                      |

Human answer time is not counted against non-interactive execution budgets. Status and progress are scoped to the invocation, rate-limited, and cleared on completion or abort. The host gates frames according to the contribution's bound `kind`.

## Installation and authorization

Installing, enabling and granting are separate operations and are shown separately: install result, enable state, per-capability grant state and current runtime availability each get their own row and never stand in for one another.

1. When you install or import a plugin, the host previews the host permissions the package declares, including native UI capabilities listed by ID, version and scope. The confirmation only installs; grants are submitted afterwards as their own step, and "install only" creates no grant.
2. Open the plugin details and approve or revoke each entry. Kind-level capabilities (`ask`, `status`, …) and UI capability IDs (`session.read`, …) are listed as two groups, each with its own grant button.
3. A grant binds to the verified installation digest, the installation instance and the current target workspace. Approvals in several workspaces of the same host are kept side by side and never overwrite each other; capabilities scoped to `app` belong to the whole host, so approving one anywhere applies to every workspace. Changed content, or a reinstall of identical content (even within the same millisecond), marks the affected capabilities as needing review; revoking only clears the current target and leaves other workspaces alone.
4. Shaped native UI grants can only be submitted on the local Desktop: phone remote, remote workspaces and standalone Web hosts are shown as unsupported, while legacy kind-level grants and install management keep their existing behaviour.
5. Install review and plugin details show grant state and runtime availability separately. The local Electron host supports `settings.section.view`, `settings.section.run`, `app.settings.read`, and `app.settings.write`. Paired Web clients use that host's grants. See the [Host shared preferences catalog](specs/host-shared-preferences.md) for the public keys and when changes take effect.

A capability grant is not an OS sandbox. Tool registration depends on the Agent adapter; unsupported runtimes do not fall back to MCP.

## Local workspace reads

Declare `projects.read` in a `project.row` native section on an already opened local workspace. An empty selector returns the catalog revision and bounded project references. The section can subscribe to `projects.changed` for revision-only notifications and declare `projects.list` to read one page of a specific revision. The runner passes `{ revision, offset, limit? }`. See the [project catalog read contract](specs/project-catalog-plugin-read.md) and the [change subscription](specs/project-catalog-plugin-changes.md).

Set the contribution's scope to `workspace` and its renderer to `native`. Use `workspace.files.actions` for the file tree or `workspace.git.actions` for the Git pane. Declare `workspace.section.view` to display the section. An executable section also declares a `runner`, `workspace.section.run`, and its read capability. Set the action's `access` to `write` and `gesture` to `true`. In `requires`, list `workspace.section.run` together with `workspace.files.read` or `workspace.git.read`. The runner can read only during an action started by the user.

File reads provide bounded directory listings, name search, cursor pagination, and text ranges. Git reads provide bounded status and a single-file patch for a workspace-relative path. Select the target workspace on the desktop before granting access. Paired Web clients can use that host's grants. [File read contract](specs/picode-native-plugin-workspace-files.md) · [Git read contract](specs/picode-native-plugin-git-read.md)

File and Git sections can declare `workspace.changed`. After an authorized action starts a runner that supports the event, the host sends invalidations containing only a revision. A later authorized action can reread the bounded view. [Change notification contract](specs/picode-native-plugin-workspace-changes.md)

Use `workspace.todos.actions` with `workspace.todos.read` and `workspace.automations.actions` with `workspace.automations.read`. Each read grant is independent and covers only the public list or run status projection. A to-do section can also declare a direct write action: `access: "write"`, `gesture: true`, and `requires` exactly `workspace.section.run` plus `workspace.todos.complete`. The submitting form declares a `todoId` field, and the host completes that one explicit to-do through its to-do service — no runner and no other field. [Task service read and complete contract](specs/picode-native-plugin-task-services.md)

A to-do section declares `workspace.todos.changed` with `workspace.todos.read`. An automation section declares `workspace.automations.changed` with `workspace.automations.read`. Once an authorized action starts the runner, the window Host sends the matching revision to the desktop or paired Web client. The plugin rereads its bounded list after receiving the revision. [Event wiring](specs/picode-native-plugin-task-services.md#事件与传输cli-接线已交付)

A session row section (`session.row`, `scope: "workspace"`) is mounted on the selected session and may declare session-scoped capabilities: `session.rename`, `session.unread`, `session.pin`, `session.archive`, and `session.deleteArchived`. Actions require `access: "write"`, `gesture: true`, and exactly one session capability in `requires`. Deletion requires a form submission with `confirmDelete: true` and an archived target; active or restored sessions are not deleted. Other payloads contain only the declared `title`, `unread`/`expectedUnreadAt`, `pinned`, or `archived` fields. The CLI freezes the target on open, verifies that the owner lease is unchanged, and sends one private write frame. Receipts are bounded (`ok`, `stale`, or `unknown`) and the host does not retry writes. [Direct write contract](specs/picode-native-plugin-task-services.md#会话行单会话写接线私有-stdio-写帧-nativepluginwritesessionmetadata)

All four capabilities were verified on Electron and paired Web. To restore a session, submit `archived: false` from the selected archived row.

## Session panels

A session panel uses the `session.panel` slot with `scope: "session"` and `renderer: "native"`. `session.panel.view` only authorizes showing the declared static view; it reads no session content and executes no action. A contribution that declares `runner` also needs `session.panel.run`: a real click or form submit runs the bundle's Node entry as your current OS user. That is not an OS sandbox and brings no session content or other host data access. Declare those actions with `access: "write"`, `gesture: true`, and `requires` starting with `session.panel.run`; an action that needs history may add `session.read`, which is issued as that action's own binding. The same `commandId` never runs twice and the transport does not replay writes.

A button or form can declare `submits: "session-input"`, which turns the gesture into one session input instead of running the runner: the client only forwards the gesture against the panel instance handle, and the Host sends the same `sendText` command PiCode sends for its own input - using the declared fields' normalized text (a button uses its fixed `text`) - to the frozen session under the same queueing and steering rules. The Host also derives the attribution marker from that instance handle. A pending queue choice returns `native_panel_input_confirmation_required`; generation changes, session switches, disconnects, or missing grants return stable codes with no retry and no redirection to another session. When no live session exists, only a stored session proven by both its metadata and Pi JSONL path gets a static snapshot without an execution handle. See the [Host API spec](specs/picode-native-plugin-host-api.md).

## Session message actions

The `session.message.actions` slot mounts inside the existing action row of a real conversation message (user rows and assistant text rows): desktop keeps the row hover/focus reveal, narrow layouts without hover show it always. When you open an entry, the client freezes that message's identity into the open target, and the Host re-proves with its own derived (session, workspace, message) that the message still belongs to the same session. If it cannot prove that, the read is refused rather than widened to "any message". The plugin has no entry point for that identity: manifests, views, actions, and `hostRead` payloads can neither read nor change it.

Only **static** contributions are accepted. Entries that declare `runner` are neither listed nor opened. Display uses `session.panel.view` and does not expand read grants. The static entry was verified on Electron and paired Web. See the [message action spec](specs/picode-native-plugin-session-message-actions.md).

## Session tool detail

The `session.tool.detail` slot mounts at the trailing edge of a real tool row's shared summary. When you open an entry, the client freezes both the message identity and the tool call identity from that gesture. The Host first reuses the message action proof to confirm the message belongs to the same session, then checks the same visible projection used by tool content reads to confirm the call belongs to that message. If either proof fails, the read is refused rather than widened to "any tool". The plugin has no entry point for either identity, and the tool detail surface does **not** deliver tool input or results: plugins that need them must separately obtain `session.tools.input` / `session.tools.result`.

This slot also accepts only **static** contributions: entries that declare `runner` are neither listed nor opened. The catalog still reports `supported: false` until the Electron and paired Web ZIP acceptance is complete. See the [tool detail spec](specs/picode-native-plugin-session-tool-detail.md).

## Installed plugin detail

An installed plugin detail section uses `plugins.detail` with `scope: "workspace"` and `renderer: "native"`. It mounts inside the installed plugin detail drawer and has exactly one target: the installed plugin you are viewing. Both `listSections` and `openSection` carry `installedPluginId`, and on open the contribution's plugin ID must equal it, so the drawer never renders another installed plugin's section. `list`, `open`, `invokeSection`, `close`, and asset reads do not accept that field.

Display uses `workspace.section.view`. A runner action requires `access: "write"`, `gesture: true`, and exactly `["workspace.section.run"]` in `requires`. The runner has no read port for the viewed plugin's information. The native section was verified on Electron and paired Web. See the [installed plugin detail spec](specs/picode-native-plugin-plugins-detail.md).

## Session content reads

A session panel can read content parts through six **independent** read grants. The IDs are the
operation names; there is no `grants` array and no grant that covers several of them:

| Read grant ID                  | Reads                              | Returns                                                  |
| ------------------------------ | ---------------------------------- | -------------------------------------------------------- |
| `session.attachments.metadata` | Attachment metadata of one message | File name, MIME, size, opaque attachment reference       |
| `session.attachments.preview`  | One attachment preview chunk       | Bounded base64 chunk                                     |
| `session.attachments.bytes`    | One attachment byte chunk          | Bounded base64 chunk                                     |
| `session.tools.metadata`       | Tool calls of one message          | Tool name, status, result availability, opaque reference |
| `session.tools.input`          | Tool input                         | Structured input; a bounded prefix when oversized        |
| `session.tools.result`         | Tool result                        | Text result; truncated and flagged when oversized        |

To declare them, list the grants you use in the `session.panel` contribution's `capabilities`, and
make the action's `requires` start with `session.panel.run` followed by `session.read` and only the
content grants **that action actually reads**. Actions stay `access: "write"` with `gesture: true`.
`session.read` implies none of the six, and granting one never enables an action that needs another.

The Host owns visibility and limits: only attachment and tool parts of visible messages on the
active branch are projected - no message text, no tool `details`, no asset paths. Message IDs match
the ones `session.read` publishes; attachment and tool references are opaque Host-issued bindings,
and references from an abandoned branch are rejected with `content_reference_not_bound`. A message
lists at most 32 attachments, a chunk is 1..512 KiB, image/PDF preview and plain bytes cap at
20 MiB and 30 MiB (metadata then only reports `exceedsReadLimit`), tool input truncates past 8000
characters and tool results past 16000, and selectors stay under 512 characters. Results expose only
`metadata.pluginPrivate[thisPlugin]`.

The public catalog enables all six read capabilities, and install review lists them individually.
See the [content read contract](specs/picode-native-plugin-content-read.md)
and the [session content fixture](../openspec/changes/add-native-plugin-platform/fixtures/native-session-content/README.md).

## Isolated package pages

Add a UI contribution to `contributions.entries` with `kind: "ui"`, `version: 1`, `slot: "app.page"`, `scope: "app"`, `renderer: "page"`, a stable `id`, a `title`, `page: { "entry": "ui/index.html" }`, and `capabilities: ["app.client.read"]`.

Include the HTML and its resources in the ZIP. Load them using relative URLs and external script or stylesheet elements. The example shows a module sending `ready` and `close` to the host. The frame bridge also accepts `resize`. Never log or persist the instance token. Open granted contributions from **Plugin pages** in a local workspace on Electron or paired LAN Web. See the [worked example](picode-native-plugin-capabilities.md#包内隔离页面).

An isolated page can request the workspace-scoped `platform.select-file` grant. Transfer one `MessagePort` with `selectFileRequest`. After the user confirms in PiCode, Electron opens the workspace picker and paired Web opens the client device picker. The result arrives on the request's port and identifies the source, display name, and managed reference. This entry is available on Electron and paired LAN Web. See the [file selection protocol](specs/picode-native-plugin-page-select-file.md).

On Electron, the same isolated page can open a selected workspace file with the independent `platform.open-workspace-file` grant. Send `openWorkspaceFileRequest` with a request ID, the `referenceId`, and a dedicated `MessagePort`. PiCode shows the selected file's name and requires a trusted confirmation. Paired Web reports `workspace-host-requires-desktop-client`. See the [controlled open protocol](specs/picode-native-plugin-open-workspace-file.md).

An isolated page can request the app-scoped `platform.copy-text` grant and use a dedicated `MessagePort` to copy bounded plain text. PiCode previews the text and rechecks the grant when the user confirms. Electron writes to the system clipboard. Paired LAN Web over HTTP reports that the clipboard is unavailable. See the [copy-text protocol](specs/picode-native-plugin-page-copy-text.md).

See the [Host API specification](specs/picode-native-plugin-host-api.md) and the [native capability specification](specs/picode-native-plugin-capabilities.md) for the runtime and acceptance rules.
