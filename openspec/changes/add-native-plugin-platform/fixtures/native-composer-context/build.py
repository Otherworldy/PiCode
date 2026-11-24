"""Build a deterministic, manifest-only composer context acceptance ZIP."""

import argparse
from hashlib import sha256
import json
from pathlib import Path
from zipfile import ZipFile, ZipInfo


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    output = parser.parse_args().output
    button_title = "添加验收上下文"
    manifest = {
        "name": "native-composer-context-probe",
        "version": "1.0.0",
        "description": "Renderer-local composer context acceptance fixture",
        "contributions": {
            "schemaVersion": 1,
            "entries": [{
                "id": "composer-context",
                "kind": "ui",
                "version": 1,
                "slot": "session.composer.toolbar",
                "scope": "session",
                "renderer": "native",
                "title": "ZIP 输入上下文",
                "capabilities": ["session.panel.view"],
                "actions": [{
                    "id": "add-context",
                    "title": button_title,
                    "access": "read",
                    "gesture": True,
                }],
                "view": {
                    "type": "button",
                    "action": "add-context",
                    "title": button_title,
                    "adds": "composer-context",
                    "text": "COMPOSER_CONTEXT_PROBE_45",
                },
            }],
        },
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    info = ZipInfo(".picode-plugin/plugin.json")
    info.create_system = 0
    with ZipFile(output, "w") as archive:
        archive.writestr(info, json.dumps(manifest, separators=(",", ":")).encode("utf-8"))
    print(f"{output.as_posix()}\nSHA-256: {sha256(output.read_bytes()).hexdigest()}")


if __name__ == "__main__":
    main()
