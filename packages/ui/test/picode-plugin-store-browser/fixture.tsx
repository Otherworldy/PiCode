import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID as official } from "@picode/shared";
import type { ZCodePluginInstallReview } from "@picode/shared";
import { TooltipProvider } from "../../src/components/ui/tooltip.js";
import { ServiceProvider } from "../../src/hooks/useServices.js";
import { PlatformProvider } from "../../src/hooks/usePlatform.js";
import { ZCodeIntlProvider } from "../../src/i18n/IntlProvider.js";
import type { PluginStoreOpenTarget } from "../../src/lib/pluginStoreNavigation.js";
import { PluginsSection } from "../../src/settings/PluginsSection.js";
import { TabStoreProvider, useTabStoreApi } from "../../src/store/TabStoreProvider.js";
import { useRemoteWorkspaceSessionStore } from "../../src/store/remoteWorkspaceSessionStore.js";
import { createPiSessionFixture } from "./piSessionFixture.js";

const path = "/fixture";
const search = new URLSearchParams(location.search);
const personal = "zcode-plugins-local";
const packages = [
  { id: `canvas@${personal}`, name: "canvas", marketplace: personal, installed: false },
  {
    id: `official-tool@${official}`,
    name: "official-tool",
    marketplace: official,
    installed: false,
  },
];
const restored = {
  id: `builtin@${official}`,
  name: "builtin",
  marketplace: official,
  installed: false,
};
let installed = [
  {
    id: "notes@removed",
    name: "notes",
    marketplace: "removed",
    version: "1.0.0",
    enabled: true,
    scope: "user",
  },
];
let restoreAvailable = true;
// 聚焦用例：overview 持续失败时，Host 仍能用 list 回退给出运行时行；
// 之后的重试必须重读 overview，而不是发来源更新请求。
let overviewFailing = search.get("overview") === "fail";
let listFallback = overviewFailing;
const calls: string[] = [];
const reviews: string[] = [];
const granted = new Set<string>();
const installDigest = "a".repeat(64);
const needsAsk = (id: string) =>
  id === "local-folder@picode-local" ||
  id === "local-ask@picode-local" ||
  id === "local-ask-fail@picode-local" ||
  id === `official-tool@${official}`;
const review = (pluginId: string): ZCodePluginInstallReview => ({
  pluginId,
  installDigest,
  capabilities:
    pluginId === "local-ask@picode-local" ? ["ask", "prompt"] : needsAsk(pluginId) ? ["ask"] : [],
  ...(pluginId === "local-ask@picode-local" ? { unsupportedCapabilities: ["prompt"] } : {}),
  canAuthorize: true,
});
const capabilityState = (pluginId: string) => ({
  pluginId,
  epoch: granted.has(pluginId) ? 1 : 0,
  sourceKind: pluginId.endsWith("@picode-local") ? "local" : "official",
  installDigest,
  capabilities: needsAsk(pluginId)
    ? [
        {
          kind: "ask",
          contributionIds: ["ask"],
          required: false,
          requestedVersion: 1,
          state: granted.has(pluginId) ? "granted" : "pending",
        },
      ]
    : [],
});
const sources = [official, personal].map((id) => ({ id, name: id, pluginCount: 1, source: {} }));
const scenario = {
  calls,
  reviews,
  grantCalls: [] as Array<{
    pluginId: string;
    capabilities: string[];
    expectedInstallDigest?: string;
  }>,
  deferPiCheck: false,
  releasePiCheck: () => {},
  deferPiInstall: false,
  releasePiInstall: () => {},
  // 测试手动放行一次重试，避免依赖 overview 调用次数。
  allowOverview: () => {
    overviewFailing = false;
  },
  navigate: (_target: PluginStoreOpenTarget) => {},
  attach: (_attachment: "A" | "B" | null) => {},
  remoteReads: [] as Array<{ host: string; remoteSessionId?: string; workspaceIdentity?: string }>,
  // 本地安装夹具：选择器返回的路径与调用记录，用于区分取消/成功/失败三种结果。
  localSelection: { file: null as string | null, directory: null as string | null },
  localPicks: [] as Array<"file" | "directory">,
};
Object.assign(window, { pluginScenario: scenario });
const platform = {
  canSelectFilePath: true,
  selectFile: async () => {
    scenario.localPicks.push("file");
    return scenario.localSelection.file;
  },
  selectDirectory: async () => {
    scenario.localPicks.push("directory");
    return scenario.localSelection.directory;
  },
} as never;
localStorage.setItem("zcode-locale-preference", search.get("locale") ?? "en-US");
const pluginManagementService = {
  listPlugins: async () => ({
    plugins: installed
      .filter(({ id }) => listFallback || needsAsk(id))
      .map(({ id, name, marketplace, enabled }) => ({
        id,
        name,
        marketplace,
        enabled,
        source: "cache",
        skillRootCount: 0,
        commandRootCount: 0,
        mcpServerNames: [],
        rootPath: `${path}/${name}`,
      })),
    diagnostics: [],
  }),
  getPluginsOverview: async () => {
    if (overviewFailing) throw new Error("fixture overview unavailable");
    listFallback = false;
    return {
      marketplaces: sources,
      availablePlugins: packages.map((item) => ({
        ...item,
        installed: installed.some(({ id }) => id === item.id),
      })),
      installedPlugins: installed,
      restorableBuiltins: restoreAvailable ? [restored] : [],
      diagnostics: [],
      capability: { supported: true },
    };
  },
  updatePluginMarketplace: async () => {
    calls.push("update");
    return { diagnostics: [] };
  },
  addPluginMarketplace: async ({ source }: { source: string }) => {
    if (source === "invalid") throw new Error("Invalid marketplace fixture");
    calls.push("add");
    sources.push({ id: "new-source", name: "new-source", pluginCount: 0, source: {} });
    return { diagnostics: [] };
  },
  installPlugin: async ({
    pluginName,
    marketplace,
    review: requestedReview,
  }: {
    pluginName: string;
    marketplace: string;
    review?: "preview" | ZCodePluginInstallReview[];
  }) => {
    const pluginId = `${pluginName}@${marketplace}`;
    if (requestedReview === "preview") {
      reviews.push(pluginId);
      return { diagnostics: [], installedPlugins: [], reviewedPlugins: [review(pluginId)] };
    }
    if (requestedReview?.[0]?.installDigest !== installDigest) throw new Error("Review required");
    calls.push("install");
    const record = {
      id: pluginId,
      name: pluginName,
      marketplace,
      version: "1.0.0",
      enabled: true,
      scope: "user",
    };
    installed = [...installed, record];
    return { diagnostics: [], installedPlugins: [record], dependencyClosure: [pluginId] };
  },
  uninstallPlugin: async ({ pluginId }: { pluginId: string }) => {
    calls.push("uninstall");
    installed = installed.filter(({ id }) => id !== pluginId);
    return { diagnostics: [] };
  },
  restoreBuiltinPlugin: async () => {
    calls.push("restore");
    restoreAvailable = false;
    return { diagnostics: [] };
  },
  // 本地导入：与真实 Host 相同，成功记为 `<name>@picode-local`；路径里带 reject 的包模拟校验失败。
  installLocalPlugin: async ({
    path,
    review: requestedReview,
  }: {
    path: string;
    review?: "preview" | ZCodePluginInstallReview[];
  }) => {
    if (path.includes("reject")) throw new Error("Local package has no plugin manifest");
    const name =
      path
        .split(/[\\/]/)
        .pop()
        ?.replace(/\.zip$/i, "") || "local";
    const pluginId = `${name}@picode-local`;
    if (requestedReview === "preview") {
      reviews.push(pluginId);
      return { diagnostics: [], installedPlugins: [], reviewedPlugins: [review(pluginId)] };
    }
    if (requestedReview?.[0]?.installDigest !== installDigest) throw new Error("Review required");
    calls.push("install-local");
    const record = {
      id: pluginId,
      name,
      marketplace: "picode-local",
      version: "1.0.0",
      enabled: true,
      scope: "user",
    };
    installed = [...installed, record];
    return { diagnostics: [], installedPlugins: [record], dependencyClosure: [pluginId] };
  },
  getPluginCapabilities: async ({ pluginId }: { pluginId: string }) => ({
    capability: { supported: true, protocolVersion: 1 },
    plugins: [capabilityState(pluginId)],
  }),
  grantPluginCapabilities: async ({
    pluginId,
    capabilities,
    expectedInstallDigest,
  }: {
    pluginId: string;
    capabilities: string[];
    expectedInstallDigest?: string;
  }) => {
    if (!installed.some(({ id }) => id === pluginId) || expectedInstallDigest !== installDigest) {
      throw new Error("Grant did not match an installed package");
    }
    scenario.grantCalls.push({ pluginId, capabilities, expectedInstallDigest });
    if (pluginId === "local-ask-fail@picode-local") throw new Error("Fixture refused the grant");
    granted.add(pluginId);
    return {
      capability: { supported: true, protocolVersion: 1 },
      state: capabilityState(pluginId),
      diagnostics: [],
    };
  },
  revokePluginCapabilities: async ({ pluginId }: { pluginId: string }) => {
    granted.delete(pluginId);
    return {
      capability: { supported: true, protocolVersion: 1 },
      state: capabilityState(pluginId),
      diagnostics: [],
    };
  },
  describePlugin: async () => ({ diagnostics: [], components: [] }),
};
const services = { pluginManagementService, zcodeSessionService: createPiSessionFixture(scenario) };
const remoteIdentity = "fixture-remote-workspace";
const routedServices = (host: "A" | "B") => ({
  ...services,
  pluginManagementService: {
    ...pluginManagementService,
    getPluginsOverview: async (target: {
      remoteSessionId?: string;
      workspaceIdentity?: string;
    }) => {
      scenario.remoteReads.push({ host, ...target });
      const overview = await pluginManagementService.getPluginsOverview();
      return {
        ...overview,
        installedPlugins: [],
        restorableBuiltins: [],
        availablePlugins: [
          {
            id: `plugin-${host}@market-${host}`,
            name: `Host ${host}`,
            marketplace: `market-${host}`,
            installed: false,
          },
        ],
        marketplaces: [
          { id: `market-${host}`, name: `market-${host}`, source: {}, pluginCount: 1 },
        ],
      };
    },
  },
});

function Scenario() {
  const [navigation, navigate] = useState<{ version: number; target?: PluginStoreOpenTarget }>({
    version: 0,
  });
  const tabs = useTabStoreApi();
  useEffect(() => {
    tabs.setState({
      tabs: [
        { kind: "workspace", id: "fixture", label: "Fixture", workspacePath: path },
        {
          kind: "workspace",
          id: "fixture-remote",
          label: "Remote",
          workspacePath: path,
          workspaceIdentity: remoteIdentity,
        },
      ],
    });
  }, [tabs]);
  scenario.navigate = (target) => navigate((current) => ({ target, version: current.version + 1 }));
  scenario.attach = (attachment) => {
    const store = useRemoteWorkspaceSessionStore.getState();
    const current = store.sessionIdByWorkspaceIdentity[remoteIdentity];
    if (current) store.unregisterSession(current);
    if (attachment) {
      store.registerSession({
        sessionId: attachment,
        services: routedServices(attachment) as never,
      });
      store.bindWorkspaceIdentity(remoteIdentity, attachment);
    }
  };
  return (
    <PluginsSection
      key={navigation.version}
      workspacePath={path}
      pluginStoreTarget={navigation.target}
    />
  );
}

createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <TabStoreProvider>
      <ServiceProvider services={services as never}>
        <PlatformProvider platform={platform}>
          <ZCodeIntlProvider>
            <Scenario />
          </ZCodeIntlProvider>
        </PlatformProvider>
      </ServiceProvider>
    </TabStoreProvider>
  </TooltipProvider>,
);
