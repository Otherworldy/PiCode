import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { getPiSdkStatus, piVersionsCompatible, readGlobalPiPackage } from "./pi-sdk.js";

test("pi sdk compatibility is major.minor", () => {
  assert.equal(piVersionsCompatible("0.86.1", "0.86.9"), true);
  assert.equal(piVersionsCompatible("0.86.1", "0.87.0"), false);
  assert.equal(piVersionsCompatible("0.86.1", ""), false);
});

test("readGlobalPiPackage reads a global-shaped install", async () => {
  const prefix = await mkdtemp(join(tmpdir(), "pi-sdk-"));
  const root = join(prefix, "node_modules");
  const pkg = join(root, "@earendil-works", "pi-coding-agent");
  await mkdir(pkg, { recursive: true });
  await writeFile(join(pkg, "index.js"), "module.exports = {};\n");
  await writeFile(
    join(pkg, "package.json"),
    JSON.stringify({
      name: "@earendil-works/pi-coding-agent",
      version: "0.86.1",
      main: "index.js",
    }),
  );
  const found = readGlobalPiPackage(root);
  assert.equal(found?.version, "0.86.1");
  assert.equal(found?.entry.endsWith("index.js"), true);
  assert.equal(readGlobalPiPackage(join(root, "missing")), undefined);
  await rm(prefix, { recursive: true, force: true });
});

for (const hasFlush of [false, true]) {
  test(
    `global Pi SDK ${hasFlush ? "with" : "without"} Goal persistence capability reports its actual source`,
    { timeout: 20_000 },
    async (t) => {
      const base = process.platform === "win32" ? "D:/tmp" : tmpdir();
      await mkdir(base, { recursive: true });
      const prefix = await mkdtemp(join(base, "picode-sdk-capability-"));
      t.after(() => rm(prefix, { recursive: true, force: true }));
      const pkg = join(prefix, "node_modules", "@earendil-works", "pi-coding-agent");
      await mkdir(pkg, { recursive: true });
      const version = getPiSdkStatus().builtinVersion;
      await writeFile(
        join(pkg, "package.json"),
        JSON.stringify({
          name: "@earendil-works/pi-coding-agent",
          version,
          type: "module",
          main: "index.js",
        }),
      );
      await writeFile(
        join(pkg, "index.js"),
        `export function createAgentSession() {}\nexport class ModelRuntime { static create() {} }\nexport class SessionManager { ${hasFlush ? "flush() {}" : ""} }\n`,
      );
      // SDK 来源按进程冻结；独立子进程走真实发现/导入/回退，不能只测试同一个布尔判断。
      const source = `
        import { readFile } from "node:fs/promises";
        import { ensurePiSdk, getPiSdkStatus, piCoding } from ${JSON.stringify(new URL("./pi-sdk.js", import.meta.url).href)};
        import { bindGoalContext } from ${JSON.stringify(new URL("./goal-context.js", import.meta.url).href)};
        await ensurePiSdk();
        const status = getPiSdkStatus();
        let durableGoal = false;
        let users = 0;
        if (status.active === "builtin") {
          const manager = piCoding().SessionManager.create(process.argv[1], process.argv[1]);
          await bindGoalContext({ sessionManager: manager, agent: {} }).persist("No active session goal");
          const entries = (await readFile(manager.getSessionFile(), "utf8")).trim().split("\\n").map(JSON.parse);
          durableGoal = entries.some(e => e.type === "custom" && e.customType === "goal-state" && e.data.content === "No active session goal");
          users = entries.filter(e => e.type === "message").length;
        }
        console.log(JSON.stringify({ status, durableGoal, users }));
      `;
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ["--import", "tsx", "--input-type=module", "--eval", source, prefix],
        {
          env: { ...process.env, ZCODE_PI_SDK: "global", npm_config_prefix: prefix },
          timeout: 15_000,
          windowsHide: true,
        },
      );
      const result = JSON.parse(stdout.trim());
      assert.deepEqual(result.status, {
        requested: "global",
        active: hasFlush ? "global" : "builtin",
        builtinVersion: version,
        globalVersion: version,
        ...(hasFlush ? {} : { reason: "load-failed" }),
      });
      if (!hasFlush) {
        assert.equal(
          result.durableGoal,
          true,
          "fallback must durably write Goal state before conversation exists",
        );
        assert.equal(result.users, 0);
      }
    },
  );
}
