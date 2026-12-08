import { pathToFileURL } from "node:url";
import { isChildToolName, piLocalToolNames } from "./pi-tool-names.js";
import { ensurePiSdk, piCoding } from "./pi-sdk.js";
import { applyZcodePluginPlan, type ZcodePluginSessionPlan } from "./pi-plugins.js";

import { scanPackagePiTools } from "./package-pi-tools.js";
import type { NativePluginPiExtensionEntry } from "./host-capabilities.js";

export interface PiAgentToolEntry {
  name: string;
  source: "builtin" | "extension" | "nativePlugin";
}

export interface PiAgentExtensionTools {
  /** `file://` URL，可直接作为 `additionalExtensionPaths` 使用。 */
  path: string;
  tools: string[];
}

/**
 * 和 `runZcodeSubagent` 用同一套 loader 配置扫描 Pi 包扩展：
 * 读文件里的 Pi 设置（global / project 两个 scope 的 `packages` 都算），
 * 不注册 codemode / tool-search / MCP 三个内置扩展工厂。
 */
async function scanPiExtensions(
  cwd: string,
  agentDir?: string,
  pluginPlan?: ZcodePluginSessionPlan,
): Promise<PiAgentExtensionTools[]> {
  await ensurePiSdk();
  const { DefaultResourceLoader, SettingsManager } = piCoding();
  const dir = agentDir ?? piCoding().getAgentDir();
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir: dir,
    settingsManager: SettingsManager.create(cwd, dir),
    noSkills: true,
    ...(pluginPlan?.extensionPaths.length
      ? { additionalExtensionPaths: [...pluginPlan.extensionPaths] }
      : {}),
  });
  await loader.reload();
  if (pluginPlan) applyZcodePluginPlan(loader, pluginPlan);
  return loader
    .getExtensions()
    .extensions.map((extension) => ({
      path: pathToFileURL(extension.path).href,
      tools: [...extension.tools.keys()].filter(isChildToolName),
    }))
    .filter((extension) => extension.tools.length > 0);
}

/** 每个扩展注册的工具名。子会话按角色需要的工具反查要加载哪几个扩展。 */
export async function listPiAgentExtensions(
  cwd: string,
  agentDir?: string,
  pluginPlan?: ZcodePluginSessionPlan,
): Promise<PiAgentExtensionTools[]> {
  return scanPiExtensions(cwd, agentDir, pluginPlan);
}

/**
 * 子会话可用的工具清单：Pi 内置工具 + 用户 Pi 包扩展注册的工具。
 *
 * 设置页没有活动会话也要能出清单，所以按 workspace 现扫，不读会话快照。
 */
export async function listPiAgentTools(
  cwd: string,
  agentDir?: string,
  pluginPlan?: ZcodePluginSessionPlan,
  nativeEntries: readonly NativePluginPiExtensionEntry[] = [],
): Promise<PiAgentToolEntry[]> {
  const entries: PiAgentToolEntry[] = piLocalToolNames().map((name) => ({
    name,
    source: "builtin" as const,
  }));
  const seen = new Set(entries.map((entry) => entry.name));
  for (const extension of await scanPiExtensions(cwd, agentDir, pluginPlan)) {
    for (const name of extension.tools) {
      if (seen.has(name)) continue;
      seen.add(name);
      entries.push({ name, source: "extension" });
    }
  }
  for (const extension of await scanPackagePiTools(cwd, agentDir, nativeEntries)) {
    for (const name of extension.tools) {
      if (seen.has(name)) continue;
      seen.add(name);
      entries.push({ name, source: "nativePlugin" });
    }
  }
  return entries.sort((left, right) => left.name.localeCompare(right.name));
}
