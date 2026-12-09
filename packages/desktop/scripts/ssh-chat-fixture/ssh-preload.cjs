// Test processes only. Pin OpenSSH to the disposable configuration; fixture mode has no network.
const cp = require("node:child_process");
const { basename, join } = require("node:path");
const { syncBuiltinESMExports } = require("node:module");
const { readFileSync } = require("node:fs");
const file = process.env.PICODE_SSH_E2E_CONFIG;
if (file) {
  const { mode, sshConfig, alias, node } = JSON.parse(readFileSync(file, "utf8"));
  const spawn = cp.spawn;
  cp.spawn = function (cmd, args, opts) {
    const name = basename(cmd)
      .toLowerCase()
      .replace(/\.exe$/, "");
    if (name !== "ssh" && name !== "scp") return spawn.call(this, cmd, args, opts);
    if (!args?.some((arg) => arg === alias || arg.startsWith(alias + ":")))
      throw Error("Unexpected SSH destination in isolated test");
    if (mode === "openssh") return spawn.call(this, cmd, ["-F", sshConfig, ...args], opts);
    return spawn.call(
      this,
      node,
      [join(__dirname, "virtual-remote.cjs"), file, name, ...args],
      opts,
    );
  };
  syncBuiltinESMExports();
}
