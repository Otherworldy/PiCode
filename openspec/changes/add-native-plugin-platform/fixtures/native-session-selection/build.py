import argparse
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile, ZipInfo

source = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description="Build the native session selection acceptance ZIP")
parser.add_argument("output", type=Path)
output = parser.parse_args().output
output.parent.mkdir(parents=True, exist_ok=True)

with ZipFile(output, "w") as archive:
    for name, file in ((".picode-plugin/plugin.json", "plugin.json"), ("runner.mjs", "runner.mjs")):
        entry = ZipInfo(name, (1980, 1, 1, 0, 0, 0))
        entry.create_system = 3
        entry.external_attr = 0o100644 << 16
        archive.writestr(entry, (source / file).read_bytes().replace(b"\r\n", b"\n"), ZIP_STORED)

print(output.resolve())
