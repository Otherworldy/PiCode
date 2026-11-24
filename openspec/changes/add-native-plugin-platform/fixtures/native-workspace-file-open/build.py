from pathlib import Path
import sys
from zipfile import ZIP_STORED, ZipFile, ZipInfo


directory = Path(__file__).parent
with ZipFile(sys.argv[1], "w") as archive:
    for source, target in (
        ("plugin.json", ".picode-plugin/plugin.json"),
        ("ui/index.html", "ui/index.html"),
        ("ui/page.js", "ui/page.js"),
    ):
        archive.writestr(ZipInfo(target), (directory / source).read_bytes(), ZIP_STORED)
