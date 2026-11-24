"""Build the Windows session slot acceptance ZIP using Python's standard library."""

import argparse
import json
from pathlib import Path
from zipfile import ZipFile, ZipInfo


def entry(contribution_id, slot, title):
    return {
        "id": contribution_id,
        "kind": "ui",
        "version": 1,
        "slot": slot,
        "scope": "session",
        "renderer": "native",
        "title": title,
        "runner": "ui/main.mjs",
        "capabilities": ["session.panel.view", "session.panel.run"],
        "actions": [{
            "id": "record",
            "title": "验收记录",
            "access": "write",
            "gesture": True,
            "requires": ["session.panel.run"],
        }],
        "view": {"type": "button", "action": "record", "title": "验收记录"},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    manifest = {
        "name": "native-session-slots-probe",
        "version": "1.0.1",
        "description": "No-MCP session header and composer toolbar fixture",
        "contributions": {
            "schemaVersion": 1,
            "entries": [
                entry("header", "session.header", "ZIP 验收页头"),
                entry("toolbar", "session.composer.toolbar", "ZIP 验收输入工具栏"),
            ],
        },
    }
    runner = Path(__file__).with_name("main.mjs").read_text(encoding="utf-8")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(args.output, "w") as archive:
        archive.writestr(
            ZipInfo(".picode-plugin/plugin.json"),
            json.dumps(manifest, ensure_ascii=False).encode("utf-8"),
        )
        archive.writestr(ZipInfo("ui/main.mjs"), runner.encode("utf-8"))


if __name__ == "__main__":
    main()
