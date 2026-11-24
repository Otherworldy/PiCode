import { build } from "esbuild";
import { _electron as electron } from "playwright-core";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export async function launchPluginStoreFixture(plugins = []) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
  const tempRoot = process.platform === "win32" ? "D:/tmp" : "/tmp";
  await mkdir(tempRoot, { recursive: true });
  const output = await mkdtemp(join(tempRoot, "picode-plugin-store-"));
  try {
    const shared = JSON.parse(await readFile(join(root, "packages/shared/package.json"), "utf8"));
    await build({
      entryPoints: [join(root, "packages/ui/test/picode-plugin-store-browser/fixture.tsx")],
      outfile: join(output, "fixture.js"),
      bundle: true,
      platform: "browser",
      format: "iife",
      jsx: "automatic",
      plugins,
      loader: { ".png": "dataurl", ".jpg": "dataurl", ".webp": "dataurl", ".svg": "dataurl" },
      alias: {
        "@": join(root, "packages/ui/src"),
        ...Object.fromEntries(
          Object.entries(shared.exports).map(([key, path]) => [
            `@picode/shared${key === "." ? "" : key.slice(1)}`,
            resolve(root, "packages/shared", path),
          ]),
        ),
      },
      define: {
        "process.env.NODE_ENV": '"production"',
        "import.meta.env": '{"PROD":true,"DEV":false}',
      },
      logLevel: "warning",
    });
    const index = join(output, "index.html");
    await writeFile(
      index,
      '<!doctype html><meta charset="utf-8"><div id="root"></div><script src="fixture.js"></script>',
    );
    const main = join(output, "main.cjs");
    await writeFile(
      main,
      `const {app,BrowserWindow}=require('electron');app.setPath("userData",${JSON.stringify(join(output, "profile"))});app.whenReady().then(()=>{const win=new BrowserWindow({show:true,webPreferences:{contextIsolation:true,backgroundThrottling:false}});win.loadFile(${JSON.stringify(index)});});`,
    );
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const app = await electron.launch({ args: [main], timeout: 20_000, env });
    return {
      app,
      pageUrl: pathToFileURL(index).href,
      close: async () => {
        await app.close();
        await rm(output, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await rm(output, { recursive: true, force: true });
    throw error;
  }
}
