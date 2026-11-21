# PiCode native plugin capabilities (author guide)

A PiCode plugin can reach host questions, status, background work, model catalog, session modes and tool restrictions with only a manifest and an MCP server. No Pi `ExtensionAPI`, and no in-process code loading.

The behavior contract, state owners and failure semantics live in [`docs/specs/picode-native-plugin-capabilities.md`](specs/picode-native-plugin-capabilities.md).

## Manifest

Add `contributions` to `.picode-plugin/plugin.json` at the package root. PiCode reads the compatibility path `.zcode-plugin/plugin.json` only if the canonical file is absent. If both exist, PiCode uses `.picode-plugin/plugin.json` alone without merging fields. The host reports an error if the canonical manifest is invalid.

```json
{
  "name": "my-plugin",
  "version": "1.0.0",
  "mcpServers": { "app": { "command": "node", "args": ["server.mjs"] } },
  "contributions": {
    "schemaVersion": 1,
    "entries": [
      { "id": "ask", "kind": "ask", "version": 1, "server": "app" },
      { "id": "status", "kind": "status", "version": 1, "server": "app" },
      { "id": "jobs", "kind": "backgroundWork", "version": 1, "server": "app" },
      {
        "id": "models",
        "kind": "modelCatalog",
        "version": 1,
        "providerName": "acme",
        "server": "app"
      },
      {
        "id": "guard",
        "kind": "toolPolicy",
        "version": 1,
        "tools": ["write", "edit"],
        "pathPatterns": ["designs/*.html"],
        "denyShell": true
      },
      {
        "id": "mode",
        "kind": "mode",
        "version": 1,
        "modeId": "design",
        "title": "Design",
        "exclusive": true,
        "promptSection": "Only produce self-contained HTML under designs/."
      },
      { "id": "signals", "kind": "turnSignal", "version": 1, "maxContinuations": 1 },
      {
        "id": "checklist",
        "kind": "command",
        "version": 1,
        "title": "Checklist",
        "prompt": "Walk the checklist."
      }
    ]
  }
}
```

| `kind`               | Host version | Notes                                                                                                             |
| -------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------- |
| `command` / `prompt` | 1            | Commands and prompt templates. Not honored by the host yet: reported as unsupported.                              |
| `skill`              | 1            | Plugin-relative skill root; added to session skill paths when granted and the digest matches.                     |
| `ask`                | 1            | Native questions and confirmation through the host pending interaction; continues across clients.                 |
| `status`             | 1            | Namespaced status and bounded progress.                                                                           |
| `mode`               | 1            | Session mode; not honored by the host yet (unsupported).                                                          |
| `toolPolicy`         | 1            | Tighten only: tool names plus canonical path whitelist and shell denial.                                          |
| `turnSignal`         | 1            | Continuation budget, `maxContinuations` 0–3.                                                                      |
| `backgroundWork`     | 1            | Background work items; `stop` uses the same connection. Listing, logs and wake are not projected by the host yet. |
| `review`             | 1            | Review handoff. The host port is not wired; reported as unsupported.                                              |
| `modelCatalog`       | 1            | Model catalog candidates. The host catalog write port is not wired; reported as unsupported.                      |

Validation degrades per entry: an unknown `schemaVersion` rejects the whole block; a `version` above the host version is an error or, when `required: false`, a warning and the entry is skipped; duplicate `id`s and `server` names missing from `mcpServers` drop that entry while the rest stay active.

## Grants

- When you install a PiCode plugin in Settings, review the host capabilities requested by the package and its dependencies. Choose **Install and grant** or **Install only**. You can revoke grants later in the installed plugin's details.
- Eligible sources include published ZIPs with host-verified SHA-256 digests, bundled official plugins, and snapshots created by importing a local ZIP or directory. Digests verify content integrity.
- A grant is bound to the installed-tree digest. Upgrading, downgrading, reinstalling or editing the directory turns the state into `stale_digest` and needs a fresh confirmation.
- Revoking takes effect inside the running session: new requests get `plugin_capability_revoked` (also in `error.data.code`), pending questions of that plugin are settled, and a reconnected channel still answers revoked instead of `Method not found`.
- A grant is not a sandbox: the MCP server still runs as your user.

## Extension methods on the same connection

The host reuses the MCP connection Pi already opened; it never starts a second server. Methods use the `picode/` prefix:

- Host to plugin: `picode/handshake`, `picode/modelCatalog/refresh`, `picode/backgroundWork/stop`.
- Plugin to host (requests): `picode/ask`, `picode/review/open`, `picode/continue`, `picode/backgroundWork/upsert`, `picode/backgroundWork/remove`.
- Plugin to host (notifications): `picode/status`, `picode/progress`, `picode/backgroundWork/changed`, `picode/result`.

`handshake` carries the host-derived `pluginId`, `sessionId`, `workspaceIdentity`, `epoch` and granted capabilities. Ids the plugin sends back are not credentials. Every other MCP method (tools, resources, subscriptions, OAuth) keeps its behavior.

The `handshake` reply must include `version: 1` and a string-array `capabilities`. Missing or malformed fields, or any other version, leave dynamic capabilities disabled. The host enables only the intersection of granted and plugin-supported capabilities; host-initiated model catalog refresh and background-work stop requests also require negotiation on that connection generation. Ungranted capabilities answer `plugin_capability_not_granted`.

Limits: 64 status keys, 32 progress entries, 20 events per second, 64 work items. Excess data is dropped rather than projected without bound.

Server names are generated as `plugin_<name>_<server>_<hash>`: Pi's `registerMcpServer` only accepts `[A-Za-z0-9_-]`, so the earlier `plugin:<name>:<server>` form was rejected at the SDK boundary. Connection names carry no source, so only one plugin of a given name gets a connection, and its owner (`pluginId`) is pinned to that connection across reconnects; a later binding that does not match is simply not attached.

## Sample package

`apps/picode-cli/packages/pi-host/test/fixtures/native-capabilities/` is a runnable sample: manifest plus stdio MCP server covering questions, status, model catalog, background stop and tool policy. The integration test drives it through a real child process and Pi's own MCP client on one connection.

## Status

- Verified (unit/sample): manifest validation, install digest, grant and revoke, capability routing, tool policy, question/status/progress wiring, the hosted MCP Apps read and tool-call channel.
- Not verified: a real published package end to end in Desktop, cross-client questions, review handoff and model catalog writes, non-Windows platforms.
