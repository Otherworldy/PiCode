/**
 * 原生插件 `select-file` 的一次性平台选择票据（OpenSpec task 4.6 的中间层）。
 *
 * 引用所有者的 `authorize(scope)` 只能回答「这条连接还能不能签发引用」，回答不了：
 * 是谁发起的选择、这次选择是不是用户刚做的、同一份选中项能不能被重放成第二份引用。
 * 票据所有者因此只保存**一次性尝试**：`ticketId → {scope, instance, source, expiresAt}`。
 *
 * - 它不是授权库：能力授权仍只有 `plugin_capability_grants.json` 与 `NativePluginAuthority`，
 *   签发与消费都经过注入的 `verify`；缺注入、抛错或非 `true` 一律按未授权处理。
 * - 票据不落盘、不广播、不跨 Host 复制，对插件不可见：插件帧里只有意图 ID，
 *   票据只在已认证客户端与 Host 之间流动。
 * - 没有常驻定时器：签发、消费、回收与 `sweepExpired()` 顺手清理过期项。
 */

import {
  encodePluginPlatformHandoverBytes,
  isPluginPlatformSelectionTicketId,
  pluginPlatformSelectionSourceMatchesClient,
  PLUGIN_PLATFORM_SELECTION_LIMITS,
  type PluginScopedPlatformFileReferenceSource,
} from "@picode/shared";
import type { PluginFileReferenceScope } from "./nativePluginFileReferencesContract.js";
import {
  PLUGIN_PLATFORM_SELECTION_SURFACES,
  type CreatePluginPlatformSelectionOwnerOptions,
  type PluginPlatformSelectionConsumeOutcome,
  type PluginPlatformSelectionInstance,
  type PluginPlatformSelectionIssueOutcome,
  type PluginPlatformSelectionLimits,
  type PluginPlatformSelectionOwner,
} from "./nativePluginPlatformSelectionContract.js";

export * from "./nativePluginPlatformSelectionContract.js";

interface TicketRecord {
  scope: PluginFileReferenceScope;
  instance: PluginPlatformSelectionInstance;
  source: PluginScopedPlatformFileReferenceSource;
  expiresAt: number;
}

const INSTANCE_ID_MAX_CHARS = 128;
const PLUGIN_ID_MAX_CHARS = 256;
const BINDING_ID_MAX_CHARS = 256;
/** 票据 ID 生成与实例令牌同口径：32 字节随机 → 43 字符 base64url。 */
const TICKET_ID_BYTES = 32;

function isNonEmptyString(value: unknown, maxChars: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxChars;
}

function isValidScope(scope: PluginFileReferenceScope): boolean {
  return (
    typeof scope === "object" &&
    scope !== null &&
    isNonEmptyString(scope.hostId, 512) &&
    isNonEmptyString(scope.attachmentId, 512) &&
    Number.isSafeInteger(scope.connectionGeneration) &&
    scope.connectionGeneration > 0 &&
    (scope.clientKind === "desktop" ||
      scope.clientKind === "mobile" ||
      scope.clientKind === "web") &&
    isNonEmptyString(scope.workspaceKey, 4_096)
  );
}

function isValidInstance(instance: PluginPlatformSelectionInstance): boolean {
  return (
    typeof instance === "object" &&
    instance !== null &&
    isNonEmptyString(instance.pluginId, PLUGIN_ID_MAX_CHARS) &&
    isNonEmptyString(instance.instanceId, INSTANCE_ID_MAX_CHARS) &&
    PLUGIN_PLATFORM_SELECTION_SURFACES.includes(instance.surface) &&
    isNonEmptyString(instance.bindingId, BINDING_ID_MAX_CHARS) &&
    Number.isSafeInteger(instance.bindingGeneration) &&
    instance.bindingGeneration > 0
  );
}

function sameScope(left: PluginFileReferenceScope, right: PluginFileReferenceScope): boolean {
  return (
    left.hostId === right.hostId &&
    left.attachmentId === right.attachmentId &&
    left.connectionGeneration === right.connectionGeneration &&
    left.clientKind === right.clientKind &&
    left.workspaceKey === right.workspaceKey
  );
}

function resolveLimits(
  overrides?: Partial<PluginPlatformSelectionLimits>,
): PluginPlatformSelectionLimits {
  const limits: PluginPlatformSelectionLimits = {
    ...PLUGIN_PLATFORM_SELECTION_LIMITS,
    ...overrides,
  };
  for (const value of Object.values(limits)) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new Error("Plugin platform selection limits must be positive safe integers");
    }
  }
  return limits;
}

function randomTicketId(): string {
  const bytes = new Uint8Array(TICKET_ID_BYTES);
  globalThis.crypto.getRandomValues(bytes);
  return encodePluginPlatformHandoverBytes(bytes)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/u, "");
}

export function createPluginPlatformSelectionOwner(
  options: CreatePluginPlatformSelectionOwnerOptions,
): PluginPlatformSelectionOwner {
  const limits = resolveLimits(options.limits);
  const now = options.now ?? Date.now;
  const createTicketId = options.createTicketId ?? randomTicketId;

  const tickets = new Map<string, TicketRecord>();
  /** 已消费的有界墓碑：用来把「已用」与「未知」分开，同时不为历史重放付内存。 */
  const tombstones = new Set<string>();
  let disposed = false;

  function rememberUsed(ticketId: string): void {
    tombstones.delete(ticketId);
    tombstones.add(ticketId);
    if (tombstones.size <= limits.maxTombstones) return;
    const oldest = tombstones.values().next();
    if (!oldest.done) tombstones.delete(oldest.value);
  }

  function sweepExpired(at: number): number {
    let removed = 0;
    for (const [ticketId, record] of tickets) {
      if (record.expiresAt > at) continue;
      tickets.delete(ticketId);
      removed += 1;
    }
    return removed;
  }

  async function authorized(input: {
    scope: PluginFileReferenceScope;
    instance: PluginPlatformSelectionInstance;
    source: PluginScopedPlatformFileReferenceSource;
  }): Promise<boolean> {
    try {
      return (await options.verify(input)) === true;
    } catch {
      return false;
    }
  }

  function nextTicketId(): string | null {
    try {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const candidate = createTicketId();
        if (isPluginPlatformSelectionTicketId(candidate) && !tickets.has(candidate)) {
          return candidate;
        }
      }
    } catch {
      return null;
    }
    return null;
  }

  async function issue(
    input: Parameters<PluginPlatformSelectionOwner["issue"]>[0],
  ): Promise<PluginPlatformSelectionIssueOutcome> {
    const { scope, instance, source } = input;
    if (disposed) return { status: "rejected", reason: "disposed" };
    if (!isValidScope(scope) || !isValidInstance(instance)) {
      return { status: "rejected", reason: "invalid-request" };
    }
    // 设备表决定来源：桌面只能在目标工作区里选，配对手机只能转交本机文件，Web 两者都不行。
    if (!pluginPlatformSelectionSourceMatchesClient(source, scope.clientKind)) {
      return { status: "rejected", reason: "source-mismatch" };
    }

    const at = now();
    sweepExpired(at);
    if (tickets.size >= limits.maxTickets) {
      return { status: "rejected", reason: "ticket-capacity" };
    }
    // 签发也要复核：没有授权就不建票据，`tickets` 里不会留下「等会儿可能被允许」的空壳。
    if (!(await authorized({ scope, instance, source }))) {
      return { status: "rejected", reason: "not-authorized" };
    }
    // 复核期间可能已经有并发签发占满容量：这里再判一次，避免超发。
    if (tickets.size >= limits.maxTickets) {
      return { status: "rejected", reason: "ticket-capacity" };
    }
    const ticketId = nextTicketId();
    if (!ticketId) return { status: "rejected", reason: "ticket-capacity" };

    const expiresAt = at + limits.ttlMs;
    tickets.set(ticketId, { scope: { ...scope }, instance: { ...instance }, source, expiresAt });
    return {
      status: "issued",
      ticket: { ticketId, source, expiresAt },
    };
  }

  async function consume(
    input: Parameters<PluginPlatformSelectionOwner["consume"]>[0],
  ): Promise<PluginPlatformSelectionConsumeOutcome> {
    if (disposed) return { status: "rejected", reason: "disposed" };
    if (!isPluginPlatformSelectionTicketId(input.ticketId)) {
      return { status: "rejected", reason: "invalid-request" };
    }
    // 顺序固定：未知/已用/过期先判，再比绑定，最后复核实例；失败分类只决定「烧不烧票据」。
    const record = tickets.get(input.ticketId);
    if (tombstones.has(input.ticketId)) {
      return { status: "rejected", reason: "ticket-used" };
    }
    if (!record) return { status: "rejected", reason: "ticket-unknown" };
    if (record.expiresAt <= now()) {
      tickets.delete(input.ticketId);
      return { status: "rejected", reason: "ticket-expired" };
    }
    if (!sameScope(record.scope, input.scope)) {
      // 不烧票据：别的附件/代次不能把当前连接的选择作废。
      return { status: "rejected", reason: "attachment-mismatch" };
    }
    if (
      !(await authorized({
        scope: record.scope,
        instance: record.instance,
        source: record.source,
      }))
    ) {
      // 唯一例外：实例已经不在了，票据必须一起消失。
      tickets.delete(input.ticketId);
      rememberUsed(input.ticketId);
      return { status: "rejected", reason: "instance-not-authorized" };
    }

    tickets.delete(input.ticketId);
    rememberUsed(input.ticketId);
    return {
      status: "consumed",
      ticket: { ticketId: input.ticketId, source: record.source, expiresAt: record.expiresAt },
      instance: record.instance,
    };
  }

  function retireAttachment(
    input: Parameters<PluginPlatformSelectionOwner["retireAttachment"]>[0],
  ): number {
    if (!isNonEmptyString(input.attachmentId, 512)) return 0;
    const { attachmentId, connectionGeneration } = input;
    let removed = 0;
    for (const [ticketId, record] of tickets) {
      if (record.scope.attachmentId !== attachmentId) continue;
      if (
        connectionGeneration !== undefined &&
        record.scope.connectionGeneration > connectionGeneration
      ) {
        continue;
      }
      tickets.delete(ticketId);
      removed += 1;
    }
    return removed;
  }

  function retireInstance(
    input: Parameters<PluginPlatformSelectionOwner["retireInstance"]>[0],
  ): number {
    if (!isNonEmptyString(input.instanceId, INSTANCE_ID_MAX_CHARS)) return 0;
    let removed = 0;
    for (const [ticketId, record] of tickets) {
      if (record.instance.instanceId !== input.instanceId) continue;
      tickets.delete(ticketId);
      removed += 1;
    }
    return removed;
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    tickets.clear();
    tombstones.clear();
  }

  return {
    issue,
    consume,
    retireAttachment,
    retireInstance,
    sweepExpired: (at = now()) => sweepExpired(at),
    size: () => tickets.size,
    dispose,
  };
}
