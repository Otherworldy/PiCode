"""Build the no-MCP session row metadata-write acceptance ZIP (Python standard library only)."""

import argparse
import json
from pathlib import Path
from zipfile import ZipFile, ZipInfo


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--delete-probe", action="store_true", help="Build the isolated archive deletion fixture.")
    args = parser.parse_args()
    manifest_path = Path(__file__).with_name("delete-plugin.json" if args.delete_probe else "plugin.json")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(args.output, "w") as archive:
        archive.writestr(
            ZipInfo(".picode-plugin/plugin.json"),
            json.dumps(manifest, ensure_ascii=False).encode("utf-8"),
        )


if __name__ == "__main__":
    main()
