const { app, utilityProcess } = require("electron");
const { join, normalize } = require("node:path");
const { pathToFileURL } = require("node:url");
const { desktop, preload } = require(process.env.PICODE_SSH_E2E_CONFIG);
app.setAppPath(desktop);
// The disposable Electron entry is not an installed application.
app.setAsDefaultProtocolClient = () => false;
const cp = require("node:child_process"),
  spawn = cp.spawn;
cp.spawn = function (cmd, args, opts) {
  if (cmd.toLowerCase() === "reg.exe" && args?.[0] === "add")
    throw Error("Skipping test registry integration");
  return spawn.call(this, cmd, args, opts);
};
require("node:module").syncBuiltinESMExports();
// Electron utility processes have a separate bootstrap. Install the test-only transport
// before they import child_process; the ordinary Agent node child inherits NODE_OPTIONS.
const fork = utilityProcess.fork.bind(utilityProcess);
utilityProcess.fork = (entry, args, opts) => {
  if (normalize(entry) !== normalize(join(desktop, "out/host/index.js")))
    return fork(entry, args, opts);
  const env = {
    ...process.env,
    ...opts?.env,
    PICODE_SSH_E2E_CONFIG: process.env.PICODE_SSH_E2E_CONFIG,
  };
  return fork(join(require("node:path").dirname(preload), "host.cjs"), args, { ...opts, env });
};
import(pathToFileURL(join(desktop, "out/main/index.js")).href).catch(() => {
  app.exit(1);
});
