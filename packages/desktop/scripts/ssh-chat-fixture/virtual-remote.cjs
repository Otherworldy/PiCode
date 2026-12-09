// Finite POSIX filesystem double. Never execute input as a local shell command. Remote paths
// have no corresponding desktop file. Real SSH mode bypasses this process entirely.
const { readFile, writeFile, rename, mkdir, rm, appendFile, stat } = require("node:fs/promises");
const { join, sep, resolve } = require("node:path");
const { createHash } = require("node:crypto");
async function main() {
  const [config, kind, ...args] = process.argv.slice(2);
  const { root, remoteRoot, project, alias } = JSON.parse(await readFile(config, "utf8"));
  const base = "/tmp/picode-ssh-1000";
  const mark = (s) => appendFile(join(root, "transfers"), s + "\n");
  const exists = (path) =>
    stat(path).then(
      () => true,
      (e) => {
        if (e.code !== "ENOENT") throw e;
        return false;
      },
    );
  const waitForRelease = async (name) => {
    const gate = join(root, name),
      signal = AbortSignal.timeout(30000);
    while (await exists(gate))
      await require("node:timers/promises").setTimeout(40, undefined, { signal });
  };
  const map = (p) => {
    if (!/^\/tmp\/picode-ssh-1000\/[a-f0-9]{64}\/(?:\.partial|file(?:\.[a-z0-9]+)?)$/u.test(p))
      throw Error("not a fixture asset");
    return join(remoteRoot, p.slice(1));
  };
  if (kind === "scp") {
    const arg = args.at(-1),
      src = resolve(args.at(-2));
    if (
      !arg.startsWith(alias + ":") ||
      !src.startsWith(resolve(root) + sep) ||
      !src.split(sep).includes("ssh-chat-attachments")
    )
      throw Error("unscoped copy");
    const dest = map(arg.slice(alias.length + 1)),
      buf = await readFile(src);
    if (
      await stat(join(root, "disconnect")).then(
        () => true,
        () => false,
      )
    ) {
      await writeFile(dest, buf.subarray(0, 1));
      await mark("interrupted");
      return 1;
    }
    if (await exists(join(root, "hold-copy"))) {
      await writeFile(dest, buf.subarray(0, 1), { flag: "wx" });
      await writeFile(join(root, "copy-started"), "");
      await waitForRelease("hold-copy");
      await writeFile(dest, buf);
    } else await writeFile(dest, buf, { flag: "wx" });
    await mark("copied");
    return 0;
  }
  const cmd = args.at(-1);
  if (cmd === "echo zcode-ssh-probe") return print("zcode-ssh-probe");
  if (cmd === "uname -s") return print("Linux");
  if (cmd.startsWith("powershell ")) return 127;
  if (cmd.startsWith("readlink -f --") && cmd.includes(project)) return print(project);
  if (cmd.startsWith('if [ -d "$HOME" ]')) return print("/home/fixture");
  if (cmd.startsWith("test -d ") && cmd.includes(project)) return 0;
  // A missing project system prompt succeeds with empty stdout, just like the shell's if/fi.
  for (const name of ["SYSTEM.md", "APPEND_SYSTEM.md"]) {
    if (cmd === "if test -f '" + project + "/.pi/" + name + "'; then printf yes; fi") {
      await waitForRelease("hold-prewarm");
      return 0;
    }
  }
  if (cmd.startsWith("sha256sum -- ")) {
    for (const m of cmd.matchAll(/'(\/tmp\/[^']+)'/gu)) {
      const hash = createHash("sha256")
        .update(await readFile(map(m[1])))
        .digest("hex");
      process.stdout.write(hash + "  " + m[1] + "\n");
    }
    return 0;
  }
  const key = /dir="\$base\/([a-f0-9]{64})"/u.exec(cmd)?.[1];
  if (!key) return 1;
  const dir = join(remoteRoot, base.slice(1), key),
    prefix = base + "/" + key + "/";
  if (cmd.includes('mkdir -m 700 "$dir"')) {
    await mkdir(join(remoteRoot, base.slice(1)), { recursive: true });
    await mkdir(dir);
    return print(prefix + ".partial");
  }
  const name = /(?:mv \.partial |rm -f \.partial \.picode-owner )(file(?:\.[a-z0-9]+)?)/u.exec(
    cmd,
  )?.[1];
  if (!name) return 1;
  if (cmd.includes("wc -c")) {
    const size = Number(/= "(\d+)" \]/u.exec(cmd)?.[1]);
    if ((await stat(map(prefix + ".partial"))).size !== size) return 1;
    await rename(map(prefix + ".partial"), map(prefix + name));
    await mark("published");
    return print(prefix + name);
  }
  if (cmd.includes('rmdir "$dir"')) {
    const partial = map(prefix + ".partial"),
      hadPartial = await exists(partial);
    await rm(partial, { force: true });
    await rm(map(prefix + name), { force: true });
    if (hadPartial) await mark("discarded-partial");
    await require("node:fs/promises")
      .rmdir(dir)
      .catch((e) => {
        if (e.code !== "ENOENT") throw e;
      });
    return 0;
  }
  return 1;
}
function print(s) {
  process.stdout.write(s + "\n");
  return 0;
}
main().then(
  (code) => {
    process.exitCode = code;
  },
  () => {
    process.exitCode = 1;
  },
);
