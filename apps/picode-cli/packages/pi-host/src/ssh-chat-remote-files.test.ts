import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { createSshChatRemoteFiles } from "./ssh-chat-remote-files.js";
const exec = promisify(execFile),
  op = () => randomBytes(32).toString("hex");
for (const platform of ["posix", "windows"] as const) {
  test(
    platform +
      " staging uses one verified destination, aborts before publish and never removes the project",
    async () => {
      const key = op(),
        name = "空 格 $() '文档.zip",
        p = platform === "windows" ? win32 : posix;
      const root =
        platform === "windows" ? "C:\\temp\\picode-ssh-" + key : "/tmp/picode-ssh-11/" + key;
      const spec = {
        platform,
        host: "fixture",
        username: "test",
        alias: "fixture-alias",
        remotePath: platform === "windows" ? "D:\\project" : "/project",
        proxy: { kind: "http" as const, host: "fixture-proxy", port: 8080 },
      };
      const steps: string[] = [];
      let bad = false,
        wrongDest = false;
      const remote = createSshChatRemoteFiles(
        spec,
        async (target, cmd) => {
          assert.equal(target, spec);
          const script =
            platform === "windows"
              ? Buffer.from(cmd.split(" ").at(-1)!, "base64").toString("utf16le")
              : cmd;
          assert.ok(!script.includes(name));
          const phase = /mkdir -m 700 "\$dir"|New-Item -Path \$dir/u.test(script)
            ? "prepare"
            : /mv \.partial|\[IO.File\]::Move/u.test(script)
              ? "publish"
              : "remove";
          steps.push(phase);
          const path = wrongDest
            ? p.join(spec.remotePath, key, ".partial")
            : p.join(root, phase === "prepare" ? ".partial" : "file.zip");
          return { code: bad ? 1 : 0, stdout: Buffer.from(path), stderr: "" };
        },
        async (target, _source, dest, signal) => {
          assert.equal(target, spec);
          assert.equal(dest, p.join(root, ".partial"));
          steps.push("copy");
          signal.throwIfAborted();
        },
      );
      await remote.put(key, name, "snapshot", 12, new AbortController().signal);
      assert.deepEqual(steps, ["prepare", "copy", "publish"]);
      steps.length = 0;
      await remote.remove(key, name);
      assert.deepEqual(steps, ["remove"]);
      steps.length = 0;
      for (const mode of ["unwritable", "badPath"]) {
        bad = mode === "unwritable";
        wrongDest = !bad;
        await assert.rejects(remote.put(key, name, "snapshot", 12, new AbortController().signal));
        assert.deepEqual(steps, ["prepare"]);
        steps.length = 0;
      }
      await assert.rejects(remote.remove("../not-managed", name));
      assert.deepEqual(steps, []);
    },
  );
}
test(
  "native remote shell enforces size, privacy, separate same-name directories and targeted deletion",
  { timeout: 60000 },
  async (t) => {
    const win = process.platform === "win32",
      platform = win ? "windows" : "posix";
    const root = await mkdtemp(join(win ? "D:/tmp" : tmpdir(), "picode-ssh-shell-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const bytes = Buffer.from([0, 255, 80, 75]),
      src = join(root, "original.zip");
    await writeFile(src, bytes);
    const spec = {
      platform: platform as "windows" | "posix",
      host: "fixture",
      username: "test",
      remotePath: root,
    };
    const remote = createSshChatRemoteFiles(
      spec,
      async (_target, cmd, { signal } = {}) => {
        const [program, ...args] = win ? cmd.split(" ") : ["/bin/sh", "-c", cmd];
        try {
          const r = await exec(program!, args, {
            encoding: "buffer",
            windowsHide: true,
            timeout: 10000,
            signal,
          });
          return { code: 0, stdout: r.stdout, stderr: r.stderr.toString() };
        } catch (e) {
          return { code: 1, stdout: Buffer.alloc(0), stderr: String(e) };
        }
      },
      async (_spec, source, dest) => {
        await copyFile(source, dest);
      },
    );
    const keys = [op(), op(), op()],
      name = "空 格 ; & ' SAME.zip",
      signal = new AbortController().signal;
    t.after(async () => {
      await Promise.all(keys.map((key) => remote.remove(key, name)));
    });
    const path = await remote.put(keys[0]!, name, src, bytes.length, signal);
    assert.deepEqual(await readFile(path), bytes);
    await writeFile(src, Buffer.from([1, 2, 3]));
    const second = await remote.put(keys[1]!, name, src, 3, signal);
    assert.notEqual(path, second);
    await remote.remove(keys[0]!, name);
    await remote.remove(keys[0]!, name);
    await assert.rejects(readFile(path));
    assert.deepEqual(await readFile(second), Buffer.from([1, 2, 3]));
    await assert.rejects(remote.put(keys[2]!, name, src, 8, signal), /sshStageFailed/);
    assert.deepEqual(await readFile(src), Buffer.from([1, 2, 3]));
  },
);
