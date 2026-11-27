import type { IPluginManagementService } from "@picode/services";
import {
  PLUGIN_UI_CAPABILITY_PROTOCOL_VERSION,
  type ZCodePluginInstallReview,
} from "@picode/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  collectGrantPlan,
  hasReviewPermissions,
  type PendingPluginInstallReview,
} from "./pluginInstallReview.js";
import { usePluginManagementStore as store } from "./pluginManagementStore.js";

const workspace = { workspacePath: "/workspace", workspaceIdentity: "remote-workspace" };
const digest = "a".repeat(64);

const review = (overrides: Partial<ZCodePluginInstallReview> = {}): ZCodePluginInstallReview => ({
  canAuthorize: true,
  capabilities: [],
  installDigest: digest,
  pluginId: "sample@picode-local",
  ...overrides,
});

const uiCapability = (id: string, state: "granted" | "pending" | "revoked" = "pending") => ({
  available: false,
  contributionIds: ["panel"],
  id,
  required: false,
  scope: "session" as const,
  state,
  version: 1,
});

function service(options: { installIdentity?: string } = {}) {
  const calls: string[] = [];
  // 安装回执带的就是这次实际落盘的那一代；store 授权时必须用它。
  const receiptIdentity = options.installIdentity ?? "c".repeat(64);
  const installLocalPlugin = vi.fn(async (_params?: Record<string, unknown>) => {
    calls.push("install");
    return {
      dependencyClosure: ["sample@picode-local"],
      diagnostics: [],
      installedPlugins: [
        {
          enabled: true,
          id: "sample@picode-local",
          installIdentity: receiptIdentity,
          marketplace: "picode-local",
          name: "sample",
          scope: "user" as const,
          version: "1.0.0",
        },
      ],
    };
  });
  const grantPluginCapabilities = vi.fn(async (params: Record<string, unknown>) => {
    calls.push("grant");
    const kinds = (params.capabilities as string[] | undefined) ?? [];
    return {
      capability: { protocolVersion: 2, supported: true },
      diagnostics: [],
      state: {
        capabilities: kinds.map((kind) => ({
          available: true,
          contributionIds: [kind],
          kind,
          required: false,
          requestedVersion: 1,
          state: "granted",
        })),
        epoch: 1,
        installDigest: digest,
        installIdentity: "b".repeat(64),
        pluginId: String(params.pluginId),
        uiCapabilities: [uiCapability("session.read", "granted"), uiCapability("session.input")],
      },
    };
  });
  const api = {
    getPluginCapabilities: vi.fn(async () => ({
      capability: { supported: true },
      diagnostics: [],
      plugins: [],
    })),
    getPluginsOverview: vi.fn(async () => ({
      availablePlugins: [],
      capability: { supported: true },
      diagnostics: [],
      installedPlugins: [],
      marketplaces: [{ id: "picode-local", name: "picode-local", pluginCount: 1, source: {} }],
      restorableBuiltins: [],
    })),
    grantPluginCapabilities,
    installLocalPlugin,
    listPlugins: vi.fn(async () => ({ diagnostics: [], plugins: [] })),
  } as unknown as IPluginManagementService;
  return { api, calls, grantPluginCapabilities, installLocalPlugin };
}

beforeEach(() => store.setState(store.getInitialState(), true));

describe("install review grant plan", () => {
  it("lists shaped ui capabilities separately from legacy kinds", () => {
    const pending = review({
      capabilities: ["ask"],
      uiCapabilities: [
        {
          available: false,
          contributionIds: ["panel"],
          id: "session.read",
          required: true,
          scope: "session",
          version: 1,
        },
        {
          available: false,
          contributionIds: ["panel"],
          id: "projects.read",
          required: false,
          scope: "workspace",
          version: 1,
        },
      ],
    });
    expect(hasReviewPermissions([pending])).toBe(true);
    expect(collectGrantPlan([pending])).toEqual([
      {
        capabilities: ["ask"],
        installDigest: digest,
        pluginId: "sample@picode-local",
        uiCapabilities: [
          { id: "session.read", scope: "session", version: 1 },
          { id: "projects.read", scope: "workspace", version: 1 },
        ],
      },
    ]);
  });

  it("leaves shaped ui capabilities out of the plan when the target is not the local Desktop", () => {
    const pending = review({
      capabilities: ["ask"],
      uiCapabilities: [
        {
          available: false,
          contributionIds: ["panel"],
          id: "session.read",
          required: true,
          scope: "session",
          version: 1,
        },
      ],
    });
    // 非本机 Desktop 提交 v2 载荷会被服务端整单拒绝，连带 legacy kind 也授不上。
    expect(collectGrantPlan([pending], { includeUiCapabilities: false })).toEqual([
      { capabilities: ["ask"], installDigest: digest, pluginId: "sample@picode-local" },
    ]);
    expect(
      collectGrantPlan([review({ uiCapabilities: pending.uiCapabilities })], {
        includeUiCapabilities: false,
      }),
    ).toEqual([]);
  });

  it("keeps plugins whose only permissions are shaped ui capabilities", () => {
    expect(
      hasReviewPermissions([
        review({
          uiCapabilities: [
            {
              available: false,
              contributionIds: ["panel"],
              id: "session.read",
              required: true,
              scope: "session",
              version: 1,
            },
          ],
        }),
      ]),
    ).toBe(true);
    expect(
      collectGrantPlan([review({ capabilities: ["prompt"], unsupportedCapabilities: ["prompt"] })]),
    ).toEqual([]);
  });

  it("preserves pathPrefixes in collectGrantPlan when declared on uiCapabilities", () => {
    const plan = collectGrantPlan([
      review({
        uiCapabilities: [
          {
            available: true,
            contributionIds: ["memory-pane"],
            id: "workspace.files.write",
            pathPrefixes: [".pi/memory"],
            required: true,
            scope: "workspace",
            version: 1,
          },
        ],
      }),
    ]);
    expect(plan[0]?.uiCapabilities).toEqual([
      { id: "workspace.files.write", pathPrefixes: [".pi/memory"], scope: "workspace", version: 1 },
    ]);
  });
});

describe("install then grant", () => {
  const pending: PendingPluginInstallReview = {
    reviewed: [
      review({
        capabilities: ["ask"],
        uiCapabilities: [
          {
            available: false,
            contributionIds: ["panel"],
            id: "session.read",
            required: true,
            scope: "session",
            version: 1,
          },
        ],
      }),
    ],
    source: { kind: "local", path: "/workspace/sample.zip" },
  };

  it("installs before granting and submits the reviewed digest with shaped capabilities", async () => {
    const { api, calls, grantPluginCapabilities, installLocalPlugin } = service();
    await store.getState().initialize({
      ...workspace,
      localDesktopHost: true,
      pluginService: api,
      configScope: "user",
    });
    store.setState({ installReview: pending });

    expect(await store.getState().commitPluginInstallReview("install-and-grant", api)).toBe(true);

    expect(calls).toEqual(["install", "grant"]);
    expect(installLocalPlugin).toHaveBeenCalledOnce();
    expect(grantPluginCapabilities).toHaveBeenCalledWith({
      capabilities: ["ask"],
      expectedInstallDigest: digest,
      expectedInstallIdentity: "c".repeat(64),
      pluginId: "sample@picode-local",
      protocolVersion: PLUGIN_UI_CAPABILITY_PROTOCOL_VERSION,
      uiCapabilities: [{ id: "session.read", scope: "session", version: 1 }],
      workspaceIdentity: "remote-workspace",
      workspacePath: "/workspace",
    });
    // 需要安装实例身份时才把安装请求升到 v2。
    expect(installLocalPlugin.mock.calls[0]?.[0]).toMatchObject({
      protocolVersion: PLUGIN_UI_CAPABILITY_PROTOCOL_VERSION,
    });
    expect(store.getState().installReviewGrantFailure).toBeNull();
  });

  it("submits only legacy kinds when the target is not the local Desktop", async () => {
    const { api, calls, grantPluginCapabilities, installLocalPlugin } = service();
    await store.getState().initialize({
      ...workspace,
      localDesktopHost: false,
      pluginService: api,
      configScope: "user",
    });
    store.setState({ installReview: pending });

    expect(await store.getState().commitPluginInstallReview("install-and-grant", api)).toBe(true);

    expect(calls).toEqual(["install", "grant"]);
    // 不带 protocolVersion 与 uiCapabilities：请求形状与旧客户端一致。
    expect(grantPluginCapabilities).toHaveBeenCalledWith({
      capabilities: ["ask"],
      expectedInstallDigest: digest,
      pluginId: "sample@picode-local",
      workspaceIdentity: "remote-workspace",
      workspacePath: "/workspace",
    });
    // 非本机目标没有 shaped 授权，安装请求保持旧形状（不带 protocolVersion）。
    expect(installLocalPlugin.mock.calls[0]?.[0] ?? {}).not.toHaveProperty("protocolVersion");
  });

  it("authorizes with the install receipt identity instead of re-reading the newest one", async () => {
    // 安装回执是 A；库存/能力面之后可能已经变成 B（同内容重装）。授权必须用 A 提交，
    // 由宿主按旧身份拒绝，而不是静默绑到 B。
    const { api, grantPluginCapabilities, installLocalPlugin } = service({
      installIdentity: "a".repeat(64),
    });
    const capabilities = vi.spyOn(api, "getPluginCapabilities");
    await store.getState().initialize({
      ...workspace,
      localDesktopHost: true,
      pluginService: api,
      configScope: "user",
    });
    store.setState({ installReview: pending });

    expect(await store.getState().commitPluginInstallReview("install-and-grant", api)).toBe(true);
    expect(installLocalPlugin).toHaveBeenCalledOnce();
    expect(grantPluginCapabilities).toHaveBeenCalledWith(
      expect.objectContaining({ expectedInstallIdentity: "a".repeat(64) }),
    );
    // 授权前不做任何能力重读：最新身份（mock 的 `b`）不能替代安装回执。
    expect(capabilities).not.toHaveBeenCalled();
  });

  it("refuses to grant when the user only installs", async () => {
    const { api, calls, grantPluginCapabilities } = service();
    await store.getState().initialize({
      ...workspace,
      localDesktopHost: true,
      pluginService: api,
      configScope: "user",
    });
    store.setState({ installReview: pending });

    expect(await store.getState().commitPluginInstallReview("install", api)).toBe(true);

    expect(calls).toEqual(["install"]);
    expect(grantPluginCapabilities).not.toHaveBeenCalled();
  });

  it("reports a refused shaped grant without failing the finished install", async () => {
    const { api } = service();
    (api.grantPluginCapabilities as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("Host refused the shaped grant"),
    );
    await store.getState().initialize({
      ...workspace,
      localDesktopHost: true,
      pluginService: api,
      configScope: "user",
    });
    store.setState({ installReview: pending });

    expect(await store.getState().commitPluginInstallReview("install-and-grant", api)).toBe(true);
    expect(store.getState().error).toBeNull();
    expect(store.getState().installReviewGrantFailure).toMatch(/refused the shaped grant/u);
  });
});
