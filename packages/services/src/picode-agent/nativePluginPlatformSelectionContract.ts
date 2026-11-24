/**
 * 原生插件「一次性平台选择票据」与私有 Host 交接的类型、上限与端口
 * （OpenSpec task 4.6 的中间层）。
 *
 * 只有类型与端口，没有状态：票据所有者是 `nativePluginPlatformSelection.ts`，
 * 交接合成器是 `nativePluginPlatformHandover.ts`，引用只有 `nativePluginFileReferences.ts` 一份。
 *
 * 身份口径只有一条：`PluginFileReferenceScope`（hostId / attachmentId / connectionGeneration /
 * clientKind / workspaceKey）由引用所有者定义，票据与交接复用它，不另立第二套。
 */
import type {
  PluginPlatformHandoverHostResult,
  PluginPlatformSelectionTicket,
  PluginScopedPlatformClientKind,
  PluginScopedPlatformFileReferenceSource,
} from "@picode/shared";
import { PLUGIN_PLATFORM_SELECTION_LIMITS } from "@picode/shared";
import {
  PLUGIN_PLATFORM_SELECTION_ISSUE_REJECTIONS as SHARED_ISSUE_REJECTIONS,
} from "@picode/shared";
import type {
  PluginFileReferenceOwner,
  PluginFileReferenceScope,
} from "./nativePluginFileReferencesContract.js";

/** 票据上限：寿命、并发选择数与有界墓碑（区分「已用」与「未知」）。 */
export type PluginPlatformSelectionLimits = {
  [Key in keyof typeof PLUGIN_PLATFORM_SELECTION_LIMITS]: number;
};

/**
 * 选择来自哪个渲染面。实例身份只由现有页面/面板实例登记回答，
 * 这里不新建第二份实例表，也不接受插件自报的 `surface`。
 */
export const PLUGIN_PLATFORM_SELECTION_SURFACES = ["page", "section", "panel"] as const;
export type PluginPlatformSelectionSurface = (typeof PLUGIN_PLATFORM_SELECTION_SURFACES)[number];

/**
 * 票据绑定的真实实例。`bindingId` / `bindingGeneration` 与 `NativePluginBinding` 同源：
 * 实例关闭或重签后，签发时的绑定不再复核通过，票据随之作废。
 */
export interface PluginPlatformSelectionInstance {
  pluginId: string;
  instanceId: string;
  surface: PluginPlatformSelectionSurface;
  bindingId: string;
  /** 与 `NativePluginBinding.generation` 同一个代次口径，每次签发单调前进。 */
  bindingGeneration: number;
}

/**
 * 已认证连接身份：只由 Host 从真实连接给出。
 * 交接帧里没有可以覆盖它的字段；附件未认证或已换代时交接直接按
 * `attachment-not-attested` 拒绝。
 */
export interface PluginPlatformSelectionConnection {
  attachmentId: string;
  /** 实际连接代次：重连、配对轮换或端口换代必须前进。 */
  connectionGeneration: number;
  clientKind: PluginScopedPlatformClientKind;
}

/**
 * 附件绑定：scope 由 Host 从连接与附件工作区推导。
 * 远端工作区没有本地根时不给 `workspaceRoot`，工作区来源必须在打开文件之前拒绝。
 */
export interface PluginPlatformSelectionAttachmentBinding {
  scope: PluginFileReferenceScope;
  workspaceRoot?: string | undefined;
}

/** 票据签发的拒绝原因；`not-authorized` 覆盖缺注入、抛错与 `verify` 返回非 true。 */
export const PLUGIN_PLATFORM_SELECTION_ISSUE_REJECTIONS = SHARED_ISSUE_REJECTIONS;
export type PluginPlatformSelectionIssueRejectionReason =
  (typeof PLUGIN_PLATFORM_SELECTION_ISSUE_REJECTIONS)[number];

export type PluginPlatformSelectionIssueOutcome =
  | { status: "issued"; ticket: PluginPlatformSelectionTicket }
  | { status: "rejected"; reason: PluginPlatformSelectionIssueRejectionReason };

/**
 * 票据消费的拒绝原因。`attachment-mismatch` 不烧掉票据（别的连接不能作废当前连接的选择），
 * `instance-not-authorized` 是唯一例外：实例已经不在了，票据必须一起消失。
 */
export const PLUGIN_PLATFORM_SELECTION_CONSUME_REJECTIONS = [
  "invalid-request",
  "ticket-unknown",
  "ticket-used",
  "ticket-expired",
  "attachment-mismatch",
  "instance-not-authorized",
  "disposed",
] as const;
export type PluginPlatformSelectionConsumeRejectionReason =
  (typeof PLUGIN_PLATFORM_SELECTION_CONSUME_REJECTIONS)[number];

export type PluginPlatformSelectionConsumeOutcome =
  | {
      status: "consumed";
      ticket: PluginPlatformSelectionTicket;
      instance: PluginPlatformSelectionInstance;
    }
  | { status: "rejected"; reason: PluginPlatformSelectionConsumeRejectionReason };

/**
 * 授权复核端口：Host 注入，语义与引用所有者的 `authorize` 同源。
 *
 * 生产实现必须是「`platform.select-file` 能力授权 + 该实例当前仍装配且绑定代次未变 +
 * 附件与连接代次仍是当前的」。缺注入、抛错或返回非 `true` 一律按未授权处理，不建票据。
 */
export type PluginPlatformSelectionVerify = (input: {
  scope: PluginFileReferenceScope;
  instance: PluginPlatformSelectionInstance;
  source: PluginScopedPlatformFileReferenceSource;
}) => boolean | Promise<boolean>;

export interface CreatePluginPlatformSelectionOwnerOptions {
  verify: PluginPlatformSelectionVerify;
  limits?: Partial<PluginPlatformSelectionLimits> | undefined;
  now?: (() => number) | undefined;
  createTicketId?: (() => string) | undefined;
}

/**
 * 票据所有者：签发、一次性消费、回收。它不保存引用、字节、路径、工作区根或授权状态，
 * 也不落盘、不广播、不跨 Host 复制；Host 重启后旧票据一律无效。
 */
export interface PluginPlatformSelectionOwner {
  issue(input: {
    scope: PluginFileReferenceScope;
    instance: PluginPlatformSelectionInstance;
    source: PluginScopedPlatformFileReferenceSource;
  }): Promise<PluginPlatformSelectionIssueOutcome>;
  consume(input: {
    ticketId: string;
    scope: PluginFileReferenceScope;
  }): Promise<PluginPlatformSelectionConsumeOutcome>;
  /** 端口关闭/配对轮换：缺代次时回收该附件全部票据，给出代次时只回收不高于该代次的票据。 */
  retireAttachment(input: { attachmentId: string; connectionGeneration?: number }): number;
  retireInstance(input: { instanceId: string }): number;
  sweepExpired(now?: number): number;
  /** 当前持有的票据数（不含墓碑）；只用于容量断言与诊断。 */
  size(): number;
  dispose(): void;
}

/** Host 交接的精确结果；共享回执由 `pluginPlatformHandoverReceipt()` 投影。 */
export type PluginPlatformHandoverOutcome = PluginPlatformHandoverHostResult;

/**
 * 已认证连接 → 附件绑定。返回 `null`（或抛错）表示附件未认证/已换代，
 * 交接按 `attachment-not-attested` 拒绝。
 */
export type PluginPlatformSelectionResolveAttachment = (
  connection: PluginPlatformSelectionConnection,
) =>
  | PluginPlatformSelectionAttachmentBinding
  | null
  | Promise<PluginPlatformSelectionAttachmentBinding | null>;

export interface PluginPlatformHandover {
  handover(input: {
    connection: PluginPlatformSelectionConnection;
    request: unknown;
  }): Promise<PluginPlatformHandoverOutcome>;
}

export interface CreatePluginPlatformHandoverOptions {
  /** 票据所有者：一次性消费与实例复核。 */
  selections: PluginPlatformSelectionOwner;
  /** 引用所有者：选中项 → 受管引用，唯一的字节与寿命所有者。 */
  references: PluginFileReferenceOwner;
  /** 已认证连接 → 附件绑定；只由 Host 从真实连接推导作用域。 */
  resolveAttachment: PluginPlatformSelectionResolveAttachment;
}
