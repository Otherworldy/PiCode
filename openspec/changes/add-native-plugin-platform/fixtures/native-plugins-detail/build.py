"""Build the no-MCP installed plugin detail acceptance ZIP using Python's standard library."""

import argparse
import json
from pathlib import Path
from zipfile import ZipFile, ZipInfo


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument(
        "--name",
        default=None,
        help="Override the plugin name so two copies get distinct installed ids.",
    )
    parser.add_argument(
        "--title",
        default=None,
        help="Override the section title so the detail target is visible in acceptance.",
    )
    args = parser.parse_args()
    fixture = Path(__file__).with_name("plugin.json")
    manifest = json.loads(fixture.read_text(encoding="utf-8"))
    if args.name:
        manifest["name"] = args.name
    if args.title:
        manifest["contributions"]["entries"][0]["title"] = args.title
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
