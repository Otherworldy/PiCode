import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

/**
 * Reproducible single-ZIP fixture for OpenSpec add-native-plugin-platform 5.1.
 *
 * The archive uses STORE entries and the fixed 1980-01-01 DOS timestamp so the
 * same source tree produces the same bytes and the same SHA-256 on every host.
 * It deliberately does not depend on `yazl`/`yauzl`: the installer already owns
 * ZIP extraction, and this file only has to package the fixture.
 */

const here = dirname(fileURLToPath(import.meta.url));
const SOURCE_ROOT = join(here, "src");
const MANIFEST_SOURCE = join(SOURCE_ROOT, "plugin.json");
const MANIFEST_ARCHIVE_PATH = ".picode-plugin/plugin.json";
const DEFAULT_BASE =
  process.platform === "win32"
    ? "D:/tmp/picode-native-acceptance"
    : join(tmpdir(), "picode-native-acceptance");
export const DEFAULT_ARCHIVE_PATH = join(DEFAULT_BASE, "native-dual-renderer-probe-1.1.0.zip");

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

async function collectSourceFiles(relativeDir = "") {
  const directory = join(SOURCE_ROOT, relativeDir);
  const entries = [];
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const relativePath = relativeDir ? `${relativeDir}/${item.name}` : item.name;
    if (item.isDirectory()) {
      entries.push(...(await collectSourceFiles(relativePath)));
      continue;
    }
    if (!item.isFile()) {
      throw new Error(`Fixture source contains a non-file entry: ${relativePath}`);
    }
    entries.push(relativePath);
  }
  return entries;
}

/**
 * Read the source tree and map `src/plugin.json` to the managed manifest path.
 * Text files are normalized to LF so a Windows CRLF checkout cannot change the
 * generated archive bytes.
 */
export async function readFixtureEntries() {
  const manifest = JSON.parse(await readFile(MANIFEST_SOURCE, "utf8"));
  const entries = [];
  for (const relativePath of await collectSourceFiles()) {
    const archivePath = relativePath === "plugin.json" ? MANIFEST_ARCHIVE_PATH : relativePath;
    const raw = await readFile(join(SOURCE_ROOT, relativePath));
    entries.push({
      content: Buffer.from(raw.toString("utf8").replaceAll("\r\n", "\n"), "utf8"),
      path: archivePath,
    });
  }
  entries.sort((left, right) => left.path.localeCompare(right.path));
  return { entries, manifest };
}

export async function buildNativeDualRendererZip({ archivePath = DEFAULT_ARCHIVE_PATH } = {}) {
  const { entries, manifest } = await readFixtureEntries();
  const archive = createZipArchive(entries);
  await mkdir(dirname(archivePath), { recursive: true });
  await writeFile(archivePath, archive);
  return {
    archivePath: resolve(archivePath),
    entries: entries.map((entry) => entry.path),
    manifest,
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
  const result = await buildNativeDualRendererZip({ archivePath });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
