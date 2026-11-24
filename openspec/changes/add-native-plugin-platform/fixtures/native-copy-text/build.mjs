import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Reproducible single-ZIP fixture for the isolated page `copy-text` acceptance
 * (OpenSpec `add-native-plugin-platform` 4.6).
 *
 * STORE entries plus the fixed 1980-01-01 DOS timestamp make the archive bytes
 * and the SHA-256 stable across hosts, so the acceptance script can compare the
 * installed ZIP against the checked-in source. The manifest lives at the managed
 * path `.picode-plugin/plugin.json`; `ui` keeps its plugin-relative location.
 */

const here = dirname(fileURLToPath(import.meta.url));
const MANIFEST_ARCHIVE_PATH = ".picode-plugin/plugin.json";
/** Explicit allowlist: the build script itself never ends up inside the archive. */
const SOURCE_FILES = ["plugin.json", "ui/index.html", "ui/page.js"];
const DEFAULT_BASE =
  process.platform === "win32"
    ? "D:/tmp/picode-native-acceptance"
    : join(tmpdir(), "picode-native-acceptance");
export const DEFAULT_ARCHIVE_PATH = join(DEFAULT_BASE, "native-copy-text-probe-1.0.2.zip");

const ZIP_LOCAL_HEADER_SIGNATURE = 0x04034b50;
const ZIP_CENTRAL_HEADER_SIGNATURE = 0x02014b50;
const ZIP_END_SIGNATURE = 0x06054b50;
const ZIP_VERSION = 20;
const ZIP_STORED = 0;
const ZIP_DOS_DATE_1980_01_01 = 33;
const ZIP_UNIX_FILE_MODE = 0o100644;

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function writeZipFields(buffer, fields) {
  for (const [value, offset, width] of fields) {
    if (width === 16) buffer.writeUInt16LE(value, offset);
    else buffer.writeUInt32LE(value, offset);
  }
  return buffer;
}

/** Minimal deterministic ZIP writer for STORE entries. */
function createZipArchive(entries) {
  const localParts = [];
  const centralParts = [];
  let localOffset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.path, "utf8");
    const data = Buffer.isBuffer(entry.content)
      ? entry.content
      : Buffer.from(entry.content, "utf8");
    const checksum = crc32(data);
    const size = data.byteLength;

    const local = writeZipFields(Buffer.alloc(30), [
      [ZIP_LOCAL_HEADER_SIGNATURE, 0, 32],
      [ZIP_VERSION, 4, 16],
      [ZIP_STORED, 8, 16],
      [ZIP_DOS_DATE_1980_01_01, 12, 16],
      [checksum, 14, 32],
      [size, 18, 32],
      [size, 22, 32],
      [name.byteLength, 26, 16],
    ]);
    const central = writeZipFields(Buffer.alloc(46), [
      [ZIP_CENTRAL_HEADER_SIGNATURE, 0, 32],
      [ZIP_VERSION, 4, 16],
      [ZIP_VERSION, 6, 16],
      [ZIP_DOS_DATE_1980_01_01, 14, 16],
      [checksum, 16, 32],
      [size, 20, 32],
      [size, 24, 32],
      [name.byteLength, 28, 16],
      [(ZIP_UNIX_FILE_MODE << 16) >>> 0, 38, 32],
      [localOffset, 42, 32],
    ]);

    localParts.push(local, name, data);
    centralParts.push(central, name);
    localOffset += local.byteLength + name.byteLength + size;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const end = writeZipFields(Buffer.alloc(22), [
    [ZIP_END_SIGNATURE, 0, 32],
    [entries.length, 8, 16],
    [entries.length, 10, 16],
    [centralDirectory.byteLength, 12, 32],
    [localOffset, 16, 32],
  ]);

  return Buffer.concat([...localParts, centralDirectory, end]);
}

/** Text files are normalized to LF so a Windows CRLF checkout cannot change the archive bytes. */
export async function readFixtureEntries() {
  const entries = [];
  for (const relativePath of SOURCE_FILES) {
    const raw = await readFile(join(here, relativePath));
    entries.push({
      content: Buffer.from(raw.toString("utf8").replaceAll("\r\n", "\n"), "utf8"),
      path: relativePath === "plugin.json" ? MANIFEST_ARCHIVE_PATH : relativePath,
    });
  }
  entries.sort((left, right) => left.path.localeCompare(right.path));
  const manifest = JSON.parse(await readFile(join(here, "plugin.json"), "utf8"));
  if ("mcpServers" in manifest) throw new Error("fixture must not declare mcpServers");
  return { entries, manifest };
}

export async function buildNativeCopyTextZip({ archivePath = DEFAULT_ARCHIVE_PATH } = {}) {
  const { entries, manifest } = await readFixtureEntries();
  const archive = createZipArchive(entries);
  await mkdir(dirname(archivePath), { recursive: true });
  await writeFile(archivePath, archive);
  return {
    archivePath: resolve(archivePath),
    entries: entries.map((entry) => entry.path),
    manifest: { name: manifest.name, version: manifest.version },
    sha256: createHash("sha256").update(archive).digest("hex"),
  };
}

const directExecution =
  process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (directExecution) {
  const outputFlag = process.argv.indexOf("--out");
  const archivePath =
    outputFlag >= 0 && process.argv[outputFlag + 1]
      ? resolve(process.argv[outputFlag + 1])
      : DEFAULT_ARCHIVE_PATH;
  const result = await buildNativeCopyTextZip({ archivePath });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
