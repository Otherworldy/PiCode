// Keep Electron's normal utility-process startup (Node preloads are disallowed in execArgv).
const { desktop, preload } = require(process.env.PICODE_SSH_E2E_CONFIG);
require(preload);
process.env.NODE_OPTIONS = (
  (process.env.NODE_OPTIONS || "") +
  " --require=" +
  JSON.stringify(preload.replaceAll("\\", "/"))
).trim();
import(
  require("node:url").pathToFileURL(require("node:path").join(desktop, "out/host/index.js")).href
).catch((e) => {
  console.error(e);
  process.exit(1);
});
