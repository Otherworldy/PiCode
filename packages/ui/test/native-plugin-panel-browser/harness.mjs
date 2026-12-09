import { _electron as electron } from "playwright-core";
import { build } from "esbuild";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * 面板浏览器回归的公共启动器。
 *
 * 用已安装的 esbuild 把真实 UI 组件打成 iife，再在 Electron 渲染进程里打开夹具：
 * 临时产物写在 D:/tmp 下，结束时连同 Electron 一起清理。
 */

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../../..");

/** 启动夹具，返回 `{ app, page, fixtureUrl, dispose }`；`onPhase` 用于超时诊断。 */
export async function launchNativePluginPanelFixture({
  onPhase,
  entryPoint = join(here, "fixture.tsx"),
  aliases = {},
  withStyles = false,
} = {}) {
  onPhase?.("bundle");
  const tempRoot = process.platform === "win32" ? "D:/tmp" : "/tmp";
  await mkdir(tempRoot, { recursive: true });
  const output = await mkdtemp(join(tempRoot, "picode-native-panel-"));
  const shared = JSON.parse(await readFile(join(root, "packages/shared/package.json"), "utf8"));
  await build({
    alias: {
      ...aliases,
      "@": join(root, "packages/ui/src"),
      ...Object.fromEntries(
        Object.entries(shared.exports).map(([key, path]) => [
          `@picode/shared${key === "." ? "" : key.slice(1)}`,
          resolve(root, "packages/shared", path),
        ]),
      ),
    },
    bundle: true,
    define: {
      "import.meta.env": '{"PROD":true,"DEV":false}',
      "process.env.NODE_ENV": '"production"',
    },
    entryPoints: [entryPoint],
    format: "iife",
    jsx: "automatic",
    logLevel: "warning",
    loader: { ".svg": "dataurl", ".png": "dataurl" },
    outfile: join(output, "fixture.js"),
    platform: "browser",
  });
  if (withStyles) {
    const [{ build: buildStyles }, { default: tailwind }] = await Promise.all([
      import("vite"),
      import("@tailwindcss/vite"),
    ]);
    await buildStyles({
      root,
      configFile: false,
      plugins: [tailwind()],
      logLevel: "warn",
      build: {
        outDir: output,
        emptyOutDir: false,
        rollupOptions: {
          input: join(root, "packages/ui/src/styles.css"),
          output: {
            assetFileNames: (asset) =>
              asset.names.some((name) => name.endsWith(".css"))
                ? "app.css"
                : "assets/[name]-[hash][extname]",
          },
        },
      },
    });
  }
  await writeFile(
    join(output, "index.html"),
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      (withStyles ? '<link rel="stylesheet" href="app.css">' : "") +
      '<div id="root"></div><script src="fixture.js"></script>',
  );
  await writeFile(
    join(output, "main.cjs"),
    `const {app,BrowserWindow}=require('electron');\n` +
      `app.setPath("userData",${JSON.stringify(join(output, "profile"))});\n` +
      `app.whenReady().then(()=>{const win=new BrowserWindow({show:false,webPreferences:{contextIsolation:true,backgroundThrottling:false}});` +
      `win.loadFile(${JSON.stringify(join(output, "index.html"))});});`,
  );

  const browserEnv = { ...process.env };
  delete browserEnv.ELECTRON_RUN_AS_NODE;
  onPhase?.("electron launch");
  const app = await electron.launch({
    args: [join(output, "main.cjs")],
    env: browserEnv,
    timeout: 20_000,
  });
  onPhase?.("first window");
  const page = await app.firstWindow({ timeout: 20_000 });
  page.setDefaultTimeout(10_000);

  return {
    app,
    dispose: async () => {
      await Promise.race([
        app.close(),
        new Promise((done) => {
          setTimeout(() => {
            app.process().kill();
            done();
          }, 5_000).unref();
        }),
      ]);
      await rm(output, { force: true, recursive: true });
    },
    fixtureUrl: pathToFileURL(join(output, "index.html")).href,
    page,
  };
}
