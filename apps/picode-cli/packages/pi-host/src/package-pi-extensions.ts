import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as picodeContracts from "@picode/contracts";
import { PLUGIN_GUI_HANDLE_SYMBOL, type PluginGuiSessionHandle } from "@picode/contracts";
import {
  loadBundledExtensionSupport,
  type PackagePiExtensionJitiFactory,
} from "./bundled-extension-support.js";

export interface LoadedPackagePiExtension {
  pluginId: string;
  toolInteractions?: readonly import("./tool-interaction-calls.js").RegisteredToolInteraction[];
  isModelRegistrationCurrent?(): boolean;
  isCurrent?(): boolean;
  entryPath: string;
  gui: PluginGuiSessionHandle;
  factory: (pi: ExtensionAPI) => Promise<void> | void;
}

interface UnbundledExtensionLoaderSupport {
  createJiti: PackagePiExtensionJitiFactory;
  virtualModules: Record<string, unknown>;
  alias: Record<string, string>;
}

let cachedUnbundledSupport: Promise<UnbundledExtensionLoaderSupport | undefined> | undefined;

function resolvePackageEntry(specifier: string): string | undefined {
  try {
    if (typeof import.meta?.resolve !== "function") return undefined;
    return fileURLToPath(import.meta.resolve(specifier));
  } catch {
    return undefined;
  }
}

function resolveAliases(codingEntry: string): Record<string, string> {
  const aliases: Record<string, string> = {};
  const specs = [
    "@earendil-works/pi-coding-agent",
    "@earendil-works/pi-agent-core",
    "@earendil-works/pi-ai",
    "@earendil-works/pi-tui",
    "@picode/contracts",
  ];
  for (const spec of specs) {
    const resolved = resolvePackageEntry(spec);
    if (resolved) aliases[spec] = resolved;
  }
  if (aliases["@picode/contracts"]) {
    const siblingSdk = resolve(dirname(aliases["@picode/contracts"]), "../../plugin-sdk/dist/index.js");
    aliases["@picode/plugin-sdk"] = existsSync(siblingSdk) ? siblingSdk : aliases["@picode/contracts"];
  }
  try {
    const codingReq = createRequire(codingEntry);
    const typeboxEntry = codingReq.resolve("typebox");
    const typeboxCompile = codingReq.resolve("typebox/compile");
    const typeboxValue = codingReq.resolve("typebox/value");
    aliases.typebox = typeboxEntry;
    aliases["typebox/compile"] = typeboxCompile;
    aliases["typebox/value"] = typeboxValue;
    aliases["@sinclair/typebox"] = typeboxEntry;
    aliases["@sinclair/typebox/compile"] = typeboxCompile;
    aliases["@sinclair/typebox/value"] = typeboxValue;
  } catch {
    // ignore if absent
  }
  return aliases;
}

async function getUnbundledExtensionLoaderSupport(): Promise<
  UnbundledExtensionLoaderSupport | undefined
> {
  cachedUnbundledSupport ??= (async () => {
    const codingEntry = resolvePackageEntry("@earendil-works/pi-coding-agent");
    if (!codingEntry) return undefined;
    try {
      const piReq = createRequire(codingEntry);
      const jitiMod = piReq("jiti") as { createJiti?: PackagePiExtensionJitiFactory };
      if (typeof jitiMod.createJiti !== "function") return undefined;
      const virtualModulesPath = resolve(dirname(codingEntry), "core/extensions/virtual-modules.js");
      let piVirtualModules: Record<string, unknown> = {};
      if (existsSync(virtualModulesPath)) {
        const vmMod = (await import(pathToFileURL(virtualModulesPath).href)) as {
          VIRTUAL_MODULES?: Record<string, unknown>;
        };
        if (vmMod.VIRTUAL_MODULES) piVirtualModules = vmMod.VIRTUAL_MODULES;
      }
      return {
        createJiti: jitiMod.createJiti,
        virtualModules: {
          ...piVirtualModules,
          "@picode/contracts": picodeContracts,
          "@picode/plugin-sdk": picodeContracts,
          "@picode/plugin-sdk/tool-interaction": picodeContracts,
        },
        alias: resolveAliases(codingEntry),
      };
    } catch {
      return undefined;
    }
  })();
  return cachedUnbundledSupport;
}

/** 安全加载同包校验后的 Pi Extension 模块，并在隔离 `api` 上挂载本插件 GUI 句柄。 */
export async function loadPackagePiExtensionFactory(
  entryPath: string,
): Promise<(pi: ExtensionAPI) => Promise<void> | void> {
  let exported: unknown;
  // 打包态（zcode.cjs / SEA）无外置 node_modules 且 import.meta 为空对象，必须优先走随包内置的
  // jiti/static + virtualModules；否则会退回原生 import() 直接读缓存目录里的 .ts 而找不到 @sinclair/typebox。
  const bundled = await loadBundledExtensionSupport();
  if (bundled) {
    const jiti = bundled.createJiti(entryPath, {
      moduleCache: false,
      tryNative: false,
      virtualModules: {...bundled.virtualModules,"@picode/plugin-sdk/tool-interaction":picodeContracts},
    });
    exported = await jiti.import(entryPath, { default: true });
  } else {
    const unbundled = await getUnbundledExtensionLoaderSupport();
    if (unbundled) {
      const jiti = unbundled.createJiti(entryPath, {
        moduleCache: false,
        tryNative: false,
        virtualModules: unbundled.virtualModules,
        alias: unbundled.alias,
      });
      exported = await jiti.import(entryPath, { default: true });
    } else {
      const mod = (await import(pathToFileURL(entryPath).href)) as { default?: unknown };
      exported = mod.default;
    }
  }
  if (typeof exported !== "function") {
    throw new Error(`Pi extension does not export a default factory function: ${entryPath}`);
  }
  return exported as (pi: ExtensionAPI) => Promise<void> | void;
}

export async function invokePackagePiExtension(
  pi: ExtensionAPI,
  loaded: LoadedPackagePiExtension,
  trackVirtualModel?: (providerId: string, modelId: string, registered: boolean) => void,
  configureApi?: (scopedApi: ExtensionAPI) => void,
): Promise<void> {
  const scopedApi = Object.create(pi) as ExtensionAPI;
  Object.defineProperty(scopedApi, "gui", {
    value: loaded.gui,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  Object.defineProperty(scopedApi, PLUGIN_GUI_HANDLE_SYMBOL, {
    value: loaded.gui,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  if (trackVirtualModel) {
    scopedApi.registerVirtualModel = (definition) => {
      pi.registerVirtualModel(definition);
      trackVirtualModel(definition.provider, definition.id, true);
    };
    scopedApi.unregisterVirtualModel = (providerId, modelId) => {
      pi.unregisterVirtualModel(providerId, modelId);
      trackVirtualModel(providerId, modelId, false);
    };
  }
  configureApi?.(scopedApi);
  await loaded.factory(scopedApi);
}
