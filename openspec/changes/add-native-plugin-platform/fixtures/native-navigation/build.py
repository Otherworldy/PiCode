"""Build a deterministic no-MCP navigation acceptance ZIP."""

import argparse
from hashlib import sha256
from pathlib import Path
from zipfile import ZipFile, ZipInfo


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    output = parser.parse_args().output
    source = Path(__file__).parent
    entries = (
        (".picode-plugin/plugin.json", "plugin.json"),
        ("ui/index.html", "ui/index.html"),
        ("ui/page.js", "ui/page.js"),
    )
    output.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(output, "w") as archive:
        for entry, filename in entries:
            info = ZipInfo(entry)
            info.create_system = 0
            archive.writestr(info, (source / filename).read_bytes().replace(b"\r\n", b"\n"))
    print(f"{output.as_posix()}\nSHA-256: {sha256(output.read_bytes()).hexdigest()}")


if __name__ == "__main__":
    main()
