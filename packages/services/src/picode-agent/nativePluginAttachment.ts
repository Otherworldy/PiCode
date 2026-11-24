import {
  isRemoteWorkspaceIdentity,
  ZCODE_NATIVE_PLUGIN_PAGE_CONTROL_STATUS,
  zcodeNativePluginAttachmentParamsSchema,
  zcodeNativePluginAttachmentResultSchema,
  zcodeNativePluginPageParamsSchema,
  zcodeNativePluginPageReadSchema,
  zcodeNativePluginPageResultSchema,
  zcodeNativePluginPageSettingsParamsSchema,
  zcodeNativePluginPageSettingsResultSchema,
  zcodeNativePluginPageTargetSchema,
  zcodeNativePluginPanelParamsSchema,
  zcodeNativePluginPanelResultSchema,
  zcodeProtocolMethods,
  type ZCodeNativePluginAttachmentResult,
  type ZCodeNativePluginPageRead,
  type ZCodeNativePluginPageResult,
  type ZCodeNativePluginPageSettingsParams,
  type ZCodeNativePluginPageSettingsResult,
  type ZCodeNativePluginPageSettingsTarget,
  type ZCodeNativePluginPageTarget,
  type ZCodeNativePluginPanelResult,
  type ZCodeNativePluginPanelTarget,
  type ZCodeWorkspaceRef,
} from "@picode/shared";
import { createNativePluginSessionMenuReader, type NativePluginSessionMenuReader } from "./nativePluginSessionMenuReader.js";
import type { IZCodeAgentService } from "./picodeAgent.js";
import {
  NATIVE_PLUGIN_PANEL_INVALID_TARGET_MESSAGE,
  NATIVE_PLUGIN_PANEL_LOCAL_ONLY_MESSAGE,
  NATIVE_PLUGIN_PANEL_REQUEST_TIMEOUT_MS,
  NATIVE_PLUGIN_PANEL_UNAVAILABLE_MESSAGE,
  resolveNativePluginPanelTarget,
} from "./nativePluginPanel.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";
import {
  createNativePluginSelectionAttestation,
  type NativePluginSelectionAttestationMethods,
} from "./nativePluginSelectionAttestation.js";

/**
 * 原生插件客户端附件（OpenSpec task 1.3）的 Host 侧转发。
 *
 * 与 `piProviderAuthAttachment` 同构：Host 只经已注册的受信 stdio client 说话，帧只走
 * Host→CLI 的私有方法 `nativePlugin/attachment`，不注册成 MessagePort channel，因此
 * Renderer 和插件页面都调不到它，也无法自报 attachmentId、clientKind、代次或工作区。
 */

/** 由 `createZCodeAgentService` 注册：按工作区打开实际 owner CLI client。 */
export const nativePluginAttachmentClients = new WeakMap<
  IZCodeAgentService,
  ((workspace: ZCodeWorkspaceRef) => Promise<ZCodeProtocolClient>) & { hostPreferencesWrite?: true }
>();

export type NativePluginAttachmentClientKind = "desktop" | "mobile" | "web";

type NativePluginAttachmentErrorCode = Extract<
  ZCodeNativePluginAttachmentResult,
  { status: "error" }
>["code"];

export type NativePluginAttachmentOutcome =
  /**
   * 已附着。`hostId` 是 CLI 成功 attach 回执交付的本 Host 标识（与 `NativePluginAuthority`
   * 同源）：facade 原样转交，不另存第二份、也不补默认值；旧的 CLI 不交付它就是 undefined，
   * 读方必须按「未知」处理。
   */
  | { status: "attached"; hostId?: string }
  | { status: "error"; code: NativePluginAttachmentErrorCode };

type PageControlResult = Exclude<ZCodeNativePluginPageResult, { status: "resource" }>;
const PAGE_UNAVAILABLE = "Plugin page is not available";

export interface NativePluginAttachmentFacade extends NativePluginSelectionAttestationMethods {
  /** Main 建立的实际连接 id：由 Host 选择，页面拿不到。 */
  readonly attachmentId: string;
  /** 该连接的实际代次：同一 attachmentId 重连必须更大，旧端口的 detach 不能撤销新连接。 */
  readonly connectionGeneration: number;
  readonly clientKind: NativePluginAttachmentClientKind;
  /**
   * 为该工作区登记附件。同一工作区重复调用幂等；帧发到该工作区的实际 owner client。
   * 不抛错：失败以结构化结果返回，调用方不因附件不可用而失败。
   * 成功结果里的 `hostId` 只来自 CLI 的 attach 回执：没有第二个 Host 标识来源。
   */
  attachWorkspace(workspace: ZCodeWorkspaceRef): Promise<NativePluginAttachmentOutcome>;
  /**
   * 静态原生会话面板：先按 target 指向的工作区登记附件，再用本端口身份发一帧
   * `nativePlugin/panel`。target 严格解析失败、远端作用域、附件不可用与迟到结果都 reject，
   * 从不返回未授权快照，也不为面板启动任何进程。
   */
  requestPanel(params: ZCodeNativePluginPanelTarget): Promise<ZCodeNativePluginPanelResult>;
  readSessionMenu: NativePluginSessionMenuReader;
  requestPage(target: ZCodeNativePluginPageTarget): Promise<PageControlResult>;
  requestPageSettings(
    workspace: ZCodeNativePluginPageTarget["workspace"],
    operation:
      | ZCodeNativePluginPageSettingsTarget
      | Pick<
          Extract<ZCodeNativePluginPageSettingsParams, { action: "offer" }>,
          "action" | "instanceId" | "event"
        >,
  ): Promise<ZCodeNativePluginPageSettingsResult | undefined>;
  /** Internal resource entry. Its workspace is supplied by the existing delivery route. */
  readPageResource(
    workspace: ZCodeNativePluginPageTarget["workspace"],
    request: ZCodeNativePluginPageRead,
  ): Promise<Extract<ZCodeNativePluginPageResult, { status: "resource" }> | undefined>;
  /** 端口关闭：按同一代次断开本 facade 登记过的全部附件。 */
  dispose(): void;
}

function workspaceKeyOf(
  workspace: Pick<ZCodeWorkspaceRef, "workspacePath" | "workspaceIdentity">,
): string {
  return workspace.workspaceIdentity?.trim() || workspace.workspacePath;
}

/**
 * 从 Host 侧服务入参里读工作区：只读 `workspacePath` / `workspaceIdentity` / `remoteSessionId`，
 * `workspaceKey` 一律由 Host 自己按 `workspaceIdentity?.trim() || workspacePath` 重算，
 * 不沿用调用方给的值。
 */
function readWorkspaceRef(value: unknown): ZCodeWorkspaceRef | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { workspacePath, workspaceIdentity, remoteSessionId } = value as Record<string, unknown>;
  if (typeof workspacePath !== "string" || workspacePath.length === 0) return undefined;
  const ref: ZCodeWorkspaceRef = {
    workspacePath,
    workspaceKey: workspacePath,
    ...(typeof workspaceIdentity === "string" && workspaceIdentity.trim().length > 0
      ? { workspaceIdentity }
      : {}),
    ...(typeof remoteSessionId === "string" && remoteSessionId.length > 0
      ? { remoteSessionId }
      : {}),
  };
  return { ...ref, workspaceKey: workspaceKeyOf(ref) };
}

/**
 * 把每端口 facade 接到一个既有服务上：每次调用先按该调用真正指向的工作区登记附件，
 * 再原样转发。附件失败不影响调用结果，只交给 `onOutcome` 记诊断。
 */
export function withNativePluginAttachment<T extends object>(
  service: T,
  facade: Pick<NativePluginAttachmentFacade, "attachWorkspace">,
  onOutcome?: (workspace: ZCodeWorkspaceRef, outcome: NativePluginAttachmentOutcome) => void,
): T {
  return new Proxy(service, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver) as unknown;
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        const shouldAttach =
          property === "listPlugins" ||
          property === "getPluginsOverview" ||
          property === "getPluginCapabilities";
        const workspace = shouldAttach ? readWorkspaceRef(args[0]) : undefined;
        if (workspace) {
          void facade
            .attachWorkspace(workspace)
            .then((outcome) => onOutcome?.(workspace, outcome))
            .catch(() => undefined);
        }
        return (value as (...callArgs: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}

export function createNativePluginAttachment(input: {
  base: IZCodeAgentService;
  attachmentId: string;
  clientKind: NativePluginAttachmentClientKind;
  connectionGeneration: number;
}): NativePluginAttachmentFacade {
  const open = nativePluginAttachmentClients.get(input.base);
  const registrations = new Map<
    string,
    { client: ZCodeProtocolClient; workspace: ZCodeWorkspaceRef }
  >();
  /** 每个工作区的在途/已定论结果：重复调用不重复发帧。 */
  const outcomes = new Map<string, Promise<NativePluginAttachmentOutcome>>();
  const closeSubscriptions = new Map<ZCodeProtocolClient, { dispose(): void }>();
  let disposed = false;

  async function send(
    client: ZCodeProtocolClient,
    params: unknown,
  ): Promise<ZCodeNativePluginAttachmentResult> {
    try {
      return await client.request(
        zcodeProtocolMethods.nativePluginAttachment,
        params,
        zcodeNativePluginAttachmentResultSchema,
        { timeoutMs: NATIVE_PLUGIN_PANEL_REQUEST_TIMEOUT_MS },
      );
    } catch {
      return { status: "error", code: "attachment-failed" };
    }
  }

  function detachParams(workspace: ZCodeWorkspaceRef) {
    const parsed = zcodeNativePluginAttachmentParamsSchema.safeParse({
      action: "detach",
      attachmentId: input.attachmentId,
      connectionGeneration: input.connectionGeneration,
      workspace,
    });
    return parsed.success ? parsed.data : undefined;
  }

  async function attach(workspace: ZCodeWorkspaceRef): Promise<NativePluginAttachmentOutcome> {
    const key = workspaceKeyOf(workspace);
    if (disposed) return { status: "error", code: "invalid-operation" };
    if (
      !open ||
      workspace.remoteSessionId ||
      isRemoteWorkspaceIdentity(workspace.workspaceIdentity ?? "")
    ) {
      return { status: "error", code: "unsupported-scope" };
    }
    const previous = registrations.get(key);
    let client: ZCodeProtocolClient;
    try {
      client = previous?.client ?? (await open(workspace));
    } catch {
      return { status: "error", code: "attachment-failed" };
    }
    // await 期间端口可能已经关闭：迟到结果不再登记，避免留下无人回收的附件。
    if (disposed || client.isDisposed) return { status: "error", code: "invalid-operation" };
    const parsed = zcodeNativePluginAttachmentParamsSchema.safeParse({
      action: "attach",
      attachmentId: input.attachmentId,
      clientKind: input.clientKind,
      connectionGeneration: input.connectionGeneration,
      workspace,
    });
    if (!parsed.success) return { status: "error", code: "invalid-operation" };
    // 在发帧前追踪连接，避免关闭发生在 attach 回执之前而被漏掉。
    if (!closeSubscriptions.has(client)) {
      closeSubscriptions.set(
        client,
        client.onClose(() => {
          closeSubscriptions.get(client)?.dispose();
          closeSubscriptions.delete(client);
          for (const [trackedKey, entry] of registrations) {
            if (entry.client === client) {
              registrations.delete(trackedKey);
              outcomes.delete(trackedKey);
            }
          }
        }),
      );
    }
    // 发帧后即可能登记成功。关闭时沿同一 FIFO 回收，即使回执仍在途或已丢失。
    registrations.set(key, { client, workspace });
    const result = await send(client, parsed.data);
    if (disposed || client.isDisposed) return { status: "error", code: "invalid-operation" };
    if (result.status !== "ok") {
      if (!previous && result.code !== "attachment-failed") registrations.delete(key);
      return result;
    }
    // 回执里的 hostId 就是本 Host 标识：只从这一次 attach 结论转交，不缓存第二份。
    return result.hostId === undefined
      ? { status: "attached" }
      : { status: "attached", hostId: result.hostId };
  }

  async function withPageOwner<T>(
    workspace: ZCodeNativePluginPageTarget["workspace"],
    request: (client: ZCodeProtocolClient) => Promise<T>,
  ): Promise<T | undefined> {
    if (
      disposed ||
      workspace.remoteSessionId ||
      isRemoteWorkspaceIdentity(workspace.workspaceIdentity ?? "")
    ) {
      return undefined;
    }
    const key = workspaceKeyOf(workspace);
    const owner = registrations.get(key);
    if (!owner || owner.client.isDisposed) return undefined;
    const { client } = owner;
    const result = await request(client).catch(() => undefined);
    // 附件关闭或 CLI 退出后，丢弃该代次已在途的页面响应。
    if (disposed || client.isDisposed || registrations.get(key) !== owner) return undefined;
    return result;
  }

  const pageTimeout = { timeoutMs: NATIVE_PLUGIN_PANEL_REQUEST_TIMEOUT_MS };

  // 两条私有复核帧（票据签发 / 交接消费）：连接身份与工作区由本端口注入，帧本身没有状态。
  const selectionAttestation = createNativePluginSelectionAttestation({
    connection: {
      connectionAttachmentId: input.attachmentId,
      connectionGeneration: input.connectionGeneration,
      clientKind: input.clientKind,
    },
    isDisposed: () => disposed,
    readOwner: (key) => registrations.get(key),
    timeout: pageTimeout,
  });

  const facade: NativePluginAttachmentFacade = {
    attachmentId: input.attachmentId,
    clientKind: input.clientKind,
    connectionGeneration: input.connectionGeneration,
    attachWorkspace(workspace) {
      if (disposed) return Promise.resolve({ status: "error", code: "invalid-operation" });
      const key = workspaceKeyOf(workspace);
      const existing = outcomes.get(key);
      if (existing) return existing;
      const outcome = attach(workspace).then((result) => {
        // 只有确定性结论才缓存：暂时性失败留给下一次调用重试。
        if (result.status === "error" && result.code !== "unsupported-scope") {
          if (outcomes.get(key) === outcome) outcomes.delete(key);
        }
        return result;
      });
      outcomes.set(key, outcome);
      return outcome;
    },
    async requestPanel(rawTarget) {
      // 1. 先严格解析 target：伪造的附件身份/作用域字段在解析处就被拒，远端作用域不登记附件。
      const target = resolveNativePluginPanelTarget(rawTarget);
      if (target.status === "invalid-target") {
        throw new Error(NATIVE_PLUGIN_PANEL_INVALID_TARGET_MESSAGE);
      }
      if (target.status === "unsupported-scope") {
        throw new Error(NATIVE_PLUGIN_PANEL_LOCAL_ONLY_MESSAGE);
      }
      if (disposed) throw new Error(NATIVE_PLUGIN_PANEL_UNAVAILABLE_MESSAGE);
      const workspace: ZCodeWorkspaceRef = {
        ...target.workspace,
        workspaceKey: workspaceKeyOf(target.workspace),
      };
      // 2. 私有帧之前必须已完成该工作区的附件登记：CLI 按真实附件、活动会话租约与
      //    安装代次核验 `session.panel.view`，未登记就是不可打开。
      const outcome = await facade.attachWorkspace(workspace);
      if (outcome.status !== "attached") {
        throw new Error(NATIVE_PLUGIN_PANEL_UNAVAILABLE_MESSAGE);
      }
      if (disposed) throw new Error(NATIVE_PLUGIN_PANEL_UNAVAILABLE_MESSAGE);
      const key = workspaceKeyOf(workspace);
      const owner = registrations.get(key);
      if (!owner || owner.client.isDisposed) {
        throw new Error(NATIVE_PLUGIN_PANEL_UNAVAILABLE_MESSAGE);
      }
      const frame = zcodeNativePluginPanelParamsSchema.safeParse({
        attachmentId: input.attachmentId,
        connectionGeneration: input.connectionGeneration,
        workspace,
        sessionId: target.sessionId,
        operation: target.operation,
      });
      if (!frame.success) throw new Error(NATIVE_PLUGIN_PANEL_INVALID_TARGET_MESSAGE);
      const { client } = owner;
      // CLI 的结构化错误留在私有协议边界，不能把协议细节或校验载荷透给渲染器。
      const result = await client
        .request(
          zcodeProtocolMethods.nativePluginPanel,
          frame.data,
          zcodeNativePluginPanelResultSchema,
          { timeoutMs: NATIVE_PLUGIN_PANEL_REQUEST_TIMEOUT_MS },
        )
        .catch(() => {
          throw new Error(NATIVE_PLUGIN_PANEL_UNAVAILABLE_MESSAGE);
        });
      // 3. 迟到结果不交付：端口已关闭，或期间该工作区的实际 owner 已换代/关闭时，
      //    旧快照不再代表当前事实，按不可用拒绝而不是把它当成合法面板下发。
      if (disposed || client.isDisposed || registrations.get(key)?.client !== client) {
        throw new Error(NATIVE_PLUGIN_PANEL_UNAVAILABLE_MESSAGE);
      }
      return result;
    },
    readSessionMenu: createNativePluginSessionMenuReader(input, withPageOwner, () => facade),
    async requestPage(rawTarget) {
      const target = zcodeNativePluginPageTargetSchema.safeParse(rawTarget);
      if (!target.success || disposed) throw new Error(PAGE_UNAVAILABLE);
      const { workspace, kind } = target.data;
      const frame = zcodeNativePluginPageParamsSchema.safeParse({
        ...target.data,
        connectionAttachmentId: input.attachmentId,
        connectionGeneration: input.connectionGeneration,
        ...(kind === "openSection" && !target.data.slot && open?.hostPreferencesWrite
          ? { hostPreferencesWrite: true }
          : {}),
      });
      if (!frame.success) throw new Error(PAGE_UNAVAILABLE);
      // 实例操作不登记附件，避免关闭、撤权复核或保存请求重新激活旧连接。
      if (kind !== "close" && kind !== "invokeSection" && kind !== "recheckCopyText" && kind !== "configureSettingsPage") {
        const outcome = await facade.attachWorkspace({
          ...workspace,
          workspaceKey: workspaceKeyOf(workspace),
        });
        if (outcome.status !== "attached") throw new Error(PAGE_UNAVAILABLE);
      }
      const result = await withPageOwner(workspace, (client) =>
        client.request(
          zcodeProtocolMethods.nativePluginPage,
          frame.data,
          zcodeNativePluginPageResultSchema,
          pageTimeout,
        ),
      );
      if (
        result &&
        result.status !== "resource" &&
        result.status === ZCODE_NATIVE_PLUGIN_PAGE_CONTROL_STATUS[kind]
      )
        return result;
      throw new Error(PAGE_UNAVAILABLE);
    },
    async requestPageSettings(workspace, operation) {
      const frame = zcodeNativePluginPageSettingsParamsSchema.safeParse({
        ...operation,
        workspace,
        connectionAttachmentId: input.attachmentId,
        connectionGeneration: input.connectionGeneration,
      });
      if (!frame.success) return undefined;
      return withPageOwner(workspace, (client) =>
        client.request(
          zcodeProtocolMethods.nativePluginPageSettings,
          frame.data,
          zcodeNativePluginPageSettingsResultSchema,
          pageTimeout,
        ),
      );
    },
    async readPageResource(workspace, rawRequest) {
      const request = zcodeNativePluginPageReadSchema.safeParse(rawRequest);
      if (!request.success) return undefined;
      const result = await withPageOwner(workspace, (client) =>
        client.request(
          zcodeProtocolMethods.nativePluginPage,
          request.data,
          zcodeNativePluginPageResultSchema,
          pageTimeout,
        ),
      );
      return result?.status === "resource" ? result : undefined;
    },
    async attestSelectionTicket(workspace, attestInput) {
      return selectionAttestation.attestSelectionTicket(workspace, attestInput);
    },
    async attestSelectionHandover(workspace, attestInput) {
      return selectionAttestation.attestSelectionHandover(workspace, attestInput);
    },
    async attestOpenWorkspaceFile(workspace, attestInput) {
      return selectionAttestation.attestOpenWorkspaceFile(workspace, attestInput);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      outcomes.clear();
      for (const { client, workspace } of registrations.values()) {
        const params = detachParams(workspace);
        if (!params) continue;
        void send(client, params);
      }
      registrations.clear();
      for (const subscription of closeSubscriptions.values()) subscription.dispose();
      closeSubscriptions.clear();
    },
  };
  return facade;
}
