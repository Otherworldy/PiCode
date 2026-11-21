# PiCode native plugin capabilities

Native plugins call the **PiCode Host API**, without Pi SDK or MCP dependencies. A plugin may also declare `mcpServers`, but those servers provide only standard MCP tools, resources, and MCP Apps. The host does not negotiate or fall back to native capabilities over MCP.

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
- The former MCP-based `ask`/`status` v1 and `backgroundWork` v1 are no longer supported. Move native calls into a Host API entry; keep standard MCP declarations as needed. Capabilities without a production host implementation, such as `backgroundWork`, `turnSignal`, and `review`, are not enabled.

## Invocation protocol

The host starts a separate process per tool invocation. The entry exports `main()` and completes only when the invocation is finished. When run directly by ordinary Node, the entry should start the same `main()`. Use one JSON frame per line on stdin/stdout and send diagnostics to stderr.

| Sender | Frame |
| --- | --- |
| Host | `{ "type": "invoke", "version": 1, "args": {} }` |
| `ask` tool | `{ "type": "ask", "questions": [...] }`, at most once |
| Host | `{ "type": "answer", "result": { "answers": ... } }`; cancellation is `{ "cancelled": true }` in `result` |
| `status` tool | `{ "type": "status", "key": "step", "text": "Checking" }` |
| `status` tool | `{ "type": "progress", "id": "items", "label": "Checking", "current": 1, "total": 3 }` |
| Plugin | `{ "type": "result", "text": "Done" }` or `{ "type": "error", "message": "Failed" }` |

Human answer time is not counted against non-interactive execution budgets. Status and progress are scoped to the invocation, rate-limited, and cleared on completion or abort. The host gates frames according to the contribution's bound `kind`.

## Installation and authorization

Install and enable the plugin, grant its native capabilities in plugin details, then reload the session. Grants bind to the verified installation digest; changed content requires new approval. Revoking access invalidates old invocations. A capability grant is not an OS sandbox. Tool registration depends on the Agent adapter; unsupported runtimes do not fall back to MCP.

See the [Host API specification](specs/picode-native-plugin-host-api.md) for the runtime and acceptance rules.
