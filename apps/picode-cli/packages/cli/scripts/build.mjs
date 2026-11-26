import { createRequire } from "node:module";
import { chmod, copyFile, readFile, rm } from "node:fs/promises";
import { readThirdPartyNotices, stageThirdPartyNotices } from "../../../../../scripts/third-party-notices.mjs";
import { basename, dirname, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { stageBuiltinProviderConfig } from "../../../../../scripts/builtin-provider-config.mjs";

const cliRoot = resolve(import.meta.dirname, "..");
const projectRoot = resolve(cliRoot, "../..");
const executableFileMode = 0o755;
const packageJsonFile = "package.json";
const rootPackageVersionError = "Root package.json must define a non-empty string version.";
const desktopAgentBuildFlag = "--desktop-agent";
export const resolveBuildExternal = () => ["playwright-core", "koffi"];

/**
 * CLI CJS banner wraps the bundle in `else { ... }` so `--licenses` never evaluates Agent.
 * esbuild then emits `import.meta` as `{}`, and Pi's `fileURLToPath(import.meta.url)` crashes.
 * Rewrite those ESM URLs to the CJS filename before bundling.
 *
 * Do not emit the identifier `module`. Pi's extension loader has `const module`
 * in the same function, so `module.filename` is in the temporal dead zone and
 * every extension fails to load. The banner stashes the real filename first.
 */
const bundleFilename = "globalThis.__zcodeBundleFilename";

/**
 * Pi 的 `VERSION` 是 `pkg.version || "0.0.0"`，`pkg` 来自沿 `import.meta.url` 向上找到的
 * 第一个 package.json。打进 zcode.cjs 后起点变成 bundle 所在目录：桌面 dev 撞上无 version
 * 的 packages/desktop/package.json，安装包与 SEA 一路到盘根都找不到，上游看到的
 * User-Agent 全是 `pi/0.0.0`。这里把版本钉到构建时读到的内置 Pi 版本 —— banner 在 Agent
 * 初始化前已写好 globalThis.__zcodeBundledPiVersion，config.js 顶层求值时就能取到。
 *
 * 不能用 esbuild 的 define：`VERSION` 在模块里已由 `export const` 声明，esbuild 对本地声明
 * 不做 define 替换（实测无效）。命中不到原声明必须报错，不允许静默退回 0.0.0。
 *
 * 改写合并在 import.meta.url 插件里：esbuild 同一文件只有第一个返回内容的 onLoad 生效，
 * 单独注册会把 config.js 的 fileURLToPath(import.meta.url) 还原掉，CJS 下 Module 初始化直接崩。
 */
const piVersionDeclaration = 'export const VERSION = pkg.version || "0.0.0";';
const piVersionReplacement =
  'export const VERSION = globalThis.__zcodeBundledPiVersion || pkg.version || "0.0.0";';
const piConfigFilter = /[/\\]pi-coding-agent[/\\]dist[/\\]config\.js$/;

function applyPiVersionRewrite(text, path) {
  if (text.includes(piVersionReplacement)) return text;
  if (!text.includes(piVersionDeclaration)) {
    throw new Error(
      `[zcode-pi-version] ${path} 中找不到 \`${piVersionDeclaration}\`；` +
        "Pi 改版本声明后必须同步更新 scripts/build.mjs，否则上游会收到 pi/0.0.0。",
    );
  }
  return text.replace(piVersionDeclaration, piVersionReplacement);
}

export function createCjsImportMetaUrlPlugin() {
  const filter =
    /[/\\]node_modules[/\\](?:@earendil-works[/\\][^/\\]+|jiti)[/\\].*\.(cjs|mjs|js)$/;
  return {
    name: "zcode-cjs-import-meta-url",
    setup(builder) {
      builder.onLoad({ filter }, async (args) => {
        const raw = await readFile(args.path, "utf8");
        const text = piConfigFilter.test(args.path)
          ? applyPiVersionRewrite(raw, args.path)
          : raw;
        // 没改写也没有 import.meta 时交回 esbuild 默认装载，保持原有 loader 判定不变。
        if (text === raw && !text.includes("import.meta")) return;
        return {
          contents: text
            .replaceAll("fileURLToPath(import.meta.url)", bundleFilename)
            .replaceAll(
              "import.meta.url",
              `process.getBuiltinModule("url").pathToFileURL(${bundleFilename}).href`,
            )
            .replaceAll(
              "import.meta.dirname",
              `process.getBuiltinModule("path").dirname(${bundleFilename})`,
            )
            .replaceAll("import.meta.filename", bundleFilename),
          loader: "js",
        };
      });
    },
  };
}

/**
 * 为单文件 CJS 产物（zcode.cjs / SEA）向 `@picode/pi-host` 注入随包内置的 `jiti/static` 与
 * `VIRTUAL_MODULES`，使插件包内 `piExtensions` 在无外置 `node_modules` 且无 `import.meta.resolve`
 * 的环境下仍可正常编译加载 `.ts` 扩展并解析 `@sinclair/typebox`、`@picode/plugin-sdk` 等宿主模块。
 */
export function createBundledPiExtensionPlugin({ cliDirectory = cliRoot } = {}) {
  const piEntry = fileURLToPath(
    import.meta.resolve(
      "@earendil-works/pi-coding-agent",
      pathToFileURL(resolve(cliDirectory, "../pi-host/package.json")).href,
    ),
  );
  const piExtDir = resolve(dirname(piEntry), "core/extensions");
  const jitiStaticLoaderPath = resolve(piExtDir, "jiti-static-loader.js");
  const virtualModulesPath = resolve(piExtDir, "virtual-modules.js");
  const filter = /[/\\]pi-host[/\\](?:src|dist)[/\\]bundled-extension-support\.(?:ts|js)$/;
  return {
    name: "zcode-bundled-pi-extension-support",
    setup(builder) {
      builder.onLoad({ filter }, () => ({
        contents: `
          import * as contracts from "@picode/contracts";
          let cached;
          export function loadBundledExtensionSupport() {
            cached ??= Promise.all([
              import(${JSON.stringify(jitiStaticLoaderPath)}),
              import(${JSON.stringify(virtualModulesPath)}),
            ]).then(([{ createJiti }, { VIRTUAL_MODULES }]) => ({
              createJiti,
              virtualModules: {
                ...VIRTUAL_MODULES,
                "@picode/contracts": contracts,
                "@picode/plugin-sdk": contracts,
              },
            }));
            return cached;
          }
        `,
        loader: "js",
      }));
    },
  };
}

export const readZodBuildVersion = async () => {
  const sharedPackage = JSON.parse(
    await readFile(resolve(projectRoot, "../../packages/shared/package.json"), "utf8"),
  );
  const version = sharedPackage.dependencies?.zod;
  if (typeof version !== "string" || !/^4\.\d+\.\d+$/.test(version)) {
    throw new Error("packages/shared must pin one exact Zod v4 version.");
  }
  return version;
};

async function readZodPackage(file, cache) {
  for (
    let directory = dirname(file);
    directory !== dirname(directory);
    directory = dirname(directory)
  ) {
    if (basename(directory) !== "zod") continue;
    if (!cache.has(directory)) {
      cache.set(
        directory,
        readFile(resolve(directory, "package.json"), "utf8").then((text) => {
          const manifest = JSON.parse(text);
          if (manifest.name !== "zod" || typeof manifest.version !== "string") {
            throw new Error(`Invalid Zod package metadata: ${directory}`);
          }
          return { root: directory, version: manifest.version };
        }),
      );
    }
    return cache.get(directory);
  }
  return undefined;
}

function assertZodVersion(pkg, expectedV4Version) {
  if (pkg.version.startsWith("4.") && pkg.version !== expectedV4Version) {
    throw new Error(`Expected Zod v4 ${expectedV4Version}, found ${pkg.version}: ${pkg.root}`);
  }
}

export async function assertZodBundleIdentity(metafile, { workingDirectory, expectedV4Version }) {
  if (!metafile) throw new Error("Zod bundle validation requires an esbuild metafile.");
  const packages = new Map();
  const cache = new Map();
  for (const input of Object.keys(metafile.inputs)) {
    if (!/(?:^|[/\\])zod[/\\]/.test(input)) continue;
    const pkg = await readZodPackage(resolve(workingDirectory, input), cache);
    if (!pkg) continue;
    assertZodVersion(pkg, expectedV4Version);
    const previous = packages.get(pkg.version);
    if (previous && previous !== pkg.root) {
      throw new Error(`Duplicate Zod ${pkg.version} in bundle: ${previous}, ${pkg.root}`);
    }
    packages.set(pkg.version, pkg.root);
  }
}

export function createZodDedupePlugin({ expectedV4Version }) {
  return {
    name: "zcode-zod-dedupe",
    setup(builder) {
      const packages = new Map();
      const cache = new Map();
      // hoisted 安装可能给多个消费者留下字节相同、路径不同的 Zod。
      // 必须先按原消费者解析版本和 exports，再归并安装根，不能把 v3 alias 成 v4。
      builder.onResolve({ filter: /^zod(?:\/|$)/ }, async (args) => {
        if (args.pluginData?.zcodeZodResolving) return;
        const resolved = await builder.resolve(args.path, {
          importer: args.importer,
          resolveDir: args.resolveDir,
          kind: args.kind,
          pluginData: { zcodeZodResolving: true },
        });
        if (resolved.errors.length || resolved.external) return resolved;
        const pkg = await readZodPackage(resolved.path, cache);
        if (!pkg) throw new Error(`Cannot identify resolved Zod package: ${resolved.path}`);
        assertZodVersion(pkg, expectedV4Version);
        if (!packages.has(pkg.version)) packages.set(pkg.version, pkg.root);
        return {
          ...resolved,
          // 保留 exports 已选出的子入口和 .js/.cjs，不能再用 require.resolve 改写条件。
          path: resolve(packages.get(pkg.version), relative(pkg.root, resolved.path)),
          pluginData: args.pluginData,
        };
      });
      builder.onEnd(async (result) => {
        if (result.errors.length) return;
        await assertZodBundleIdentity(result.metafile, {
          workingDirectory: builder.initialOptions.absWorkingDir ?? process.cwd(),
          expectedV4Version,
        });
      });
    },
  };
}

export const readRootPackageVersion = async ({ root = projectRoot } = {}) => {
  const packageJson = JSON.parse(await readFile(resolve(root, packageJsonFile), "utf8"));

  if (typeof packageJson.version !== "string" || packageJson.version.trim() === "") {
    throw new Error(rootPackageVersionError);
  }

  return packageJson.version;
};

export const resolveBuildOptions = (args = [], env = process.env) => {
  const desktopAgent = args.includes(desktopAgentBuildFlag);
  const e2eCoverage = env.ZCODE_E2E_COVERAGE === "1";

  return {
    // desktop-agent 正常发布仍需压缩且不携带 map；E2E coverage
    // 专用构建必须保留原始符号和 source map，c8 才能回映到各 package 的 TS 源码。
    minify: desktopAgent && !e2eCoverage,
    sourcemap: e2eCoverage || !desktopAgent,
  };
};

export const resolveBuildAliases = ({
  cliDirectory = cliRoot,
  rootDirectory = projectRoot,
} = {}) => ({
  "@picode/shared-types": resolve(cliDirectory, "../shared-types/dist/index.js"),
  // plugin-host 启动只需这些独立入口，不能经通用 alias 重新求值 shared 总入口。
  "@picode/shared/runtime-env": resolve(rootDirectory, "../../packages/shared/src/runtimeEnv.ts"),
  "@picode/shared/mcp": resolve(rootDirectory, "../../packages/shared/src/mcp.ts"),
  "@picode/shared/runtime-tool-runtime": resolve(
    rootDirectory,
    "../../packages/shared/src/runtime-tool-runtime.ts",
  ),
  // esbuild alias 按前缀改写导入路径。所有 shared subpath 必须在通用入口前精确声明，
  // 否则会被错误解析为 `src/index.ts/<subpath>` 并让 Desktop agent/SEA 打包失败。
  "@picode/shared/picode-protocol-v4": resolve(
    rootDirectory,
    "../../packages/shared/src/picode-protocol-v4/index.ts",
  ),
  // ModelSelection schema 改为 shared 单一事实源后新增了本子路径引用。
  // esbuild alias 按前缀改写；若不在通用入口前精确声明，会错误拼到
  // `src/index.ts/model-selection`，导致 Desktop agent 打包失败。
  "@picode/shared/model-selection": resolve(
    rootDirectory,
    "../../packages/shared/src/model-selection.ts",
  ),
  // 共享 Model Schema 新增的子路径不能被通用 alias 拼到 index.ts 后面。
  "@picode/shared/model-config": resolve(rootDirectory, "../../packages/shared/src/model-config.ts"),
  // 进程异常边界在 bootstrap 之前使用该轻量契约，不能落入 shared 的通用前缀 alias。
  "@picode/shared/process-diagnostic": resolve(
    rootDirectory,
    "../../packages/shared/src/process-diagnostic.ts",
  ),
  "@picode/shared/config-schema": resolve(
    rootDirectory,
    "../../packages/shared/src/config-schema.ts",
  ),
  "@picode/shared/workspace-hook-discovery": resolve(
    rootDirectory,
    "../../packages/shared/src/workspace-hook-discovery.ts",
  ),
  // review controller 直连 WorkspaceHookMutationError 需要本精确
  // alias（esbuild 前缀改写规则同上，漏声明会在 Desktop agent/SEA 打包失败）。
  "@picode/shared/workspace-hook-mutation": resolve(
    rootDirectory,
    "../../packages/shared/src/workspace-hook-mutation.ts",
  ),
  // verdict 直连 import 需要本精确 alias；漏声明会被通用
  // "@picode/shared" 前缀改写成 `src/index.ts/workspace-hook-review-monotonicity`，
  // Desktop agent/SEA 打包直接失败。
  "@picode/shared/workspace-hook-review-monotonicity": resolve(
    rootDirectory,
    "../../packages/shared/src/workspace-hook-review-monotonicity.ts",
  ),
  // trust store 文件 schema 单源下沉后的新 subpath；漏声明会被通用
  // "@picode/shared" 前缀改写成 `src/index.ts/workspace-hook-trust-store-file`，
  // Desktop agent/SEA 打包失败（同上两类既有规则）。
  "@picode/shared/workspace-hook-trust-store-file": resolve(
    rootDirectory,
    "../../packages/shared/src/workspace-hook-trust-store-file.ts",
  ),
  "@picode/shared/picodeEndpoint": resolve(
    rootDirectory,
    "../../packages/shared/src/picodeEndpoint.ts",
  ),
  // 插件 UI（MCP Apps）协议子路径：adapters/core/contracts 的 dist 引用它，同样要先于通用入口声明。
  "@picode/shared/mcp-apps": resolve(rootDirectory, "../../packages/shared/src/mcp-apps/index.ts"),
  "@picode/shared/node": resolve(rootDirectory, "../../packages/shared/src/node.ts"),
  "@picode/shared": resolve(rootDirectory, "../../packages/shared/src/index.ts"),
  "@picode/core": resolve(cliDirectory, "../core/dist/index.js"),
});

export const buildCli = async ({
  cliDirectory = cliRoot,
  rootDirectory = projectRoot,
  minify = false,
  sourcemap = true,
  env = process.env,
  version = readRootPackageVersion({
    root: rootDirectory,
  }),
} = {}) => {
  const cliVersion = await version;
  // 这个包只导出 import 条件，CJS require.resolve 会报没有 exports main。
  const piEntry = fileURLToPath(
    import.meta.resolve(
      "@earendil-works/pi-coding-agent",
      pathToFileURL(resolve(cliDirectory, "../pi-host/package.json")).href,
    ),
  );
  const piVersion = JSON.parse(
    await readFile(resolve(dirname(piEntry), "../package.json"), "utf8"),
  ).version;
  if (typeof piVersion !== "string" || !piVersion) {
    throw new Error("Bundled Pi package.json has no version");
  }
  const outfile = resolve(cliDirectory, "dist/zcode.cjs");
  const sourcemapFile = `${outfile}.map`;
  const notices = await readThirdPartyNotices(resolve(rootDirectory, "../.."));

  await stageBuiltinProviderConfig({
    root: resolve(rootDirectory, "../.."),
    directory: resolve(cliDirectory, "dist/provider"),
    env,
  });

  await build({
    banner: {
      // SEA 与普通 CLI 共用入口；声明必须在 Agent 初始化和原生资源解压前可独立读取。
      // PI_BUNDLED_NODE 让 Pi 用内嵌模块表加载 extension。__zcodeBundleFilename 避开 loader 里的 `const module` 死区。
      js: `#!/usr/bin/env node\n"use strict";\nif (process.argv.length === 3 && process.argv[2] === "--licenses") { const sea = require("node:sea"); const nodeNotice = sea.isSea() ? "\\n\\n## Bundled Node.js runtime\\n\\n" + sea.getAsset("zcode-node-license", "utf8") : ""; process.stdout.write(${JSON.stringify(notices.toString("utf8"))} + nodeNotice, () => process.exit(0)); } else {globalThis.PI_BUNDLED_NODE=true;globalThis.__zcodeBundleFilename=__filename;globalThis.__zcodeBundledPiVersion=${JSON.stringify(piVersion)};const __zcodeModule=require("node:module").Module;const __zcodeResolve=__zcodeModule._resolveFilename;__zcodeModule._resolveFilename=function(request,parent,isMain,options){if(request==="quickjs-wasi/quickjs.wasm")return require("node:path").join(__dirname,"quickjs.wasm");return __zcodeResolve.call(this,request,parent,isMain,options);};`,
    },
    footer: { js: "}" },
    bundle: true,
    define: {
      __CLI_VERSION__: JSON.stringify(cliVersion),
    },
    entryPoints: [resolve(cliDirectory, "src/main.ts")],
    // Ink 7 and yoga-layout use top-level await, so the CJS CLI bundle loads the TUI
    // through Node's native dynamic import path instead of forcing esbuild to lower it.
    // playwright-core 依赖运行时 package assets 与 require.resolve，相比内联 bundle 必须保持外置。
    // managed headless adapter 只在显式 --browser-use=headless 时延迟加载，不影响 app-server/普通 CLI。
    // koffi 会按当前平台动态 require 原生 `.node` 文件；内联会让 esbuild 遍历所有
    // 平台产物并直接报 "No loader is configured for .node"。运行时仍从依赖包加载，
    // SEA 资源由 build-sea 的 native asset 收集阶段单独处理。
    external: resolveBuildExternal(),
    format: "cjs",
    // 桌面 app 集成只内置 zcode.cjs，旧 desktop-agent 构建复用 CLI 调试产物，
    // 未压缩且会留下指向未随包复制的 sourcemap。桌面 agent 模式压缩 JS，同时保留
    // 函数/类名，避免依赖 name 的诊断与注册逻辑被 esbuild 标识符压缩影响。
    keepNames: minify,
    legalComments: "none",
    logLevel: "info",
    minify,
    metafile: true,
    plugins: [
      createCjsImportMetaUrlPlugin(),
      createBundledPiExtensionPlugin({ cliDirectory }),
      createZodDedupePlugin({ expectedV4Version: await readZodBuildVersion() }),
    ],
    outfile,
    platform: "node",
    sourcemap,
    // target 取所有承载运行时里最低的 Node 版本：桌面用 Electron 内置 Node 24，
    // 远端 SSH 复用已部署的独立 Node v22.16 跑同一份 zcode.cjs。降到 node22 保证这份产物
    // 在两端都不会用到目标运行时不支持的语法/特性。
    target: "node22",
    alias: resolveBuildAliases({ cliDirectory, rootDirectory }),
  });

  if (!sourcemap) {
    await rm(sourcemapFile, { force: true });
  }

  await chmod(outfile, executableFileMode);
  await stageCodemodeRuntime(cliDirectory, resolve(dirname(piEntry), "../package.json"));
  await stageThirdPartyNotices(resolve(cliDirectory, "dist"), resolve(rootDirectory, "../.."));
};

/**
 * PI_BUNDLED_NODE 从 zcode.cjs 旁边解析 codemode worker、quickjs.wasm 和
 * photon_rs_bg.wasm。不放 node_modules：electron-builder 会丢掉 extraResources 源目录根上的那一层。
 */
async function stageCodemodeRuntime(cliDirectory, piPackageJson) {
  const requireFromPi = createRequire(piPackageJson);
  const wasmSource = requireFromPi.resolve("quickjs-wasi/quickjs.wasm");
  const workerEntry = fileURLToPath(
    import.meta.resolve("@earendil-works/pi-codemode/worker", pathToFileURL(piPackageJson).href),
  );
  await build({
    entryPoints: [workerEntry],
    bundle: true,
    // 旁边的 cli/package.json 是 "type": "module"。写成 CJS 的 .js 会在 worker 里 require 未定义。
    format: "esm",
    platform: "node",
    target: "node22",
    outfile: resolve(cliDirectory, "dist/codemode-worker.js"),
    plugins: [createCjsImportMetaUrlPlugin()],
    external: resolveBuildExternal(),
    legalComments: "none",
    logLevel: "info",
  });
  await copyFile(wasmSource, resolve(cliDirectory, "dist/quickjs.wasm"));
  const photonEntry = requireFromPi.resolve("@silvia-odwyer/photon-node");
  await copyFile(
    resolve(dirname(photonEntry), "photon_rs_bg.wasm"),
    resolve(cliDirectory, "dist/photon_rs_bg.wasm"),
  );
}

const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  await buildCli(resolveBuildOptions(process.argv.slice(2)));
}
