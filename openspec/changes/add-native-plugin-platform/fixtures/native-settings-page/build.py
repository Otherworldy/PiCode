"""Build the deterministic installed settings page ZIP fixture."""

from hashlib import sha256
from pathlib import Path
import sys
from zipfile import ZipFile, ZipInfo

source = Path(__file__).parent
output = Path(sys.argv[1])
output.parent.mkdir(parents=True, exist_ok=True)
entries = (
    (".picode-plugin/plugin.json", "plugin.json"),
    ("app/index.html", "app/index.html"),
    ("settings/index.html", "settings/index.html"),
    ("settings/page.js", "settings/page.js"),
)
with ZipFile(output, "w") as archive:
    for entry, filename in entries:
        info = ZipInfo(entry)
        info.create_system = 0
        archive.writestr(info, (source / filename).read_bytes().replace(b"\r\n", b"\n"))
print(f"{output.as_posix()}\nSHA-256: {sha256(output.read_bytes()).hexdigest()}")
