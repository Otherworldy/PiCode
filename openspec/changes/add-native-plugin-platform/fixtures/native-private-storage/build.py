"""Build the no-MCP workspace private storage product fixture."""

import json
import sys
from pathlib import Path
from zipfile import ZipFile, ZipInfo


def build(destination):
    run = "workspace.section.run"
    read = "plugin.settings.read"
    write = "plugin.settings.write"
    manifest = {
        "name": "native-private-storage-probe",
        "version": "1.0.0",
        "contributions": {"schemaVersion": 1, "entries": [{
            "kind": "ui", "version": 1, "id": "storage",
            "slot": "workspace.git.actions", "scope": "workspace", "renderer": "native",
            "title": "插件私有存储验收", "runner": "ui/storage.mjs",
            "capabilities": ["workspace.section.view", run, read, write],
            "actions": [
                {"id": "write", "title": "写入测试标记", "access": "write", "gesture": True,
                 "requires": [run, write]},
                {"id": "read", "title": "检查测试标记", "access": "write", "gesture": True,
                 "requires": [run, read]},
            ],
            "view": {"type": "list", "items": [
                {"type": "button", "action": "write", "title": "写入测试标记"},
                {"type": "button", "action": "read", "title": "检查测试标记"},
            ]},
        }]},
    }
    destination.mkdir(parents=True, exist_ok=True)
    source = Path(__file__).with_name("storage.mjs").read_text(encoding="utf-8")
    receipts = json.dumps((destination / "private-storage-receipts.jsonl").as_posix())
    archive = destination / "native-private-storage-probe-1.0.0.zip"
    with ZipFile(archive, "w") as output:
        output.writestr(ZipInfo(".picode-plugin/plugin.json"), json.dumps(manifest, ensure_ascii=False))
        output.writestr(ZipInfo("ui/storage.mjs"), source.replace("__RECEIPTS_PATH__", receipts))
    print(archive)


if __name__ == "__main__":
    build(Path(sys.argv[1]).resolve())
