"""Build the no-MCP session message action acceptance ZIP using Python's standard library."""

import argparse
import json
from pathlib import Path
from zipfile import ZipFile, ZipInfo


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    fixture = Path(__file__).with_name("plugin.json")
    manifest = json.loads(fixture.read_text(encoding="utf-8"))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(args.output, "w") as archive:
        archive.writestr(
            ZipInfo(".picode-plugin/plugin.json"),
            json.dumps(manifest, ensure_ascii=False).encode("utf-8"),
        )
        archive.writestr(
            ZipInfo("ui/main.mjs"),
            fixture.with_name("main.mjs").read_bytes(),
        )


if __name__ == "__main__":
    main()