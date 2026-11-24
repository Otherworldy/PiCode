"""Build the no-MCP workspace session creation acceptance fixture."""

import json
import sys
from pathlib import Path
from zipfile import ZipFile, ZipInfo


def build(destination):
    run = "workspace.section.run"
    create = "session.create"
    action_ids = ["create-default", "create-mode"]
    manifest = {
        "name": "native-workspace-session-create-probe",
        "version": "1.0.0",
        "contributions": {"schemaVersion": 1, "entries": [{
            "kind": "ui", "version": 1, "id": "session-create",
            "slot": "workspace.automations.actions", "scope": "workspace",
            "renderer": "native", "title": "插件创建会话验收",
            "capabilities": ["workspace.section.view", run, create],
            "actions": [
                {"id": action, "title": title, "access": "write",
                 "gesture": True, "requires": [run, create]}
                for action, title in zip(action_ids, ["创建默认会话", "按模式创建"], strict=True)
            ],
            "view": {"type": "list", "items": [
                {"type": "button", "action": action_ids[0], "title": "创建默认会话"},
                {"type": "form", "submitAction": action_ids[1],
                 "fields": [{"type": "text", "id": "mode", "title": "会话模式"}]},
            ]},
        }]},
    }
    destination.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(destination, "w") as output:
        output.writestr(ZipInfo(".picode-plugin/plugin.json"), json.dumps(manifest, ensure_ascii=False))
    print(destination)


if __name__ == "__main__":
    build(Path(sys.argv[1]).resolve())
