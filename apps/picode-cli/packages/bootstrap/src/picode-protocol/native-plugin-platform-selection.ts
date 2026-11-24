/**
 * 原生插件 `select-file` 两条私有帧与受控打开授权帧的 CLI 侧复核（OpenSpec task 4.6 生产接线）。
 *
 * 票据、交接与引用三个所有者都在窗口 Host 进程：Host 决定来源、签发一次性票据、消费票据并
 * 读选中项。CLI 只持有这些事实的另一半——页面/区块/面板实例的当前绑定、认证附件与连接代次、
 * `platform.select-file` 的能力与逐目标授权。因此两条帧只做复核：
 *
 * ```text
 * nativePlugin/selectionTicket（Host → CLI）
 *   → 形状 → 本 Host 标识 → 本机作用域 → 来源配对
 *   → readInstance({connection, pluginId, instanceId, surface})   既有实例登记，只读
 *   → verify({hostId, connection, instance})                      能力 + 附件 + 活绑定 + 授予
 *   → {status:"attested", instance: {…, bindingId, bindingGeneration}}
 *
 * nativePlugin/handoverSelectedFile（Host → CLI）
 *   → 同一份实例身份 → verify 复核（连接代次、附件代次、绑定代次、撤权/重装/租约轮换）
 *   → {status:"attested"} | {status:"rejected", reason}
 * ```
 *
 * 两条帧都不接收票据 ID 与选中项：桌面路径、手机字节与票据本体留在 Host 与已认证客户端之间。
 * 本模块没有状态，也没有第二份实例表或授权库；离线、未装配（目录 `supported: false`）与实例
 * 已关闭都回答同一个 `instance-not-attested`，Host 因此不会签发票据。
 *
 * 第三条帧 `nativePlugin/openWorkspaceFileAuthorization`（受控打开）只看同一份实例身份与已认证
 * 连接：它回答「此刻能不能驱动工作区宿主的系统默认应用」，用的是独立能力
 * `platform.open-workspace-file`，并且只对桌面连接成立。帧里没有 `referenceId` 与路径：引用记录
 * 留在窗口 Host，CLI 不解释它、也不把它转交给任何人。
 */

import {
  PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY,
  type PluginUiCapabilityDescriptor,
} from "@picode/contracts";
import { workspaceKey } from "@picode/pi-host";
import {
  pluginPlatformSelectionSourceMatchesClient,
  zcodeNativePluginOpenWorkspaceFileParamsSchema,
  zcodeNativePluginSelectionHandoverParamsSchema,
  zcodeNativePluginSelectionTicketParamsSchema,
  type NativePluginPlatformSelectionFrameRejection,
  type ZCodeNativePluginOpenWorkspaceFileResult,
  type ZCodeNativePluginSelectionHandoverResult,
  type ZCodeNativePluginSelectionTicketResult,
} from "@picode/shared";
import { attachmentIdFor, isUnsupportedNativePluginScope } from "./native-plugin-attachment.js";
import {
  createNativePluginPlatformCapabilityVerify,
  createNativePluginPlatformSelectionVerify,
  type NativePluginPlatformSelectionConnection,
  type NativePluginPlatformSelectionInstance,
  type NativePluginPlatformSelectionSurface,
} from "./native-plugin-platform-selection-verify.js";
import type { NativePluginRuntimeAuthority } from "./native-plugin-runtime-authority.js";

export type {
  NativePluginPlatformSelectionConnection,
  NativePluginPlatformSelectionInstance,
  NativePluginPlatformSelectionSurface,
} from "./native-plugin-platform-selection-verify.js";

/**
 * 实例读取查询：连接与工作区由 Host 给出，CLI 用既有推导重算附件 id 与工作区 key，
 * 再交给对应注册表。两个键都只是读取索引，不是调用方可以放宽的授权。
 */
export interface NativePluginPlatformSelectionInstanceQuery {
  runtime: NativePluginRuntimeAuthority;
  connection: NativePluginPlatformSelectionConnection;
  attachmentId: string;
  workspaceKey: string;
  pluginId: string;
  instanceId: string;
  surface: NativePluginPlatformSelectionSurface;
  requireOpenDeclaration?: true;
}

/**
 * 现有实例登记读取口：页面/区块与面板各自回答自己的渲染面，读不到就是没有当前实例。
 * 这里不另建实例表，也不把「猜得到的实例 ID」当成身份。
 */
export type NativePluginPlatformSelectionInstanceReader = (
  query: NativePluginPlatformSelectionInstanceQuery,
) => NativePluginPlatformSelectionInstance | undefined;

export interface CreateProtocolNativePluginPlatformSelectionOptions {
  getRuntime: () => NativePluginRuntimeAuthority | undefined;
  readInstance: NativePluginPlatformSelectionInstanceReader;
  /** 目录项覆盖：只给测试验证「宣告可用后仍要逐目标授权」。生产读公开目录。 */
  capability?: PluginUiCapabilityDescriptor | undefined;
  /** 打开能力的目录项覆盖：同上，只给测试用；生产读公开目录。 */
  openCapability?: PluginUiCapabilityDescriptor | undefined;
}

export interface ProtocolNativePluginPlatformSelection {
  /** 票据签发复核：换回当前实例身份，Host 据此绑定票据。 */
  attestTicket(raw: unknown): Promise<ZCodeNativePluginSelectionTicketResult>;
  /** 交接复核：票据绑定的同一份身份仍成立时才放行消费与读取。 */
  attestHandover(raw: unknown): Promise<ZCodeNativePluginSelectionHandoverResult>;
  /**
   * 受控打开的独立授权复核：同一份实例与连接是否仍持有 `platform.open-workspace-file`。
   * 帧里没有引用与路径；只读现有页面实例登记，不碰文件系统。
   */
  attestOpen(raw: unknown): Promise<ZCodeNativePluginOpenWorkspaceFileResult>;
}

const rejected = (reason: NativePluginPlatformSelectionFrameRejection) =>
  ({ status: "rejected", reason }) as const;

export function createProtocolNativePluginPlatformSelection(
  options: CreateProtocolNativePluginPlatformSelectionOptions,
): ProtocolNativePluginPlatformSelection {
  function verify(
    runtime: NativePluginRuntimeAuthority,
    input: {
      hostId: string;
      connection: NativePluginPlatformSelectionConnection;
      instance: NativePluginPlatformSelectionInstance;
    },
  ): boolean {
    try {
      const attest = createNativePluginPlatformSelectionVerify({
        runtime,
        ...(options.capability === undefined ? {} : { capability: options.capability }),
      });
      return attest(input);
    } catch {
      return false;
    }
  }

  /**
   * 受控打开的独立复核：同一份实例与连接，但看的是 `platform.open-workspace-file` 的逐目标授予，
   * 而且只对桌面客户端成立。它与 `platform.select-file` 互不隐含。
   */
  function verifyOpen(
    runtime: NativePluginRuntimeAuthority,
    input: {
      hostId: string;
      connection: NativePluginPlatformSelectionConnection;
      instance: NativePluginPlatformSelectionInstance;
    },
  ): boolean {
    try {
      const attest = createNativePluginPlatformCapabilityVerify({
        capabilityId: PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY,
        clientKinds: ["desktop"],
        runtime,
        ...(options.openCapability === undefined
          ? {}
          : { capability: options.openCapability }),
      });
      return attest(input);
    } catch {
      return false;
    }
  }

  /**
   * 两条帧共用的前置判断：本 Host、本机作用域、来源与客户端类别配对。
   * 任一不通过就不再读取实例，也不会签发临时绑定。
   */
  function prepare(input: {
    hostId: string;
    connection: NativePluginPlatformSelectionConnection;
    source: "workspace" | "client-device";
  }):
    | {
        runtime: NativePluginRuntimeAuthority;
        connection: NativePluginPlatformSelectionConnection;
      }
    | { reason: NativePluginPlatformSelectionFrameRejection } {
    const runtime = options.getRuntime();
    if (!runtime) return { reason: "instance-not-attested" };
    // Host 标识只认本 CLI：附件回执交付的是同一个值，别的 Host 或换代后的值都不通过。
    if (input.hostId !== runtime.hostId) return { reason: "host-mismatch" };
    // 远端工作区不在本机原生插件范围内：不读实例，也不签发票据。
    if (isUnsupportedNativePluginScope(input.connection.workspace)) {
      return { reason: "unsupported-scope" };
    }
    // 设备表：桌面只能选工作区文件，配对手机只能转交本机文件，Web 两个来源都不接受。
    if (!pluginPlatformSelectionSourceMatchesClient(input.source, input.connection.clientKind)) {
      return { reason: "source-mismatch" };
    }
    return { runtime, connection: input.connection };
  }

  return {
    async attestTicket(raw) {
      const parsed = zcodeNativePluginSelectionTicketParamsSchema.safeParse(raw);
      if (!parsed.success) return rejected("invalid-request");
      const params = parsed.data;
      const prepared = prepare(params);
      if ("reason" in prepared) return rejected(prepared.reason);
      const { runtime, connection } = prepared;
      const workspace = connection.workspace;
      // 实例身份只由既有登记回答：句柄是索引，绑定与代次才是身份。
      const instance = options.readInstance({
        runtime,
        connection,
        attachmentId: attachmentIdFor(connection.connectionAttachmentId, workspace),
        workspaceKey: workspaceKey(workspace.workspaceIdentity, workspace.workspacePath),
        pluginId: params.instance.pluginId,
        instanceId: params.instance.instanceId,
        surface: params.instance.surface,
      });
      if (
        !instance ||
        instance.pluginId !== params.instance.pluginId ||
        instance.instanceId !== params.instance.instanceId ||
        instance.surface !== params.instance.surface
      ) {
        return rejected("instance-not-attested");
      }
      if (!verify(runtime, { connection, hostId: params.hostId, instance })) {
        return rejected("instance-not-attested");
      }
      return { instance, status: "attested" };
    },
    async attestHandover(raw) {
      const parsed = zcodeNativePluginSelectionHandoverParamsSchema.safeParse(raw);
      if (!parsed.success) return rejected("invalid-request");
      const params = parsed.data;
      const prepared = prepare(params);
      if ("reason" in prepared) return rejected(prepared.reason);
      // 交接复核不读实例登记：票据绑定的绑定代次本身就是身份，`readBinding` / `verifyBinding`
      // 回答实例是否还在、是否换代。重签后的同一实例会拿到新的绑定与代次，旧票据自然不通过。
      if (
        !verify(prepared.runtime, {
          connection: prepared.connection,
          hostId: params.hostId,
          instance: params.instance,
        })
      ) {
        return rejected("instance-not-attested");
      }
      return { status: "attested" };
    },
    async attestOpen(raw) {
      const parsed = zcodeNativePluginOpenWorkspaceFileParamsSchema.safeParse(raw);
      if (!parsed.success) return rejected("invalid-request");
      const params = parsed.data;
      const runtime = options.getRuntime();
      if (!runtime) return rejected("instance-not-attested");
      // Host 标识与远端作用域和两条选择帧同口径：打开不允许跨 Host、不允许远端工作区。
      if (params.hostId !== runtime.hostId) return rejected("host-mismatch");
      if (isUnsupportedNativePluginScope(params.connection.workspace)) {
        return rejected("unsupported-scope");
      }
      const { connection, instance } = params;
      if (connection.clientKind !== "desktop") return rejected("source-mismatch");
      if (instance.surface !== "page") return rejected("instance-not-attested");
      const workspace = connection.workspace;
      // 打开授权属于冻结的页面贡献；同插件的其他页面不能借用该声明。
      const declared = options.readInstance({
        runtime,
        connection,
        attachmentId: attachmentIdFor(connection.connectionAttachmentId, workspace),
        workspaceKey: workspaceKey(workspace.workspaceIdentity, workspace.workspacePath),
        pluginId: instance.pluginId,
        instanceId: instance.instanceId,
        surface: "page",
        requireOpenDeclaration: true,
      });
      if (declared?.bindingId !== instance.bindingId || declared.bindingGeneration !== instance.bindingGeneration) {
        return rejected("instance-not-attested");
      }
      if (
        !verifyOpen(runtime, {
          connection: params.connection,
          hostId: params.hostId,
          instance: params.instance,
        })
      ) {
        return rejected("instance-not-attested");
      }
      return { status: "authorized" };
    },
  };
}
