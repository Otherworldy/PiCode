/**
 * 原生插件两条私有复核帧（OpenSpec task 4.6）：`nativePlugin/selectionTicket` 与
 * `nativePlugin/handoverSelectedFile`。
 *
 * 帧只承载「请复核这次选择仍属于同名实例、同一条已认证连接、同一种来源」。连接身份与工作区
 * 由端口注入（附件 id、连接代次、客户端类别、登记时的 workspace ref），调用方只能给 `hostId`、
 * 实例与来源；帧里没有 `workspaceKey`，也没有可以覆盖这些字段的位置。
 *
 * - 票据帧回答「这条连接的当前实例是哪一个」：实例身份只由 CLI 的既有登记解析。
 * - 交接帧复核「票据绑定的同一份身份是否仍然成立」：撤权、重装、租约轮换与换代都在读取之前失败。
 *
 * 本模块没有状态：没有已登记附件、端口已关闭、owner 已换代或帧失败都回答
 * `instance-not-attested`，不缓存结论、也不签发任何东西。
 */
import {
  zcodeNativePluginOpenWorkspaceFileResultSchema,
  zcodeNativePluginSelectionHandoverResultSchema,
  zcodeNativePluginSelectionTicketResultSchema,
  zcodeProtocolMethods,
  type NativePluginPlatformSelectionFrameSource,
  type ZCodeNativePluginOpenWorkspaceFileResult,
  type ZCodeNativePluginSelectionConnection,
  type ZCodeNativePluginSelectionHandoverResult,
  type ZCodeNativePluginSelectionInstance,
  type ZCodeNativePluginSelectionInstanceHandle,
  type ZCodeNativePluginSelectionTicketResult,
  type ZCodeWorkspaceRef,
} from "@picode/shared";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";

/** 端口 facade 上两条复核帧的形状：只对本进程可见，不是 Renderer 或插件页面的入口。 */
export interface NativePluginSelectionAttestationMethods {
  /**
   * 票据签发复核：Host 交出实例句柄，换回 CLI 从既有实例登记解析出的当前实例身份。
   * 该工作区没有已认证附件时回答 `instance-not-attested`，不发帧。
   */
  attestSelectionTicket(
    workspace: ZCodeWorkspaceRef,
    input: {
      hostId: string;
      instance: ZCodeNativePluginSelectionInstanceHandle;
      source: NativePluginPlatformSelectionFrameSource;
    },
  ): Promise<ZCodeNativePluginSelectionTicketResult>;
  /**
   * 交接复核：票据绑定的同一份身份、同一条连接、同一种来源仍未换代。
   * Host 只在 `attested` 之后才消费票据并读出选中项。
   */
  attestSelectionHandover(
    workspace: ZCodeWorkspaceRef,
    input: {
      hostId: string;
      instance: ZCodeNativePluginSelectionInstance;
      source: NativePluginPlatformSelectionFrameSource;
    },
  ): Promise<ZCodeNativePluginSelectionHandoverResult>;
  /**
   * 受控打开的独立授权复核：同一份身份、同一条连接是否仍持有 `platform.open-workspace-file`。
   * 帧里只有 `hostId`、连接与实例身份，没有 `referenceId` 与路径：引用记录留在窗口 Host。
   */
  attestOpenWorkspaceFile(
    workspace: ZCodeWorkspaceRef,
    input: {
      hostId: string;
      instance: ZCodeNativePluginSelectionInstance;
    },
  ): Promise<ZCodeNativePluginOpenWorkspaceFileResult>;
}

/** 端口登记的附件：只有该工作区的实际 owner client 能回答这两条帧。 */
export interface NativePluginSelectionAttestationOwner {
  client: ZCodeProtocolClient;
  /** attach 时登记的那一份 workspace ref：帧里用它，不用调用方给的路径。 */
  workspace: ZCodeWorkspaceRef;
}

export interface CreateNativePluginSelectionAttestationOptions {
  /** 端口自己的连接身份：附件 id、实际连接代次与客户端类别。 */
  connection: Omit<ZCodeNativePluginSelectionConnection, "workspace">;
  isDisposed: () => boolean;
  /** 按工作区 key 读当前登记；读不到就是没有可背书的连接。 */
  readOwner: (workspaceKey: string) => NativePluginSelectionAttestationOwner | undefined;
  timeout: { timeoutMs: number };
}

const workspaceKeyOf = (workspace: ZCodeWorkspaceRef) =>
  workspace.workspaceIdentity?.trim() || workspace.workspacePath;

const UNATTESTED = { status: "rejected", reason: "instance-not-attested" } as const;

export function createNativePluginSelectionAttestation(
  options: CreateNativePluginSelectionAttestationOptions,
): NativePluginSelectionAttestationMethods {
  function connectionFor(workspace: ZCodeWorkspaceRef): ZCodeNativePluginSelectionConnection {
    return {
      ...options.connection,
      workspace: {
        workspacePath: workspace.workspacePath,
        ...(workspace.workspaceIdentity === undefined
          ? {}
          : { workspaceIdentity: workspace.workspaceIdentity }),
        ...(workspace.remoteSessionId === undefined
          ? {}
          : { remoteSessionId: workspace.remoteSessionId }),
      },
    };
  }

  async function attestOnOwner<TResult>(
    workspace: ZCodeWorkspaceRef,
    run: (
      client: ZCodeProtocolClient,
      connection: ZCodeNativePluginSelectionConnection,
    ) => Promise<TResult>,
  ): Promise<TResult | undefined> {
    if (options.isDisposed()) return undefined;
    const key = workspaceKeyOf(workspace);
    const owner = options.readOwner(key);
    if (!owner || owner.client.isDisposed) return undefined;
    const { client } = owner;
    let result: TResult | undefined;
    try {
      result = await run(client, connectionFor(owner.workspace));
    } catch {
      return undefined;
    }
    // 迟到结果不交付：端口已关闭，或该工作区的实际 owner 已换代/关闭。
    if (options.isDisposed() || client.isDisposed || options.readOwner(key) !== owner) {
      return undefined;
    }
    return result;
  }

  return {
    async attestSelectionTicket(workspace, input) {
      const result = await attestOnOwner(workspace, (client, connection) =>
        client.request(
          zcodeProtocolMethods.nativePluginSelectionTicket,
          { hostId: input.hostId, connection, instance: input.instance, source: input.source },
          zcodeNativePluginSelectionTicketResultSchema,
          options.timeout,
        ),
      );
      return result ?? UNATTESTED;
    },
    async attestSelectionHandover(workspace, input) {
      const result = await attestOnOwner(workspace, (client, connection) =>
        client.request(
          zcodeProtocolMethods.nativePluginHandoverSelectedFile,
          { hostId: input.hostId, connection, instance: input.instance, source: input.source },
          zcodeNativePluginSelectionHandoverResultSchema,
          options.timeout,
        ),
      );
      return result ?? UNATTESTED;
    },
    async attestOpenWorkspaceFile(workspace, input) {
      const result = await attestOnOwner(workspace, (client, connection) =>
        client.request(
          zcodeProtocolMethods.nativePluginOpenWorkspaceFileAuthorization,
          { hostId: input.hostId, connection, instance: input.instance },
          zcodeNativePluginOpenWorkspaceFileResultSchema,
          options.timeout,
        ),
      );
      // 没有可用 owner 就是没有可背书的连接：不打开任何文件。
      return result ?? UNATTESTED;
    },
  };
}
