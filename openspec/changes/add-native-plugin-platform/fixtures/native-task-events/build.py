import json
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile


def action(key, title, capability):
    return {
        "id": key, "title": title, "access": "write", "gesture": True,
        "requires": ["workspace.section.run", capability],
    }


def contribution(domain, title, read_title):
    read = f"workspace.{domain}.read"
    button = {"type": "button", "title": read_title, "action": domain}
    entry = {
        "kind": "ui", "version": 1, "id": domain,
        "slot": f"workspace.{domain}.actions", "scope": "workspace", "renderer": "native",
        "title": title, "runner": "ui/main.mjs",
        "capabilities": ["workspace.section.view", "workspace.section.run", read],
        "subscriptions": [f"workspace.{domain}.changed"],
        "actions": [action(domain, read_title, read)], "view": button,
    }
    if domain == "todos":
        complete = "workspace.todos.complete"
        entry["capabilities"].append(complete)
        entry["actions"].append(action("complete", "完成测试待办", complete))
        entry["view"] = {
            "type": "list", "items": [button, {
                "type": "form", "submitAction": "complete",
                "fields": [{"id": "todoId", "title": "测试待办引用", "type": "text"}],
            }],
        }
    # Each section gets a separate runner entry. This labels event receipts without emitting instance IDs.
    entry["runner"] = f"ui/{domain}.mjs"
    return entry


def build(directory):
    directory.mkdir(parents=True, exist_ok=True)
    archive = directory / "native-task-events-1.0.0.zip"
    receipts = directory / "native-task-events-receipts.jsonl"
    source = Path(__file__).with_name("runner.mjs").read_text(encoding="utf-8")
    entries = [
        contribution("todos", "待办动作和事件验收", "检查待办事件"),
        contribution("automations", "自动化事件验收", "检查自动化事件"),
    ]
    manifest = {
        "name": "native-task-events", "version": "1.0.0",
        "contributions": {"schemaVersion": 1, "entries": entries},
    }
    with ZipFile(archive, "w", ZIP_DEFLATED) as output:
        output.writestr(".picode-plugin/plugin.json", json.dumps(manifest, ensure_ascii=False))
        for entry in entries:
            output.writestr(entry["runner"], source.replace(
                "__RECEIPTS_PATH__", json.dumps(receipts.as_posix()),
            ).replace("__DOMAIN__", json.dumps(entry["id"])))
    print(archive)


if __name__ == "__main__":
    build(Path(sys.argv[1]).resolve())
