import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { verifyAppAsarIntegrity } from "./app-asar-integrity.mjs";

const require = createRequire(import.meta.url);
const asar = require("@electron/asar");

async function writeFixtureFiles(rootDir, files) {
  for (const [relativePath, content] of Object.entries(files)) {
    const fullPath = join(rootDir, relativePath);
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, content, "utf8");
  }
}

function createValidProductionFiles(overrides = {}) {
  return {
    "package.json": JSON.stringify(
      {
        name: "@picode/desktop",
        version: "5.0.0-beta.2",
        type: "module",
        main: "out/main/index.js",
      },
      null,
      2,
    ),
    "out/metadata/build-meta.json": JSON.stringify({
      appVersion: "5.0.0-beta.2",
      buildCommitId: "286f4d8a",
      buildTime: "2026-12-01T15:11:35.955Z",
    }),
    "out/main/chunk-MAIN1234.js": "export const mainHelper=()=>1;",
    "out/main/index.js": 'import{mainHelper}from"./chunk-MAIN1234.js";console.log(mainHelper());',
    "out/host/chunk-HOST1234.js": "export const hostHelper=()=>2;",
    "out/host/index.js": 'import{hostHelper}from"./chunk-HOST1234.js";console.log(hostHelper());',
    "out/preload/index.cjs": "module.exports={ready:true};",
    "out/scheduler/chunk-SCHD1234.js": "export const schedHelper=()=>3;",
    "out/scheduler/index.js":
      'import{schedHelper}from"./chunk-SCHD1234.js";console.log(schedHelper());',
    ...overrides,
  };
}

async function packFixtureAsar(t, files) {
  const dir = await mkdtemp(join(tmpdir(), "picode-asar-integrity-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const srcDir = join(dir, "src");
  const asarPath = join(dir, "app.asar");
  await writeFixtureFiles(srcDir, files);
  await asar.createPackage(srcDir, asarPath);
  return { dir, asarPath };
}

test("passes for a valid production app.asar", async (t) => {
  const { asarPath } = await packFixtureAsar(t, createValidProductionFiles());
  const result = verifyAppAsarIntegrity(asarPath);
  assert.equal(result.packageName, "@picode/desktop");
  assert.equal(result.mainEntry, "out/main/index.js");
  assert.ok(result.fileCount >= 9);
});

test("fails when archive payload has extra bytes from concurrent file overwrite", async (t) => {
  const { asarPath } = await packFixtureAsar(t, createValidProductionFiles());
  // 模拟 electron-builder 按旧 stat.size 写 header 但流式多写入了字节。
  await appendFile(asarPath, "EXTRA_OVERFLOW_BYTES", "utf8");

  assert.throws(() => verifyAppAsarIntegrity(asarPath), /物理大小与 header 记录不一致/);
});

test("fails when a packed file byte is mutated without changing file size (SHA256 mismatch)", async (t) => {
  const { asarPath } = await packFixtureAsar(t, createValidProductionFiles());
  const raw = await readFile(asarPath);
  // 翻转最后一个字节，保持物理文件大小不变，但 SHA256 必然不匹配。
  raw[raw.length - 1] ^= 0xff;
  await writeFile(asarPath, raw);

  assert.throws(() => verifyAppAsarIntegrity(asarPath), /SHA256 校验失败/);
});

test("fails even after repacking when package.json content is corrupted (shifted snippet)", async (t) => {
  const { asarPath } = await packFixtureAsar(
    t,
    createValidProductionFiles({
      "package.json": '":{"match":"constant.character.escape.vue-vine"}',
    }),
  );

  assert.throws(() => verifyAppAsarIntegrity(asarPath), /package\.json 无法解析为合法 JSON/);
});

test("fails when an entry contains unminified dev source comment unless ZCODE_E2E_COVERAGE=1", async (t) => {
  const { asarPath } = await packFixtureAsar(
    t,
    createValidProductionFiles({
      "out/host/index.js": [
        'import { hostHelper } from "./chunk-HOST1234.js";',
        "",
        "// src/host/index.ts",
        "console.log(hostHelper());",
      ].join("\n"),
    }),
  );

  assert.throws(
    () => verifyAppAsarIntegrity(asarPath, { env: {} }),
    /混入未压缩的开发态产物.*out\/host\/index\.js/,
  );

  // E2E coverage 构建允许未压缩产物。
  assert.doesNotThrow(() => verifyAppAsarIntegrity(asarPath, { env: { ZCODE_E2E_COVERAGE: "1" } }));
});

test("fails when an ESM entry references a missing relative chunk", async (t) => {
  const { asarPath } = await packFixtureAsar(
    t,
    createValidProductionFiles({
      "out/host/index.js": 'import{hostHelper}from"./chunk-DEV99999.js";console.log(hostHelper());',
    }),
  );

  assert.throws(
    () => verifyAppAsarIntegrity(asarPath),
    /引用了缺失的 chunk.*out\/host\/chunk-DEV99999\.js/,
  );
});
