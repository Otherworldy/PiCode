/**
 * 原生插件 `select-file` 的桌面 Host 合成器（OpenSpec task 4.6）。
 *
 * 一条链路只有一个实例权威，就是 CLI；窗口 Host 不缓存实例、也不另存授权：
 *
 * ```text
 * issue({instance句柄, source})
 *   → CLI nativePlugin/selectionTicket     把句柄换成当前绑定身份（唯一解析点）
 *   → 票据所有者复核 → CLI nativePlugin/handoverSelectedFile
 *   → 票据只绑定 CLI 回执里的 {bindingId, bindingGeneration}
 *
 * openWorkspaceFile({instance句柄, referenceId})
 *   → 引用记录逐项复核（作用域/代次/过期/来源/实例）
 *   → authorizeOpen = CLI nativePlugin/openWorkspaceFileAuthorization（独立能力，无引用与路径）
 *   → 只有授权通过才重新锚定并比对文件身份
 * ```
 *
 * - 作用域来源：端口 facade 的 `attachmentId` / `connectionGeneration` / `clientKind` +
 *   附件工作区的 `workspaceIdentity?.trim() || workspacePath`。工作区根取 `workspacePath`，
 *   远端 workspace（`remoteSessionId` 存在）不给根：不拿远端路径当本地路径。
 * - `hostId` 只有一份：由 `createNativePluginPlatformSelectionForAttachment()` 从同一次
 *   attach 回执填进来；本模块不另存、不回填默认值。
 * - `retire()` 同时回收票据与引用（端口关闭/配对轮换），`dispose()` 幂等。
 */

import type {
  PluginScopedPlatformClientKind,
  PluginScopedPlatformFileReferenceSource,
  ZCodeNativePluginOpenWorkspaceFileResult,
  ZCodeNativePluginSelectionHandoverResult,
  ZCodeNativePluginSelectionInstance,
  ZCodeNativePluginSelectionInstanceHandle,
  ZCodeNativePluginSelectionTicketResult,
  ZCodeWorkspaceRef,
} from "@picode/shared";
import {
  createPluginPlatformHandover,
  createPluginPlatformSelectionOwner,
  createPluginFileReferenceOwner,
  type CreatePluginFileReferenceOwnerOptions,
  type NativePluginAttachmentFacade,
  type PluginFileReferenceInstanceHandle,
  type PluginFileReferenceLimits,
  type PluginFileReferenceOpenOutcome,
  type PluginFileReferenceInstance,
  type PluginFileReferenceScope,
  type PluginFileReferenceStoragePort,
  type PluginFileReferenceWorkspaceFilePort,
  type PluginPlatformHandoverOutcome,
  type PluginPlatformSelectionAttachmentBinding,
  type PluginPlatformSelectionConnection,
  type PluginPlatformSelectionInstance,
  type PluginPlatformSelectionIssueOutcome,
  type PluginPlatformSelectionIssueRejectionReason,
  type PluginPlatformSelectionLimits,
} from "@picode/services";
import {
  createNodePluginFileReferenceStorage,
  createNodePluginFileReferenceWorkspacePort,
} from "@picode/services/node";

/** 附件绑定的工作区：身份用于 key，路径只用于本地根，远端 workspace 没有本地根。 */
export interface NativePluginPlatformSelectionWorkspace {
  workspacePath: string;
  workspaceIdentity?: string | undefined;
  remoteSessionId?: string | undefined;
}

/**
 * 已认证附件的端口 facade。字段全部由 Host 给出：
 * `hostId` 与 `NativePluginAuthority` 同源，交接帧里没有可以覆盖它们的字段。
 */
export interface NativePluginPlatformSelectionFacade {
  hostId: string;
  attachmentId: string;
  connectionGeneration: number;
  clientKind: PluginScopedPlatformClientKind;
  workspace?: NativePluginPlatformSelectionWorkspace | undefined;
}

/**
 * CLI 复核端口：两条私有帧是本合成器唯一的实例与授权来源。
 *
 * - `ticket`：签发前把实例句柄换成当前绑定身份。Host 不接受调用方自报的
 *   `bindingId` / `bindingGeneration`，票据绑定的就是这条回执。
 * - `handover`：消费与读选中项之前复核同一份身份仍未换代（撤权、重装、租约轮换、
 *   连接或附件换代都会失败）。
 * - `open`：受控打开的独立授权。它回答的是另一个能力（`platform.open-workspace-file`），
 *   帧里没有 `referenceId` 与路径：引用记录留在本进程，CLI 不解释它。
 *
 * 三个端口都无状态：返回什么就是这一次的答案，这里不留第二份缓存。
 */
export interface NativePluginPlatformSelectionAttestation {
  ticket(input: {
    hostId: string;
    instance: ZCodeNativePluginSelectionInstanceHandle;
    source: PluginScopedPlatformFileReferenceSource;
  }): Promise<ZCodeNativePluginSelectionTicketResult>;
  handover(input: {
    hostId: string;
    instance: ZCodeNativePluginSelectionInstance;
    source: PluginScopedPlatformFileReferenceSource;
  }): Promise<ZCodeNativePluginSelectionHandoverResult>;
  open(input: {
    hostId: string;
    instance: ZCodeNativePluginSelectionInstance;
  }): Promise<ZCodeNativePluginOpenWorkspaceFileResult>;
}

export interface CreateNativePluginPlatformSelectionOptions {
  facade: NativePluginPlatformSelectionFacade;
  attest: NativePluginPlatformSelectionAttestation;
  storage?: PluginFileReferenceStoragePort | undefined;
  workspaceFiles?: PluginFileReferenceWorkspaceFilePort | undefined;
  /**
   * 受控打开的独立授权只有一个来源：本端口 facade 的 CLI 打开授权复核帧（`attest.open`）。
   * 这里不提供第二个注入点，也不缓存结论；帧拒绝时引用所有者按 `open-not-authorized` 拒绝。
   */
  ticketLimits?: Partial<PluginPlatformSelectionLimits> | undefined;
  referenceLimits?: Partial<PluginFileReferenceLimits> | undefined;
  now?: (() => number) | undefined;
  createTicketId?: (() => string) | undefined;
}

export interface NativePluginPlatformSelection {
  /** 插件意图：签发一次性选择票据，来源由设备表决定，不由插件上报。 */
  issue(input: {
    instance: ZCodeNativePluginSelectionInstanceHandle;
    source: PluginScopedPlatformFileReferenceSource;
  }): Promise<PluginPlatformSelectionIssueOutcome>;
  /** 已认证客户端的交接帧 → 受管引用；身份只来自 facade。 */
  handover(input: {
    connection: PluginPlatformSelectionConnection;
    request: unknown;
  }): Promise<PluginPlatformHandoverOutcome>;
  /**
   * 已认证客户端 → 打开此前签发的 `workspace` 引用：作用域来自 facade，实例只给句柄，
   * 执行期复核与私有元数据都在引用所有者里。
   */
  openWorkspaceFile(input: {
    instance: PluginFileReferenceInstanceHandle;
    referenceId: string;
  }): Promise<PluginFileReferenceOpenOutcome>;
  /** 端口关闭/配对轮换：票据与引用一起回收。 */
  retire(): Promise<void>;
  dispose(): Promise<void>;
}

const workspaceKeyOf = (workspace: NativePluginPlatformSelectionWorkspace) =>
  workspace.workspaceIdentity?.trim() || workspace.workspacePath;

/** CLI 拒绝码 → 票据所有者的签发拒绝码：其余不通过统一按未授权，不泄露内部状态。 */
function issueRejection(
  reason: Extract<ZCodeNativePluginSelectionTicketResult, { status: "rejected" }>["reason"],
): PluginPlatformSelectionIssueRejectionReason {
  if (reason === "invalid-request" || reason === "source-mismatch") return reason;
  return "not-authorized";
}

export function createNativePluginPlatformSelection(
  options: CreateNativePluginPlatformSelectionOptions,
): NativePluginPlatformSelection {
  const { facade } = options;

  /** 附件绑定：没有工作区、工作区 key 或 Host 标识时不产生作用域，票据与引用都不可签发。 */
  function attachmentBinding(): PluginPlatformSelectionAttachmentBinding | null {
    const workspace = facade.workspace;
    if (!workspace) return null;
    if (facade.hostId.trim().length === 0) return null;
    const workspaceKey = workspaceKeyOf(workspace);
    if (workspaceKey.length === 0) return null;
    const scope: PluginFileReferenceScope = {
      hostId: facade.hostId,
      attachmentId: facade.attachmentId,
      connectionGeneration: facade.connectionGeneration,
      clientKind: facade.clientKind,
      workspaceKey,
    };
    // 远端工作区没有本地根：工作区来源必须在打开文件之前拒绝，而不是拿远端路径当本地路径。
    if (workspace.remoteSessionId !== undefined) return { scope };
    return { scope, workspaceRoot: workspace.workspacePath };
  }

  /**
   * 票据所有者的复核端口就是 CLI 交接帧：签发与消费回答的是同一件事——这份身份是否仍然
   * 成立。它没有状态，所以两条路径都不需要「刚刚已授权」的记录。
   */
  async function stillAttested(input: {
    instance: PluginPlatformSelectionInstance;
    source: PluginScopedPlatformFileReferenceSource;
  }): Promise<boolean> {
    const result = await options.attest.handover({
      hostId: facade.hostId,
      instance: input.instance,
      source: input.source,
    });
    return result.status === "attested";
  }

  async function attestTicket(input: {
    instance: ZCodeNativePluginSelectionInstanceHandle;
    source: PluginScopedPlatformFileReferenceSource;
  }): Promise<ZCodeNativePluginSelectionTicketResult> {
    try {
      return await options.attest.ticket({
        hostId: facade.hostId,
        instance: input.instance,
        source: input.source,
      });
    } catch {
      return { status: "rejected", reason: "instance-not-attested" };
    }
  }

  /**
   * 受控打开的独立授权：交给本端口的 CLI 打开授权复核帧（`attest.open`）。
   * 只在打开时调用一次，且在引用所有者解析文件系统之前；失败、抛错与非 `authorized` 都不打开。
   * 它不复用 `stillAttested`：持有 `platform.select-file` 不等于允许驱动系统默认应用。
   */
  async function openAuthorized(input: {
    scope: PluginFileReferenceScope;
    instance: PluginFileReferenceInstance;
  }): Promise<boolean> {
    // 作用域与实例必须仍是本 facade 那条连接上的：引用记录本身已经比对过，这里再挡一次
    // 端口换代后的迟到打开（否则会拿旧端口的结论去开新连接的文件）。
    const binding = attachmentBinding();
    if (!binding) return false;
    if (binding.scope.attachmentId !== input.scope.attachmentId) return false;
    if (binding.scope.connectionGeneration !== input.scope.connectionGeneration) return false;
    if (binding.scope.hostId !== input.scope.hostId) return false;
    if (binding.scope.workspaceKey !== input.scope.workspaceKey) return false;
    if (binding.scope.clientKind !== input.scope.clientKind) return false;
    try {
      const result = await options.attest.open({
        hostId: facade.hostId,
        instance: {
          bindingGeneration: input.instance.bindingGeneration,
          bindingId: input.instance.bindingId,
          instanceId: input.instance.instanceId,
          pluginId: input.instance.pluginId,
          surface: input.instance.surface,
        },
      });
      return result.status === "authorized";
    } catch {
      return false;
    }
  }

  const references = createPluginFileReferenceOwner({
    storage: options.storage ?? createNodePluginFileReferenceStorage(),
    workspaceFiles: options.workspaceFiles ?? createNodePluginFileReferenceWorkspacePort(),
    // 引用只有 handover 一条签发路径，而 handover 的消费阶段刚由 CLI 交接帧复核过同一份
    // 作用域；这里不再接第二个授权端口，也不复制同一份判断。
    authorize: async () => true,
    // 打开是另一份授权，也是另一条私有 CLI 帧：不复用选择授权，也不在 Host 侧缓存结论。
    // 帧拒绝、抛错或没有可用 owner 时引用所有者按 `open-not-authorized` 拒绝。
    authorizeOpen: openAuthorized,
    ...(options.referenceLimits === undefined ? {} : { limits: options.referenceLimits }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });

  const selections = createPluginPlatformSelectionOwner({
    verify: stillAttested,
    ...(options.ticketLimits === undefined ? {} : { limits: options.ticketLimits }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.createTicketId === undefined ? {} : { createTicketId: options.createTicketId }),
  });

  const handover = createPluginPlatformHandover({
    selections,
    references,
    resolveAttachment: (connection) => {
      // 交接帧只能描述「哪张票据、哪份选中项」；身份由 facade 决定，连接必须与它逐项一致。
      if (connection.attachmentId !== facade.attachmentId) return null;
      if (connection.connectionGeneration !== facade.connectionGeneration) return null;
      if (connection.clientKind !== facade.clientKind) return null;
      return attachmentBinding();
    },
  });

  let disposal: Promise<void> | undefined;

  return {
    async issue(input) {
      const binding = attachmentBinding();
      if (!binding) return { status: "rejected", reason: "invalid-request" };
      // 实例身份只由 CLI 票据帧解析：调用方给的句柄不是身份凭据。
      const attested = await attestTicket(input);
      if (attested.status !== "attested") {
        return { status: "rejected", reason: issueRejection(attested.reason) };
      }
      return selections.issue({
        scope: binding.scope,
        instance: attested.instance,
        source: input.source,
      });
    },
    handover: (input) => handover.handover(input),
    async openWorkspaceFile(input) {
      const binding = attachmentBinding();
      // 没有已认证附件绑定就没有作用域：不打开任何文件。
      if (!binding) return { status: "rejected", reason: "attachment-not-attested" };
      // 远端工作区没有本地根：不拿工作区 key 当路径。
      if (!binding.workspaceRoot) {
        return { status: "rejected", reason: "target-outside-workspace" };
      }
      return references.openWorkspaceFile({
        scope: binding.scope,
        referenceId: input.referenceId,
        instance: input.instance,
      });
    },
    async retire() {
      selections.retireAttachment({
        attachmentId: facade.attachmentId,
        connectionGeneration: facade.connectionGeneration,
      });
      await references.retireAttachment({
        attachmentId: facade.attachmentId,
        connectionGeneration: facade.connectionGeneration,
      });
    },
    dispose() {
      disposal ??= (async () => {
        selections.dispose();
        await references.dispose();
      })();
      return disposal;
    },
  };
}

/** 端口 facade 上本模块用到的那部分：复核帧方法只对本进程可见，不是 Renderer 入口。 */
export type NativePluginPlatformSelectionAttachmentPort = Pick<
  NativePluginAttachmentFacade,
  | "attachmentId"
  | "clientKind"
  | "connectionGeneration"
  | "attachWorkspace"
  | "attestSelectionTicket"
  | "attestSelectionHandover"
  | "attestOpenWorkspaceFile"
>;

export interface CreateNativePluginPlatformSelectionForAttachmentOptions extends Omit<
  CreateNativePluginPlatformSelectionOptions,
  "facade" | "attest"
> {
  attachment: NativePluginPlatformSelectionAttachmentPort;
}

export interface NativePluginPlatformSelectionByWorkspace {
  /**
   * 该工作区的选择合成器。第一次调用先 await 同一次 `attachWorkspace()`，用回执里的
   * `hostId` 建 facade：没有第二份 Host 标识，也没有默认值回填。
   */
  forWorkspace(workspace: ZCodeWorkspaceRef): Promise<NativePluginPlatformSelection | undefined>;
  /** 端口关闭/连接换代：该端口票据与引用一起回收。 */
  dispose(): Promise<void>;
}

/**
 * 每个已认证端口（连接）一份：作用域与实例复核都由该端口的附件 facade 与 CLI 私有帧回答，
 * `hostId` 只来成功 attach 的回执。同一工作区只组合一次，端口退休时一起回收。
 */
export function createNativePluginPlatformSelectionForAttachment(
  options: CreateNativePluginPlatformSelectionForAttachmentOptions,
): NativePluginPlatformSelectionByWorkspace {
  const { attachment, ...composerOptions } = options;
  const selections = new Map<string, NativePluginPlatformSelection>();
  const pending = new Map<string, Promise<NativePluginPlatformSelection | undefined>>();
  let disposed = false;

  async function open(
    workspace: ZCodeWorkspaceRef,
  ): Promise<NativePluginPlatformSelection | undefined> {
    let outcome;
    try {
      outcome = await attachment.attachWorkspace(workspace);
    } catch {
      return undefined;
    }
    if (disposed || outcome.status !== "attached" || !outcome.hostId) return undefined;
    return createNativePluginPlatformSelection({
      ...composerOptions,
      facade: {
        hostId: outcome.hostId,
        attachmentId: attachment.attachmentId,
        connectionGeneration: attachment.connectionGeneration,
        clientKind: attachment.clientKind,
        workspace: {
          workspacePath: workspace.workspacePath,
          ...(workspace.workspaceIdentity === undefined
            ? {}
            : { workspaceIdentity: workspace.workspaceIdentity }),
          ...(workspace.remoteSessionId === undefined
            ? {}
            : { remoteSessionId: workspace.remoteSessionId }),
        },
      },
      attest: {
        ticket: (input) => attachment.attestSelectionTicket(workspace, input),
        handover: (input) => attachment.attestSelectionHandover(workspace, input),
        open: (input) => attachment.attestOpenWorkspaceFile(workspace, input),
      },
    });
  }

  return {
    forWorkspace(workspace) {
      if (disposed) return Promise.resolve(undefined);
      const key = workspaceKeyOf(workspace);
      const existing = selections.get(key);
      if (existing) return Promise.resolve(existing);
      const inFlight = pending.get(key);
      if (inFlight) return inFlight;
      const opening = open(workspace).then(async (created) => {
        pending.delete(key);
        if (!created) return undefined;
        if (disposed) {
          await created.dispose();
          return undefined;
        }
        selections.set(key, created);
        return created;
      });
      pending.set(key, opening);
      return opening;
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      const created = [...selections.values()];
      selections.clear();
      pending.clear();
      await Promise.all(created.map((selection) => selection.dispose()));
    },
  };
}
