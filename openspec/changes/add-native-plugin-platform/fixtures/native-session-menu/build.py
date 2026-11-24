"""Build the no-MCP session menu acceptance ZIP."""

import argparse
import json
from pathlib import Path
from zipfile import ZipFile, ZipInfo

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("output", type=Path)
args = parser.parse_args()
manifest = {
    "name": "native-session-menu-probe",
    "version": "1.0.0",
    "description": "Side-effect-free session menu fixture",
    "contributions": {
        "schemaVersion": 1,
        "entries": [
            {
                "id": "open-details",
                "kind": "ui",
                "version": 1,
                "slot": "session.menu",
                "scope": "session",
                "renderer": "native",
                "capabilities": ["session.menu.openDetails"],
                "menuAction": {
                    "version": 1,
                    "kind": "open-own-installed-details",
                    "title": "打开验收插件详情",
                },
            },
        ],
    },
}
args.output.parent.mkdir(parents=True, exist_ok=True)
with ZipFile(args.output, "w") as archive:
    archive.writestr(
        ZipInfo(".picode-plugin/plugin.json"),
        json.dumps(manifest, ensure_ascii=False).encode("utf-8"),
    )
