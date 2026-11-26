# PiCode native plugin capabilities

PiCode native plugins extend the desktop and paired Web GUI via the unified **Plugin GUI Bridge (`nativePlugin/gui`)** and **PiCode Host API**, and may bundle standard **Pi Agent extensions (`piExtensions`)** in the same `.picode-plugin` package. Standard `mcpServers` remain independent and never serve as a fallback for native GUI surfaces.

- **Two orthogonal layers**: Agent tools, lifecycle hooks, and slash commands live in bundled `piExtensions` via Pi `ExtensionAPI`; cross-client GUI surfaces (`desktop-continuous` and `web-remote-replayable`) live in PiCode native UI contributions.
- **Self-communication vs. host permissions**: Plugin backends (`getPluginGui(pi)` or workspace `runner`) communicate with their own frontend surfaces (`publishState`, `pushStream`, `call`, `openSurface`, `requestInteraction`) without inventing business-specific host permissions. Host capabilities (`workspace.files.read`, `workspace.git.read`, `session.read`, `platform.*`, etc.) are independently granted and enforced against `ui.epoch`.
- **Zero-contribution silence**: Mount points with zero active contributions render `null`.

## Manifest (`.picode-plugin/plugin.json`)

```json
{
  "name": "example-process-plugin",
  "version": "1.0.0",
  "piExtensions": ["extensions/processes.ts"],
  "contributions": {
    "schemaVersion": 1,
    "entries": [
      {
        "id": "process-panel",
        "kind": "ui",
        "version": 1,
        "slot": "workspace.bottomPane.tab",
        "scope": "session",
        "renderer": "native",
        "title": "Processes",
        "actions": [{ "id": "kill", "title": "Stop", "access": "write" }],
        "view": {
          "type": "column",
          "children": [
            {
              "type": "list",
              "each": { "$bind": "processes", "fallback": [] },
              "template": {
                "type": "row",
                "children": [
                  { "type": "text", "text": { "$bind": "$item.command", "fallback": "" }, "tone": "mono" },
                  { "type": "button", "title": "Stop", "action": "kill", "params": { "id": { "$bind": "$item.id" } } }
                ]
              }
            },
            { "type": "log", "streamId": { "$bind": "activeStreamId" }, "maxLines": 500 }
          ]
        }
      }
    ]
  }
}
```

- `piExtensions`: package-relative `.ts`/`.mts`/`.mjs`/`.js` entries validated against directory escape and symlinks.
- Legacy `backgroundProcessSnapshot`, `local-ipc-v1`, `process.stop`, and `process.output` fields are retired and rejected.
- All `panel` (`app.mainView`, `workspace.sidePane.tab`, `workspace.bottomPane.tab`, `app.dialog`, `settings.tab`) and `section` (`session.capsule.section`, `session.header`, `session.tool.renderer`, `session.inline`, `session.interaction`, `session.composer.above`, `workspace.git.actions`, `workspace.todos.actions`, `workspace.files.actions`, `settings.section`) slots support both `native` and isolated `page` renderers; `action` and `mention` (`session.composer.contextProvider`) slots accept `native` only.

See [docs/specs/picode-native-plugin-capabilities.md](specs/picode-native-plugin-capabilities.md) and [docs/specs/picode-native-plugin-host-api.md](specs/picode-native-plugin-host-api.md).
