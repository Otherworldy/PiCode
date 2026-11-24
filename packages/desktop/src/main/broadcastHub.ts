import type { UtilityProcess as ElectronUtilityProcess } from "electron";
import {
  HostMessageTypes,
  HostResponseTypes,
  broadcastMessageSchema,
  formatZodError,
  hostResponseMessageSchema,
  type WorkspaceTaskChangeFrame,
} from "@picode/shared";
import type { BroadcastMessage } from "@picode/services";
import { logger } from "./logger.js";

/**
 * BroadcastHub —— main 进程中的广播中转站
 *
 * 管理所有活跃的 host process，当某个 host 发来广播消息时，
 * 转发给所有其他 host process。
 *
 * 广播路径：
 *   Renderer A → (RPC) → Host A → (parentPort) → Main(BroadcastHub)
 *     → (postMessage) → Host B → (RPC event) → Renderer B
 *     → (postMessage) → Host C → (RPC event) → Renderer C
 */
const MAX_BROADCAST_CLAIMS = 1_024;
const BROADCAST_CLAIM_RESERVATION_TTL_MS = 5_000;
const BROADCAST_CLAIM_RETRY_MS = 250;
let claimTokenSequence = 0;

type BroadcastClaimRecord = {
  token: string;
  ownerWindowId: number;
  status: "reserved" | "committed";
  expiresAt: number | null;
};

function createClaimToken(windowId: number, requestId: string): string {
  claimTokenSequence += 1;
  return `${windowId}:${requestId}:${claimTokenSequence}`;
}

export class BroadcastHub {
  private processes = new Map<number, ElectronUtilityProcess>();
  /** 通用 opaque reservation/claim；不保存 Coding Plan 等业务状态。 */
  private readonly claims = new Map<string, BroadcastClaimRecord>();
  /** scheduler 的投递出口：只转发本地 Host 提交，不保存最后一条失效。 */
  private workspaceTaskChangeSink: ((change: WorkspaceTaskChangeFrame) => void) | undefined;

  setWorkspaceTaskChangeSink(sink: ((change: WorkspaceTaskChangeFrame) => void) | undefined): void {
    this.workspaceTaskChangeSink = sink;
  }

  /** 内存诊断计数器；只读 size。 */
  collectMemoryDiagnostics(): Record<string, number> {
    return { claims: this.claims.size, processes: this.processes.size };
  }

  /** 注册 host process 并监听其广播消息 */
  register(windowId: number, child: ElectronUtilityProcess): void {
    this.processes.set(windowId, child);

    child.on("message", (msg: unknown) => {
      // unregister 只删进程表项，旧子进程的监听器仍可能收到迟到消息；
      // 来源不再注册时整条丢弃，避免关闭中的窗口把失效转发给其它 Host。
      if (this.processes.get(windowId) !== child) return;
      const result = hostResponseMessageSchema.safeParse(msg);
      if (!result.success) {
        logger.warn("[BroadcastHub] invalid host response message:", formatZodError(result.error));
        return;
      }
      if (result.data.type === HostResponseTypes.Broadcast) {
        this.relay(windowId, result.data.message);
        return;
      }
      if (result.data.type === HostResponseTypes.WorkspaceTaskChangePublish) {
        this.relayWorkspaceTaskChange(windowId, {
          domain: result.data.domain,
          workspaceKey: result.data.workspaceKey,
        });
        return;
      }
      if (result.data.type === HostResponseTypes.BroadcastClaimRequest) {
        this.handleClaim(windowId, child, result.data.requestId, result.data.key);
        return;
      }
      if (result.data.type === HostResponseTypes.BroadcastClaimCommit) {
        this.handleClaimCommit(windowId, result.data.key, result.data.claimToken);
        return;
      }
      if (result.data.type === HostResponseTypes.BroadcastClaimRelease) {
        this.handleClaimRelease(windowId, result.data.key, result.data.claimToken);
      }
    });
  }

  /**
   * host → 其它 host + scheduler。来源 host 不收回声；scheduler sink 只消费一次。
   * 没有队列、历史与重放：进程表里没有的 host 就是没有，断开后不补发。
   */
  private relayWorkspaceTaskChange(sourceWindowId: number, change: WorkspaceTaskChangeFrame): void {
    for (const [id, proc] of this.processes) {
      if (id === sourceWindowId) continue;
      try {
        proc.postMessage({
          type: HostMessageTypes.WorkspaceTaskChangeDeliver,
          domain: change.domain,
          workspaceKey: change.workspaceKey,
        });
      } catch (error) {
        logger.warn("[BroadcastHub] workspace task change delivery failed:", error);
      }
    }
    try {
      this.workspaceTaskChangeSink?.(change);
    } catch (error) {
      // scheduler 正在退出/重启不能反向影响已经成功的 Host 间转发。
      logger.warn("[BroadcastHub] workspace task change sink failed:", error);
    }
  }

  /**
   * scheduler → 全部已注册 host。scheduler 是来源，因此不回给 sink，避免回声。
   * 帧已在进入 main 时校验；这里只转发 domain + workspaceKey，不保存任何状态。
   */
  publishWorkspaceTaskChangeFromScheduler(change: WorkspaceTaskChangeFrame): void {
    for (const proc of this.processes.values()) {
      try {
        proc.postMessage({
          type: HostMessageTypes.WorkspaceTaskChangeDeliver,
          domain: change.domain,
          workspaceKey: change.workspaceKey,
        });
      } catch (error) {
        logger.warn("[BroadcastHub] scheduler workspace task change delivery failed:", error);
      }
    }
  }

  /** 注销 host process（窗口关闭时调用） */
  unregister(windowId: number): void {
    this.processes.delete(windowId);
    // 窗口在 reservation 返回前关闭时无法主动 release；只回收该窗口未 commit
    // 的占用，已 commit claim 继续保留，避免后来打开的窗口重播同一次完成提示。
    for (const [key, claim] of this.claims) {
      if (claim.ownerWindowId === windowId && claim.status === "reserved") {
        this.claims.delete(key);
      }
    }
  }

  private pruneExpiredReservations(now = Date.now()): void {
    for (const [key, claim] of this.claims) {
      if (claim.status === "reserved" && claim.expiresAt !== null && claim.expiresAt <= now) {
        this.claims.delete(key);
      }
    }
    while (this.claims.size > MAX_BROADCAST_CLAIMS) {
      const oldest = this.claims.keys().next().value as string | undefined;
      if (!oldest) {
        break;
      }
      this.claims.delete(oldest);
    }
  }

  /**
   * 原子申请 opaque key 的临时 reservation。Main 单线程保证 first-wins；reservation
   * 必须由 winner 在展示边界 commit，否则可按 token release，并受 TTL/host 注销兜底回收。
   */
  private handleClaim(
    windowId: number,
    source: ElectronUtilityProcess,
    requestId: string,
    key: string,
  ): void {
    const now = Date.now();
    this.pruneExpiredReservations(now);
    const existing = this.claims.get(key);
    if (existing?.status === "committed") {
      source.postMessage({
        type: HostMessageTypes.BroadcastClaimResult,
        requestId,
        status: "committed",
      });
      return;
    }
    if (existing) {
      source.postMessage({
        type: HostMessageTypes.BroadcastClaimResult,
        requestId,
        status: "busy",
        retryAfterMs: Math.max(
          0,
          Math.min(BROADCAST_CLAIM_RETRY_MS, (existing.expiresAt ?? now) - now),
        ),
      });
      return;
    }

    const claimToken = createClaimToken(windowId, requestId);
    this.claims.set(key, {
      token: claimToken,
      ownerWindowId: windowId,
      status: "reserved",
      expiresAt: now + BROADCAST_CLAIM_RESERVATION_TTL_MS,
    });
    this.pruneExpiredReservations(now);
    source.postMessage({
      type: HostMessageTypes.BroadcastClaimResult,
      requestId,
      status: "acquired",
      claimToken,
    });
  }

  private handleClaimCommit(windowId: number, key: string, claimToken: string): void {
    this.pruneExpiredReservations();
    const current = this.claims.get(key);
    if (
      current?.status === "reserved" &&
      current.ownerWindowId === windowId &&
      current.token === claimToken
    ) {
      this.claims.set(key, { ...current, status: "committed", expiresAt: null });
    }
  }

  private handleClaimRelease(windowId: number, key: string, claimToken: string): void {
    this.pruneExpiredReservations();
    const current = this.claims.get(key);
    if (
      current?.status === "reserved" &&
      current.ownerWindowId === windowId &&
      current.token === claimToken
    ) {
      this.claims.delete(key);
    }
  }

  /** 将广播消息转发给除发送源以外的所有 host process */
  private relay(sourceWindowId: number, message: BroadcastMessage): void {
    const result = broadcastMessageSchema.safeParse(message);
    if (!result.success) {
      logger.warn("[BroadcastHub] invalid broadcast message:", formatZodError(result.error));
      return;
    }

    // 填充来源信息，接收端可用于去重
    const enriched: BroadcastMessage = { ...result.data, sourceWindowId };

    for (const [id, proc] of this.processes) {
      if (id !== sourceWindowId) {
        proc.postMessage({ type: HostMessageTypes.Broadcast, message: enriched });
      }
    }
  }
}
