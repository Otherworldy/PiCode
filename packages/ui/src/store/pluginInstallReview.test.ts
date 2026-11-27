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

describe("concurrent install previews and review queue", () => {
  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, reject, resolve };
  }

  function marketplaceService() {
    const installPlugin = vi.fn();
    const grantPluginCapabilities = vi.fn(async (params: Record<string, unknown>) => ({
      capability: { protocolVersion: 2, supported: true },
      diagnostics: [],
      state: {
        capabilities: [],
        epoch: 1,
        installDigest: digest,
        installIdentity: "c".repeat(64),
        pluginId: String(params.pluginId),
        uiCapabilities: [uiCapability("session.read", "granted")],
      },
    }));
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
        marketplaces: [],
        restorableBuiltins: [],
      })),
      grantPluginCapabilities,
      installPlugin,
      listPlugins: vi.fn(async () => ({ diagnostics: [], plugins: [] })),
    } as unknown as IPluginManagementService;
    return { api, grantPluginCapabilities, installPlugin };
  }

  it("tracks two concurrent install previews simultaneously and queues the second review without overwriting the first", async () => {
    const { api, installPlugin } = marketplaceService();
    const previewA = deferred<Record<string, unknown>>();
    const previewB = deferred<Record<string, unknown>>();

    installPlugin.mockImplementation((params: Record<string, unknown>) => {
      if (params.review === "preview" && params.pluginName === "plugin-a") return previewA.promise;
      if (params.review === "preview" && params.pluginName === "plugin-b") return previewB.promise;
      return Promise.resolve({
        dependencyClosure: [`${String(params.pluginName)}@official`],
        diagnostics: [],
        installedPlugins: [
          {
            enabled: true,
            id: `${String(params.pluginName)}@official`,
            installIdentity: "c".repeat(64),
            marketplace: "official",
            name: String(params.pluginName),
            scope: "user" as const,
            version: "1.0.0",
          },
        ],
      });
    });

    await store.getState().initialize({
      ...workspace,
      localDesktopHost: true,
      pluginService: api,
      configScope: "user",
    });

    // 先点 A，再在 A 还在安装中时点 B，同时再重复点一次 A（应去重）。
    const taskA = store.getState().previewPluginInstall("plugin-a", "official", api, "user");
    const taskB = store.getState().previewPluginInstall("plugin-b", "official", api, "user");
    const duplicateA = await store.getState().previewPluginInstall("plugin-a", "official", api, "user");

    expect(duplicateA).toBe(false);
    expect(installPlugin).toHaveBeenCalledTimes(2);
    expect(store.getState().activeOperationIds).toEqual([
      "plugin:install:plugin-a@official",
      "plugin:install:plugin-b@official",
    ]);

    // A 先返回需要权限确认，B 紧接着也返回需要权限确认：B 进队列而不覆盖 A。
    previewA.resolve({
      dependencyClosure: ["plugin-a@official"],
      diagnostics: [],
      installedPlugins: [],
      reviewedPlugins: [
        review({
          pluginId: "plugin-a@official",
          uiCapabilities: [
            {
              available: true,
              contributionIds: ["panel"],
              id: "session.read",
              required: true,
              scope: "session",
              version: 1,
            },
          ],
        }),
      ],
    });
    expect(await taskA).toBe(true);
    expect(store.getState().installReview?.reviewed[0]?.pluginId).toBe("plugin-a@official");

    previewB.resolve({
      dependencyClosure: ["plugin-b@official"],
      diagnostics: [],
      installedPlugins: [],
      reviewedPlugins: [
        review({
          pluginId: "plugin-b@official",
          uiCapabilities: [
            {
              available: true,
              contributionIds: ["panel"],
              id: "session.read",
              required: true,
              scope: "session",
              version: 1,
            },
          ],
        }),
      ],
    });
    expect(await taskB).toBe(true);
    // A 仍为当前弹窗，B 排队等待，两张卡片均保持在 activeOperationIds 中。
    expect(store.getState().installReview?.reviewed[0]?.pluginId).toBe("plugin-a@official");
    expect(store.getState().installReviewQueue).toHaveLength(1);
    expect(store.getState().activeOperationIds).toEqual([
      "plugin:install:plugin-a@official",
      "plugin:install:plugin-b@official",
    ]);

    // 取消 A：仅释放 A 的忙碌态，自动弹出 B 的确认框。
    store.getState().cancelPluginInstallReview();
    expect(store.getState().activeOperationIds).toEqual(["plugin:install:plugin-b@official"]);
    expect(store.getState().installReview?.reviewed[0]?.pluginId).toBe("plugin-b@official");
    expect(store.getState().installReviewQueue).toHaveLength(0);

    // 确认安装 B：提交完毕后全部清空。
    expect(await store.getState().commitPluginInstallReview("install-and-grant", api)).toBe(true);
    expect(store.getState().activeOperationIds).toEqual([]);
    expect(store.getState().operationId).toBeNull();
    expect(store.getState().installReview).toBeNull();
  });

  it("keeps the second card installing when the first permissionless plugin finishes first", async () => {
    const { api, installPlugin } = marketplaceService();
    const previewA = deferred<Record<string, unknown>>();
    const previewB = deferred<Record<string, unknown>>();

    installPlugin.mockImplementation((params: Record<string, unknown>) => {
      if (params.review === "preview" && params.pluginName === "plain-a") return previewA.promise;
      if (params.review === "preview" && params.pluginName === "plain-b") return previewB.promise;
      return Promise.resolve({
        dependencyClosure: [`${String(params.pluginName)}@official`],
        diagnostics: [],
        installedPlugins: [
          {
            enabled: true,
            id: `${String(params.pluginName)}@official`,
            marketplace: "official",
            name: String(params.pluginName),
            scope: "user" as const,
            version: "1.0.0",
          },
        ],
      });
    });

    await store.getState().initialize({
      ...workspace,
      localDesktopHost: true,
      pluginService: api,
      configScope: "user",
    });

    const taskA = store.getState().previewPluginInstall("plain-a", "official", api, "user");
    const taskB = store.getState().previewPluginInstall("plain-b", "official", api, "user");
    expect(store.getState().activeOperationIds).toEqual([
      "plugin:install:plain-a@official",
      "plugin:install:plain-b@official",
    ]);

    previewA.resolve({
      dependencyClosure: ["plain-a@official"],
      diagnostics: [],
      installedPlugins: [],
      reviewedPlugins: [review({ pluginId: "plain-a@official" })],
    });
    expect(await taskA).toBe(true);
    // A 已经完成，但 B 的安装状态仍必须保留。
    expect(store.getState().activeOperationIds).toEqual(["plugin:install:plain-b@official"]);
    expect(store.getState().operationId).toBe("plugin:install:plain-b@official");

    previewB.resolve({
      dependencyClosure: ["plain-b@official"],
      diagnostics: [],
      installedPlugins: [],
      reviewedPlugins: [review({ pluginId: "plain-b@official" })],
    });
    expect(await taskB).toBe(true);
    expect(store.getState().activeOperationIds).toEqual([]);
    expect(store.getState().operationId).toBeNull();
  });

  it("clears concurrent operations and review queue on workspace switch and ignores late previews", async () => {
    const { api, installPlugin } = marketplaceService();
    const previewA = deferred<Record<string, unknown>>();
    installPlugin.mockReturnValueOnce(previewA.promise);

    await store.getState().initialize({
      ...workspace,
      localDesktopHost: true,
      pluginService: api,
      configScope: "user",
    });

    const taskA = store.getState().previewPluginInstall("plugin-a", "official", api, "user");
    expect(store.getState().activeOperationIds).toEqual(["plugin:install:plugin-a@official"]);

    await store.getState().initialize({
      workspacePath: "/workspace-other",
      workspaceIdentity: "other-workspace",
      localDesktopHost: true,
      pluginService: api,
      configScope: "user",
    });
    expect(store.getState().activeOperationIds).toEqual([]);
    expect(store.getState().installReview).toBeNull();
    expect(store.getState().installReviewQueue).toEqual([]);

    previewA.resolve({
      dependencyClosure: ["plugin-a@official"],
      diagnostics: [],
      installedPlugins: [],
      reviewedPlugins: [review({ pluginId: "plugin-a@official", capabilities: ["ask"] })],
    });
    expect(await taskA).toBe(false);
    expect(store.getState().activeOperationIds).toEqual([]);
    expect(store.getState().installReview).toBeNull();
  });

  it("ignores stale preview after A -> B -> A rebind without clearing new A operation", async () => {
    const { api, installPlugin } = marketplaceService();
    const oldPreviewA = deferred<Record<string, unknown>>();
    const newPreviewA = deferred<Record<string, unknown>>();
    installPlugin
      .mockReturnValueOnce(oldPreviewA.promise)
      .mockReturnValueOnce(newPreviewA.promise);

    await store.getState().initialize({
      ...workspace,
      localDesktopHost: true,
      pluginService: api,
      configScope: "user",
    });
    const oldTask = store.getState().previewPluginInstall("plugin-a", "official", api, "user");

    // A -> B -> A 回绑：contextGeneration 递增。
    await store.getState().initialize({
      workspacePath: "/workspace-b",
      workspaceIdentity: "workspace-b",
      localDesktopHost: true,
      pluginService: api,
      configScope: "user",
    });
    await store.getState().initialize({
      ...workspace,
      localDesktopHost: true,
      pluginService: api,
      configScope: "user",
    });

    const newTask = store.getState().previewPluginInstall("plugin-a", "official", api, "user");
    expect(store.getState().activeOperationIds).toEqual(["plugin:install:plugin-a@official"]);

    // 旧 A 的迟到 preview 返回：既不能污染新 A 的确认框，也不能把新 A 的忙碌态清掉。
    oldPreviewA.resolve({
      dependencyClosure: ["plugin-a@official"],
      diagnostics: [],
      installedPlugins: [],
      reviewedPlugins: [review({ pluginId: "plugin-a@official", capabilities: ["ask"] })],
    });
    expect(await oldTask).toBe(false);
    expect(store.getState().activeOperationIds).toEqual(["plugin:install:plugin-a@official"]);
    expect(store.getState().installReview).toBeNull();

    newPreviewA.resolve({
      dependencyClosure: ["plugin-a@official"],
      diagnostics: [],
      installedPlugins: [],
      reviewedPlugins: [review({ pluginId: "plugin-a@official", capabilities: ["ask"] })],
    });
    expect(await newTask).toBe(true);
    expect(store.getState().installReview?.reviewed[0]?.pluginId).toBe("plugin-a@official");
  });

  it("preserves prior failure and merges grant failures across concurrent / queued installs", async () => {
    const { api, grantPluginCapabilities, installPlugin } = marketplaceService();
    const previewA = deferred<Record<string, unknown>>();
    const previewB = deferred<Record<string, unknown>>();
    installPlugin.mockImplementation((params: Record<string, unknown>) => {
      if (params.review === "preview" && params.pluginName === "fail-a") return previewA.promise;
      if (params.review === "preview" && params.pluginName === "plain-b") return previewB.promise;
      return Promise.resolve({
        dependencyClosure: [`${String(params.pluginName)}@official`],
        diagnostics: [],
        installedPlugins: [
          {
            enabled: true,
            id: `${String(params.pluginName)}@official`,
            installIdentity: "c".repeat(64),
            marketplace: "official",
            name: String(params.pluginName),
            scope: "user" as const,
            version: "1.0.0",
          },
        ],
      });
    });

    await store.getState().initialize({
      ...workspace,
      localDesktopHost: true,
      pluginService: api,
      configScope: "user",
    });

    // A 预览失败写入 error，并发中的无权限 B 紧接着进入 commitInstall 不得抹除 A 的 error。
    const taskA = store.getState().previewPluginInstall("fail-a", "official", api, "user");
    const taskB = store.getState().previewPluginInstall("plain-b", "official", api, "user");
    previewA.reject(new Error("download failed for fail-a"));
    expect(await taskA).toBe(false);
    expect(store.getState().error).toBe("download failed for fail-a");

    previewB.resolve({
      dependencyClosure: ["plain-b@official"],
      diagnostics: [],
      installedPlugins: [],
      reviewedPlugins: [review({ pluginId: "plain-b@official" })],
    });
    expect(await taskB).toBe(true);
    expect(store.getState().error).toBe("download failed for fail-a");

    // 队列连续审阅：A 授权失败后紧接着提交 B 也授权失败，两者部分授权提示均保留。
    grantPluginCapabilities
      .mockRejectedValueOnce(new Error("grant denied A"))
      .mockRejectedValueOnce(new Error("grant denied B"));
    const revA = {
      reviewed: [review({ pluginId: "qa@official", capabilities: ["ask"] })],
      source: { kind: "marketplace" as const, marketplace: "official", pluginName: "qa", scope: "user" as const },
    };
    const revB = {
      reviewed: [review({ pluginId: "qb@official", capabilities: ["ask"] })],
      source: { kind: "marketplace" as const, marketplace: "official", pluginName: "qb", scope: "user" as const },
    };
    store.setState({
      installReview: revA,
      installReviewQueue: [{ review: revB, token: 99 }],
      activeOperations: [{ id: "plugin:install:qb@official", token: 99 }],
      activeOperationIds: ["plugin:install:qb@official"],
      operationId: "plugin:install:qb@official",
    });
    expect(await store.getState().commitPluginInstallReview("install-and-grant", api)).toBe(true);
    expect(store.getState().installReviewGrantFailure).toContain("grant denied A");
    expect(store.getState().installReview).toBe(revB);

    expect(await store.getState().commitPluginInstallReview("install-and-grant", api)).toBe(true);
    expect(store.getState().installReviewGrantFailure).toContain("grant denied A");
    expect(store.getState().installReviewGrantFailure).toContain("grant denied B");
  });

  it("guards double cancel, stale service commit, and cancel during commit", async () => {
    const { api, installPlugin } = marketplaceService();
    const staleApi = marketplaceService().api;
    const commitGate = deferred<Record<string, unknown>>();
    installPlugin.mockReturnValueOnce(commitGate.promise);

    await store.getState().initialize({
      ...workspace,
      localDesktopHost: true,
      pluginService: api,
      configScope: "user",
    });

    const revA = {
      reviewed: [review({ pluginId: "qa@official", capabilities: ["ask"] })],
      source: { kind: "marketplace" as const, marketplace: "official", pluginName: "qa", scope: "user" as const },
    };
    const revB = {
      reviewed: [review({ pluginId: "qb@official", capabilities: ["ask"] })],
      source: { kind: "marketplace" as const, marketplace: "official", pluginName: "qb", scope: "user" as const },
    };
    store.setState({
      installReview: revA,
      installReviewToken: 10,
      installReviewQueue: [{ review: revB, token: 11 }],
      activeOperations: [
        { id: "plugin:install:qa@official", token: 10 },
        { id: "plugin:install:qb@official", token: 11 },
      ],
      activeOperationIds: ["plugin:install:qa@official", "plugin:install:qb@official"],
      operationId: "plugin:install:qb@official",
    });

    // 过期 service 调用 commitInstallReview 必须直接拒绝且不能误毁当前审阅框。
    expect(await store.getState().commitPluginInstallReview("install", staleApi)).toBe(false);
    expect(store.getState().installReview).toBe(revA);
    expect(store.getState().activeOperationIds).toEqual([
      "plugin:install:qa@official",
      "plugin:install:qb@official",
    ]);

    // 双击取消 revA：第一次释放 A 并切到 B，第二次带 revA 引用不会误杀刚弹出的 B。
    store.getState().cancelPluginInstallReview(revA);
    store.getState().cancelPluginInstallReview(revA);
    expect(store.getState().installReview).toBe(revB);
    expect(store.getState().activeOperationIds).toEqual(["plugin:install:qb@official"]);

    // 提交 B 期间不允许取消也不允许重复提交。
    const committingB = store.getState().commitPluginInstallReview("install", api);
    expect(store.getState().installReviewCommitting).toBe(true);
    store.getState().cancelPluginInstallReview(revB);
    expect(store.getState().installReview).toBe(revB);
    expect(await store.getState().commitPluginInstallReview("install", api)).toBe(false);

    commitGate.resolve({
      dependencyClosure: ["qb@official"],
      diagnostics: [],
      installedPlugins: [
        {
          enabled: true,
          id: "qb@official",
          marketplace: "official",
          name: "qb",
          scope: "user" as const,
          version: "1.0.0",
        },
      ],
    });
    expect(await committingB).toBe(true);
    expect(store.getState().installReview).toBeNull();
    expect(store.getState().activeOperationIds).toEqual([]);
  });
});
