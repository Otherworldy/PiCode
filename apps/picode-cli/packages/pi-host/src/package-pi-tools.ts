import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { NativePluginPiExtensionEntry } from "./host-capabilities.js";
import {
  invokePackagePiExtension,
  loadPackagePiExtensionFactory,
} from "./package-pi-extensions.js";
import { ensurePiSdk, piCoding } from "./pi-sdk.js";
import type { PackageBranchState } from "./package-branch-state.js";
import type { PackageToolVisibility } from "./package-tool-visibility.js";
import { isChildToolName } from "./pi-tool-names.js";

export async function scanPackagePiTools(
  cwd: string,
  agentDir: string | undefined,
  entries: readonly NativePluginPiExtensionEntry[],
) {
  if (entries.length === 0) return [];
  await ensurePiSdk();
  const { DefaultResourceLoader, SettingsManager, getAgentDir } = piCoding();
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir: agentDir ?? getAgentDir(),
    settingsManager: SettingsManager.inMemory(),
    noExtensions: true,
    noSkills: true,
    extensionFactories: entries.map((entry, index) => ({
      name: `picode-tool-scan-${index}`,
      factory: async (pi: ExtensionAPI) => {
        if (entry.isCurrent?.() === false) return;
        const noop = () => undefined;
        // 目录扫描没有真实会话。保留配置读取，避免工厂对临时会话发布状态或发起交互。
        const gui = {
          ...entry.gui,
          publishState: noop,
          pushStream: noop,
          clearStream: noop,
          onCall: () => noop,
          openSurface: noop,
          closeSurface: noop,
          invalidateWorkspace: noop,
          requestInteraction: async () => ({ status: "cancelled" as const }),
          withWorkspaceFileLock: async () => {
            throw new Error("Tool catalog cannot write workspace files");
          },
          completeModel: async () => {
            throw new Error("Tool catalog cannot run model completions");
          },
          getActiveMode: () => null,
          onModeChange: () => noop,
          requestModeChange: async () => false,
          beginReviewHold: noop,
          settleReviewHold: noop,
        };
        const factory = await loadPackagePiExtensionFactory(entry.entryPath);
        if (entry.isCurrent?.() !== false)
          await invokePackagePiExtension(pi, { ...entry, gui, factory });
      },
    })),
  });
  await loader.reload();
  const byPath = new Map(
    loader.getExtensions().extensions.map((extension) => [extension.path, extension]),
  );
  return entries.flatMap((entry, index) => {
    const extension = byPath.get(`<inline:picode-tool-scan-${index}>`);
    if (!extension || entry.isCurrent?.() === false) return [];
    return [
      {
        entry,
        tools: [...extension.tools.values()]
          .filter(
            ({ definition }) =>
              definition.exposure !== "hidden" && isChildToolName(definition.name),
          )
          .map(({ definition }) => definition.name),
      },
    ];
  });
}

export function childPackagePiToolFactory(
  index: number,
  entry: NativePluginPiExtensionEntry,
  tools: ReadonlySet<string>,
  choices: PackageToolVisibility,
  branches: PackageBranchState,
) {
  return {
    name: `picode-child-package-tools-${index}`,
    hidden: true,
    factory: async (pi: ExtensionAPI) => {
      if (entry.isCurrent?.() === false) return;
      const factory = await loadPackagePiExtensionFactory(entry.entryPath);
      if (entry.isCurrent?.() === false) return;
      const current = entry.isCurrent ?? (() => true);
      const visibility = choices.bind(entry.pluginId, current);
      const gui = {
        ...entry.gui,
        toolVisibility: visibility.handle,
        branchState: branches.bind(entry.pluginId, current, entry.gui.sessionId),
        requestInteraction: async () => ({ status: "cancelled" as const }),
      };
      await invokePackagePiExtension(pi, { ...entry, factory, gui }, undefined, (api) => {
        api.registerTool = (tool) => {
          if (!tools.has(tool.name)) return;
          // 角色先筛注册；装配换代的执行复核由同一个包绑定包装器负责。
          pi.registerTool(visibility.wrap(tool));
        };
      });
    },
  };
}
