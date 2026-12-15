/* eslint-disable max-lines -- 插件页夹具集中承载市场、安装、配置与作用域场景的假服务；拆分会把同一场景的预期和桩分到两处。 */
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  BUILT_IN_SUBAGENTS,
  PICODE_OFFICIAL_PLUGIN_MARKETPLACE_ID as picodeOfficial,
  ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID as official,
} from "@picode/shared";
import type { ZCodeNativePluginPageTarget, ZCodePluginInstallReview } from "@picode/shared";
import { TooltipProvider } from "../../src/components/ui/tooltip.js";
import { ServiceProvider } from "../../src/hooks/useServices.js";
import { PlatformProvider } from "../../src/hooks/usePlatform.js";
import { ZCodeIntlProvider } from "../../src/i18n/IntlProvider.js";
import type { PluginStoreOpenTarget } from "../../src/lib/pluginStoreNavigation.js";
import { SubagentsSection } from "../../src/settings/SubagentsSection.js";
import { PluginsSection } from "../../src/settings/PluginsSection.js";
import { TabStoreProvider, useTabStoreApi } from "../../src/store/TabStoreProvider.js";
import { useRemoteWorkspaceSessionStore } from "../../src/store/remoteWorkspaceSessionStore.js";
import {
  createCapabilityFixture,
  installDigest,
  installIdentity,
  type GrantedCall,
} from "./capabilityFixture.js";
import { createPiSessionFixture } from "./piSessionFixture.js";

const path = "/fixture";
const secondPath = "/fixture-two";
const search = new URLSearchParams(location.search);
const toolsFixture = search.get("subagent-tools") === "1";
const configFixture = search.get("config") === "1";
const pageOrigin = search.get("settingsPageOrigin");
const configId = "config-probe@picode-local";
// 配置按设置视图分层：User 层是默认值，每个工作区各自保存自己的覆盖。
// 夹具只保留普通值与「敏感字段已保存」的布尔，不存任何敏感内容。
type ConfigLayer = { region?: string; savedToken?: boolean };
const userLayer: ConfigLayer = {};
const workspaceLayers: Record<string, ConfigLayer> = {};
function configLayer(scope: string, workspacePath: string): ConfigLayer {
  if (scope !== "workspace") return userLayer;
  workspaceLayers[workspacePath] ??= {};
  return workspaceLayers[workspacePath];
}
/** 与 Host 一致：视图返回该层生效值与非敏感已保存值，来源逐键给出 user / workspace。 */
function configProjection(workspacePath: string, configScope?: string) {
  const workspace = configScope === "workspace" ? (workspaceLayers[workspacePath] ?? {}) : {};
  const region = workspace.region ?? userLayer.region;
  const token = workspace.savedToken === true || userLayer.savedToken === true;
  return {
    configuredOptions: region === undefined ? {} : { region },
    optionSources: {
      ...(region === undefined
        ? {}
        : { region: workspace.region !== undefined ? "workspace" : "user" }),
      ...(token ? { token: workspace.savedToken === true ? "workspace" : "user" } : {}),
    },
  };
}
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
let installed: Array<{ id: string; name: string; marketplace: string; version: string; enabled: boolean; scope: string; installIdentity?: string }> = [
  {
    installIdentity,
    id: "notes@removed",
    name: "notes",
    marketplace: "removed",
    version: "1.0.0",
    enabled: true,
    scope: "user",
  },
];
let restoreAvailable = true;
if (configFixture) {
  installed.push({ id: configId, name: "config-probe", marketplace: "picode-local", version: "1.0.0", enabled: true, scope: "user" });
}
// 旧宿主兼容用例：只支持协议 v1，没有成形状 UI 授权与可用性维度。
const legacyHost = search.get("legacyHost") === "1";
if (legacyHost) {
  installed = [
    ...installed,
    {
      id: "local-ask@picode-local",
      marketplace: "picode-local",
      name: "local-ask",
      version: "1.0.0",
      enabled: true,
      scope: "user",
    },
  ];
}
// 聚焦用例：overview 持续失败时，Host 仍能用 list 回退给出运行时行；
// 之后的重试必须重读 overview，而不是发来源更新请求。
let overviewFailing = search.get("overview") === "fail";
let listFallback = overviewFailing;
const calls: string[] = [];
const reviews: string[] = [];
const capabilities = createCapabilityFixture();
const { capabilityState, review } = capabilities;
const needsAsk = capabilities.needsAsk;
// 来源开关状态放在 sessionStorage：同一页面内的导航（含 ?overview=fail 等重载）
// 保留已提交的开关，才能验证「切换后重读仍是同一事实」。
const sourceStateKey = "picode-fixture-source-states";
function readSourceStates(): Record<string, boolean> {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(sourceStateKey) ?? "{}");
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}
let sourceStates: Record<string, boolean> = readSourceStates();
const sourceEnabled = (id: string): boolean => sourceStates[id] !== false;
function assertInstallSourceEnabled(marketplace: string): void {
  if (!sourceEnabled(marketplace)) {
    throw new Error("Marketplace source is disabled: " + marketplace);
  }
}
// lastUpdated 默认新鲜：自动刷新被节流挡住，历史断言只留下用户显式动作。
// ?staleSources=1 时给公开来源一个过期时间戳，用来验证关闭来源不参与自动刷新。
const staleSources = search.get("staleSources") === "1";
const sourceTimestamp = () =>
  staleSources ? "2000-01-01T00:00:00.000Z" : new Date().toISOString();
// 显式新增的来源（add 用例）追加在这里，摘要形状与既有来源一致。
const extraSourceIds: string[] = [];
const sources = () =>
  [official, picodeOfficial, personal, ...extraSourceIds].map((id) => ({
    id,
    name: id,
    pluginCount: 1,
    source: {},
    lastUpdated: sourceTimestamp(),
  }));
const scenario = {
  calls,
  // 来源开关提交记录：验证界面走显式写命令而不是靠本地改状态。
  sourceCalls: [] as Array<{ id: string; enabled: boolean }>,
  pageCalls: [] as string[],
  settingsPageListCalls: 0,
  rejectPageSave: false,
  rejectConfig: false,
  configCalls: [] as Array<{
    optionKeys: string[];
    clearOptionKeys: string[];
    credentialOptionKeys: string[];
    scope: string;
    workspacePath: string;
  }>,
  // 每次列表读取的目标与配置层：用来证明两个设置视图各自读自己的层。
  listCalls: [] as Array<{ workspacePath: string; configScope: string }>,
  reviews,
  grantCalls: [] as Array<GrantedCall>,
  deferSourceToggle: false,
  releaseSourceToggle: () => {},
  // 模拟“预览打开后来源被关闭”：确认阶段必须被 Host 拒绝。
  disableOnPreview: false,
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
  // 夹具模拟本机 Desktop 设置页：成形状能力授权只在带桌面专用端口的目标上可达，
  // 手机／Web 的 platform 没有这个端口，也就不会展示对应入口。
  pluginSandbox: {},
  ...(pageOrigin ? { resolveNativePluginPageOrigin: async () => pageOrigin } : {}),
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
  listPlugins: async ({
    workspacePath,
    configScope,
  }: {
    workspacePath: string;
    configScope?: string;
  }) => {
    scenario.listCalls.push({ workspacePath, configScope: configScope ?? "effective" });
    return {
      plugins: installed
        .filter(({ id }) => listFallback || needsAsk(id) || id === configId)
        .map(({ id, name, marketplace, enabled }) => ({
          id,
          name,
          marketplace,
          enabled,
          source: "cache",
          skillRootCount: 0,
          commandRootCount: 0,
          mcpServerNames: [],
          rootPath: `${workspacePath}/${name}`,
          ...(id === configId ? {
            userConfig: {
              region: { type: "string", default: "fixture-default" },
              token: { type: "string", sensitive: true },
            },
            ...configProjection(workspacePath, configScope),
          } : {}),
        })),
      diagnostics: [],
    };
  },
  configurePlugin: async ({ pluginId, workspacePath, options, clearOptionKeys = [], credentialOptionKeys = [], scope }: {
    pluginId: string; workspacePath: string; options: Record<string, string>; clearOptionKeys?: string[]; credentialOptionKeys?: string[]; scope: string;
  }) => {
    if (
      pluginId !== configId ||
      (workspacePath !== path && workspacePath !== secondPath)
    ) {
      throw new Error("Unexpected configuration target");
    }
    scenario.configCalls.push({
      optionKeys: Object.keys(options).sort(),
      clearOptionKeys,
      credentialOptionKeys,
      scope,
      workspacePath,
    });
    if (scenario.rejectConfig) throw new Error("Fixture rejected configuration");
    const layer = configLayer(scope, workspacePath);
    if (options.region !== undefined) layer.region = options.region;
    if (options.token) layer.savedToken = true;
    if (clearOptionKeys?.includes("region")) delete layer.region;
    if (clearOptionKeys?.includes("token")) delete layer.savedToken;
    return { diagnostics: [] };
  },
  getPluginsOverview: async () => {
    if (overviewFailing) throw new Error("fixture overview unavailable");
    listFallback = false;
    return {
      marketplaces: sources(),
      availablePlugins: packages
        .filter((item) => sourceEnabled(item.marketplace))
        .map((item) => ({
          ...item,
          installed: installed.some(({ id }) => id === item.id),
        })),
      installedPlugins: installed,
      restorableBuiltins: restoreAvailable ? [restored] : [],
      diagnostics: [],
      capability: { supported: true },
    };
  },
  // 新读方法：只有它存在时界面才显示来源开关。
  getPluginsOverviewWithSources: async () => {
    const overview = await pluginManagementService.getPluginsOverview();
    return {
      ...overview,
      marketplaceSources: sources().map(({ id }) => ({
        enabled: sourceEnabled(id),
        id,
      })),
    };
  },
  setMarketplaceSourceEnabled: async ({
    marketplace,
    enabled,
  }: {
    marketplace: string;
    enabled: boolean;
  }) => {
    scenario.sourceCalls.push({ id: marketplace, enabled });
    if (!sources().some(({ id }) => id === marketplace)) {
      throw new Error("Unknown marketplace: " + marketplace);
    }
    if (scenario.deferSourceToggle) {
      // 确定性挂起：验证同一行在开关在途时的忙碌互斥。
      await new Promise<void>((resolve) => {
        scenario.releaseSourceToggle = resolve;
      });
    }
    sourceStates = { ...sourceStates, [marketplace]: enabled };
    sessionStorage.setItem(sourceStateKey, JSON.stringify(sourceStates));
    return { marketplace: { enabled: sourceEnabled(marketplace), id: marketplace } };
  },
  updatePluginMarketplace: async ({ marketplace }: { marketplace?: string } = {}) => {
    // 带上来源 id：自动刷新是否跳过了关闭来源只能靠这条记录证明。
    calls.push(marketplace ? "update:" + marketplace : "update");
    return { diagnostics: [] };
  },
  addPluginMarketplace: async ({ source }: { source: string }) => {
    if (source === "invalid") throw new Error("Invalid marketplace fixture");
    calls.push("add");
    extraSourceIds.push("new-source");
    return { diagnostics: [] };
  },
  installPlugin: async ({
    pluginName,
    marketplace,
    review: requestedReview,
    protocolVersion,
  }: {
    pluginName: string;
    marketplace: string;
    review?: "preview" | ZCodePluginInstallReview[];
    protocolVersion?: number;
  }) => {
    const pluginId = `${pluginName}@${marketplace}`;
    // 与 Host 一致：关闭来源不接受安装；预览期间来源被关闭，确认阶段也必须被拒。
    assertInstallSourceEnabled(marketplace);
    if (requestedReview === "preview") {
      reviews.push(pluginId);
      if (scenario.disableOnPreview) {
        sourceStates = { ...sourceStates, [marketplace]: false };
        sessionStorage.setItem(sourceStateKey, JSON.stringify(sourceStates));
      }
      return { diagnostics: [], installedPlugins: [], reviewedPlugins: [review(pluginId)] };
    }
    assertInstallSourceEnabled(marketplace);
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
    return {
      diagnostics: [],
      installedPlugins: [
        {
          ...record,
          // 与宿主一致：v2 安装回执才带安装实例身份。
          ...(protocolVersion === 2 ? { installIdentity } : {}),
        },
      ],
      dependencyClosure: [pluginId],
    };
  },
  uninstallPlugin: async (params: { pluginId: string; keepData?: boolean }) => {
    calls.push(Object.hasOwn(params, "keepData") ? `uninstall:keepData=${params.keepData}` : "uninstall");
    installed = installed.filter(({ id }) => id !== params.pluginId);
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
    protocolVersion,
  }: {
    path: string;
    review?: "preview" | ZCodePluginInstallReview[];
    protocolVersion?: number;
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
    return {
      diagnostics: [],
      installedPlugins: [
        {
          ...record,
          // 安装并授权时需要把这一代身份带回；只安装保持旧回应。
          ...(protocolVersion === 2 ? { installIdentity } : {}),
        },
      ],
      dependencyClosure: [pluginId],
    };
  },
  getPluginCapabilities: async ({
    pluginId,
    protocolVersion,
  }: {
    pluginId: string;
    protocolVersion?: number;
  }) => {
    if (!legacyHost) {
      return {
        capability: { protocolVersion: 2, supported: true },
        plugins: [capabilityState(pluginId)],
      };
    }
    // 旧宿主不认识 v2：明确不支持，由设置页退回 v1 视图而不是假装没有能力。
    if (protocolVersion === 2) {
      return {
        capability: {
          protocolVersion: 2,
          reason: "protocol_version_unsupported",
          supported: false,
        },
        plugins: [],
      };
    }
    const state = capabilityState(pluginId);
    return {
      capability: { protocolVersion: 1, supported: true },
      plugins: [
        {
          epoch: state.epoch,
          pluginId: state.pluginId,
          sourceKind: state.sourceKind,
          installDigest: state.installDigest,
          capabilities: state.capabilities.map(({ available: _available, ...legacy }) => legacy),
        },
      ],
    };
  },
  grantPluginCapabilities: async (params: GrantedCall) => {
    if (!installed.some(({ id }) => id === params.pluginId)) {
      throw new Error("Grant did not match an installed package");
    }
    scenario.grantCalls.push(params);
    return capabilities.grant(params);
  },
  revokePluginCapabilities: async (params: {
    pluginId: string;
    capabilities?: string[];
    uiCapabilityIds?: string[];
    protocolVersion?: number;
  }) => capabilities.revoke(params),
  describePlugin: async () => ({ diagnostics: [], components: [] }),
};
const nativePluginPageService = {
  async control(target: ZCodeNativePluginPageTarget) {
    switch (target.kind) {
      case "listSettingsPages":
        scenario.settingsPageListCalls++;
        return { status: "listedSettingsPages", pages: target.installedPluginId === configId ? [
          { pluginId: configId, title: "Installed ZIP settings", contributionId: "config", viewId: "fixture-view" },
        ] : [] };
      case "openSettingsPage":
        if (target.installedPluginId !== configId || target.viewId !== "fixture-view" || target.contributionId !== "config") throw new Error("Page target changed");
        scenario.pageCalls.push("open");
        return { status: "openedSettingsPage", instance: {
          pluginId: configId, contributionId: "config", viewId: "fixture-view", instanceId: "fixture-instance",
          generation: 1, token: "A".repeat(43), entry: "settings/index.html",
        } };
      case "configureSettingsPage":
        if (target.instanceId !== "fixture-instance") throw new Error("Page instance changed");
        scenario.pageCalls.push(`save:${target.scope}`);
        if (scenario.rejectPageSave) return { status: "closed" };
        await pluginManagementService.configurePlugin({
          pluginId: configId, workspacePath: target.workspace.workspacePath, options: target.options as Record<string, string>,
          scope: target.scope, clearOptionKeys: target.clearOptionKeys, credentialOptionKeys: target.credentialOptionKeys,
        });
        return { status: "saved" };
      case "close":
        scenario.pageCalls.push(`close:${target.workspace.workspacePath}`);
        return { status: "closed" };
      default:
        throw new Error("Unsupported fixture operation");
    }
  },
};
const subagentToolWrites: unknown[] = [];
let scoutEnabled = true;
const subagentToolFixture = {
  subagentsService: {
    async list() {
      const scout = BUILT_IN_SUBAGENTS.find((agent) => agent.name === "scout")!;
      return { agents: [{ ...scout, id: "built-in:built-in:scout", scope: "built-in", source: "built-in", enabled: scoutEnabled, readOnly: true }], pluginAgents: [], capability: { userScopeAvailable: true } };
    },
    async setEnabled({ agentId, enabled }: { agentId: string; enabled: boolean }) {
      if (agentId !== "built-in:built-in:scout") throw new Error("wrong subagent id");
      scoutEnabled = enabled;
    },
    async setBuiltInModelOverride() {},
    async setBuiltInToolOverride(input: unknown) { subagentToolWrites.push(input); },
  },
  zcodeAgentService: {
    async getAgentToolCatalog({ workspacePath }: { workspacePath: string }) {
      if (workspacePath !== path) throw new Error("wrong target workspace");
      return { tools: [
        { name: "read", source: "builtin" },
        { name: "pi_probe", source: "extension" },
        { name: "native_probe", source: "nativePlugin" },
      ] };
    },
  },
};
if (toolsFixture) Object.assign(window, { subagentToolWrites });
const services = {
  pluginManagementService,
  zcodeSessionService: createPiSessionFixture(scenario),
  ...(pageOrigin ? { nativePluginPageService } : {}),
  ...(toolsFixture ? subagentToolFixture : {}),
};
const remoteIdentity = "fixture-remote-workspace";
const routedServices = (host: "A" | "B") => {
  // 远端 Host 的两种读方法必须返回同一份宿主投影，否则新读方法会串到本地夹具。
  const readRouted = async (target: {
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
  };
  return {
    ...services,
    pluginManagementService: {
      ...pluginManagementService,
      getPluginsOverview: readRouted,
      getPluginsOverviewWithSources: async (target: {
        remoteSessionId?: string;
        workspaceIdentity?: string;
      }) => ({
        ...(await readRouted(target)),
        marketplaceSources: [{ enabled: true, id: `market-${host}` }],
      }),
    },
  };
};

function Scenario() {
  const [navigation, navigate] = useState<{ version: number; target?: PluginStoreOpenTarget }>({
    version: 0,
  });
  const tabs = useTabStoreApi();
  useEffect(() => {
    tabs.setState({
      tabs: [
        { kind: "workspace", id: "fixture", label: "Fixture", workspacePath: path },
        // 第二个本地工作区：用来验证 Workspace 覆盖不会跨项目泄漏。
        { kind: "workspace", id: "fixture-two", label: "Second", workspacePath: secondPath },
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
  if (toolsFixture) return <SubagentsSection />;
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
