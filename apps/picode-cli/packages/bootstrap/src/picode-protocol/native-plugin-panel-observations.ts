import { randomUUID } from "node:crypto";
import {
  NATIVE_PLUGIN_PANEL_OBSERVATION_LIMITS,
  type ZCodeNativePluginPanelSlot,
} from "@picode/shared";
import type { NativePluginRuntimeCloseEvent } from "./native-plugin-runtime-authority.js";

/**
 * 面板快照的作用域失效观察（OpenSpec task 2.4 的面板切片）。
 *
 * 一个视图（附件 + 工作区 + 会话 + 扩展点 + 插件 + 贡献）最多一份观察，每份观察一个不透明
 * 水位。水位只回答两个问题：这份快照还有没有效（`invalidated`），以及这次停等窗口内有没有
 * 变化（`idle`）。它不是事件流：不缓存历史、不重放、不携带增量，客户端拿到失效后自己重读
 * 整份快照。
 *
 * 失效信号只有两个来源：
 * - 既有生命周期注册（`NativePluginRuntimeAuthority.onClose`）：附件 detach、会话租约归还、
 *   撤权与 Host dispose 各自结算对应范围；
 * - 停等边界上的一次同步复核（`isCurrent`）：当前附件、连接代次、会话租约与装配代次是否还是
 *   观察时那一份。这里没有定时轮询——`holdMs` 只是有界窗口，不是刷新节拍。
 *
 * 结算过的水位立即退休：之后拿同一水位 `await` 一律 `closed`，因此不会有人把旧引用当成
 * 仍然有效的观察继续用；新物理连接就是新附件，天然拿不到旧水位。
 *
 * 客户端也可以在卸载时主动 `release` 自己那份观察（含没有 runner 实例的静态面板）：
 * 它只退休自己的附件上那个水位，名额立即回到预算，因此反复开合视图不会把上限占满。
 */

/** 观察时冻结的视图身份；`await`、生命周期事件与停等边界复核都按它匹配。 */
export interface NativePluginPanelObservationView {
  attachmentId: string;
  /** Host 为该实际连接分配的代次：同一附件重连后旧观察不再成立。 */
  connectionGeneration: number;
  workspaceKey: string;
  sessionId: string;
  slot: ZCodeNativePluginPanelSlot;
  pluginId: string;
  contributionId: string;
  /** 已落盘的原生 UI 授权代次，与安装副本独立。 */
  grantEpoch: number;
  /** 观察时装配的安装代次（`viewId`）：安装换代即这份快照失效。 */
  viewId: string;
  /** 观察时该会话作用域的实际 owner 租约：重载换代后旧观察不成立。 */
  leaseId: string;
}

export type NativePluginPanelAwaitOutcome =
  | { status: "invalidated" }
  | { status: "idle"; watermark: string }
  | { status: "closed" }
  /** 同一水位已经有一个挂起的停等：不排队，交给调用方回稳定拒绝码。 */
  | { status: "busy" };

export type NativePluginPanelObserveOutcome =
  | { status: "observed"; watermark: string }
  /** 该附件上的观察数已达上限，或该水位已有挂起窗口。 */
  | { status: "busy" }
  /** 端口/owner 已关闭，或视图此刻不成立：不签发水位。 */
  | { status: "closed" };

export interface NativePluginPanelObservationOptions {
  /** 视图是否仍然成立：附件、连接代次、会话租约与当前装配代次。 */
  isCurrent(view: NativePluginPanelObservationView): boolean;
  /** 生命周期注册（`NativePluginRuntimeAuthority.onClose`）；返回退订函数。 */
  onLifecycle(listener: (event: NativePluginRuntimeCloseEvent) => void): () => void;
  holdMs?: number;
  maxPerAttachment?: number;
  mintWatermark?(): string;
  /** 停等窗口的调度；测试注入确定性放行，不依赖真实时长。 */
  scheduleDeadline?(run: () => void, holdMs: number): () => void;
}

interface Observation {
  watermark: string;
  view: NativePluginPanelObservationView;
  pending?: {
    cancel(): void;
    resolve(outcome: NativePluginPanelAwaitOutcome): void;
  };
}

/** 默认停等窗口：不把进程保活钉在一个客户端请求上。 */
function scheduleWithTimer(run: () => void, holdMs: number): () => void {
  const timer = setTimeout(run, holdMs);
  timer.unref?.();
  return () => clearTimeout(timer);
}

/** 视图键：附件与工作区已含在 `attachmentId` 里，这里仍显式带上，避免靠解析 ID 得到归属。 */
function viewKeyOf(view: NativePluginPanelObservationView): string {
  return [
    view.attachmentId,
    view.workspaceKey,
    view.sessionId,
    view.slot,
    view.pluginId,
    view.contributionId,
  ].join("\u0000");
}

/** 生命周期事件是否命中这份观察：范围外的变化不影响它。 */
function matchesLifecycle(
  event: NativePluginRuntimeCloseEvent,
  view: NativePluginPanelObservationView,
): boolean {
  switch (event.kind) {
    case "attachment":
      return event.attachmentId === view.attachmentId;
    case "session":
      return event.sessionId === view.sessionId && event.workspaceKey === view.workspaceKey;
    case "grantsRevoked":
      return event.pluginId === view.pluginId;
    case "dispose":
      return true;
    default:
      return false;
  }
}

export class NativePluginPanelObservations {
  private readonly observations = new Map<string, Observation>();
  /** 视图键 → 水位：同一视图只复用一份观察，不因重复 `observe` 泄漏水位。 */
  private readonly watermarkByView = new Map<string, string>();
  private readonly holdMs: number;
  private readonly maxPerAttachment: number;
  private readonly mintWatermark: () => string;
  private readonly scheduleDeadline: (run: () => void, holdMs: number) => () => void;
  private unsubscribe?: () => void;
  private disposed = false;

  constructor(private readonly options: NativePluginPanelObservationOptions) {
    this.holdMs = options.holdMs ?? NATIVE_PLUGIN_PANEL_OBSERVATION_LIMITS.holdMs;
    this.maxPerAttachment =
      options.maxPerAttachment ?? NATIVE_PLUGIN_PANEL_OBSERVATION_LIMITS.maxPerAttachment;
    this.mintWatermark = options.mintWatermark ?? (() => `npw-${randomUUID()}`);
    this.scheduleDeadline = options.scheduleDeadline ?? scheduleWithTimer;
  }

  /**
   * 建立或复用基线。同一视图、同一装配代次与连接代次复用原水位；换代时先结算旧观察，再由
   * 调用方按新基线继续。容量按附件计，超出时不淘汰别人，只拒绝这一次。
   */
  observe(view: NativePluginPanelObservationView): NativePluginPanelObserveOutcome {
    if (this.disposed) return { status: "closed" };
    const key = viewKeyOf(view);
    const existingWatermark = this.watermarkByView.get(key);
    const existing = existingWatermark ? this.observations.get(existingWatermark) : undefined;
    if (existing) {
      // 同一份基线才复用：安装换代或重连后旧水位已经没有意义。
      if (
        existing.view.viewId === view.viewId &&
        existing.view.grantEpoch === view.grantEpoch &&
        existing.view.connectionGeneration === view.connectionGeneration &&
        existing.view.leaseId === view.leaseId
      ) {
        return { status: "observed", watermark: existing.watermark };
      }
      this.drop(existing, { status: "invalidated" });
    }
    // 复核放在签发之前：此刻已经不成立的视图不进入观察。
    if (!this.safeIsCurrent(view)) return { status: "closed" };
    if (this.countForAttachment(view.attachmentId) >= this.maxPerAttachment) {
      return { status: "busy" };
    }
    const watermark = this.mintWatermark();
    this.observations.set(watermark, { view, watermark });
    this.watermarkByView.set(key, watermark);
    this.attach();
    return { status: "observed", watermark };
  }

  /**
   * 停等：同一水位只有一个挂起窗口。挂起前先同步复核一次，已经失效的观察立即结算为
   * `invalidated`（不等窗口）；窗口到期仍没有变化时回答 `idle`，水位保持不变。
   */
  await(
    watermark: string,
    view: NativePluginPanelObservationView,
  ): Promise<NativePluginPanelAwaitOutcome> {
    if (this.disposed) return Promise.resolve({ status: "closed" });
    const observation = this.observations.get(watermark);
    // 水位必须属于同一份视图：别的附件、别的会话、别的贡献都按已退休处理。
    if (!observation || viewKeyOf(observation.view) !== viewKeyOf(view)) {
      return Promise.resolve({ status: "closed" });
    }
    if (observation.pending) return Promise.resolve({ status: "busy" });
    if (!this.safeIsCurrent(observation.view)) {
      this.drop(observation, { status: "invalidated" });
      return Promise.resolve({ status: "invalidated" });
    }
    return new Promise<NativePluginPanelAwaitOutcome>((resolve) => {
      // 到期是一次边界复核：装配代次在此期间换代也算失效，不当作 `idle` 放过去。
      const cancel = this.scheduleDeadline(() => {
        if (observation.pending === undefined) return;
        observation.pending = undefined;
        if (!this.safeIsCurrent(observation.view)) {
          this.drop(observation, { status: "invalidated" });
          resolve({ status: "invalidated" });
          return;
        }
        resolve({ status: "idle", watermark: observation.watermark });
      }, this.holdMs);
      observation.pending = {
        cancel,
        resolve: (outcome) => resolve(outcome),
      };
    });
  }

  /**
   * 归还自己那份观察（`release`）：客户端卸载、关标签或换代时调用，包括没有任何 runner 实例的
   * 静态面板。只退休**本附件**上那个水位：别的附件、未知水位与已退休水位都返回 `false`
   * 且不牵连任何其它观察（幂等，不当作错误）。
   */
  release(watermark: string, attachmentId: string): boolean {
    if (this.disposed) return false;
    const observation = this.observations.get(watermark);
    if (!observation || observation.view.attachmentId !== attachmentId) return false;
    this.drop(observation, { status: "closed" });
    return true;
  }

  /** 端口关闭：结算全部挂起窗口为 `closed`，不退订也不留下定时器。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const observation of [...this.observations.values()]) {
      this.drop(observation, { status: "closed" });
    }
  }

  private handler(event: NativePluginRuntimeCloseEvent): void {
    for (const observation of [...this.observations.values()]) {
      if (matchesLifecycle(event, observation.view)) {
        this.drop(observation, { status: "invalidated" });
      }
    }
  }

  /** 退休一份观察：摘掉水位、清定时器、按给定终态结算挂起窗口。 */
  private drop(observation: Observation, outcome: NativePluginPanelAwaitOutcome): void {
    if (!this.observations.delete(observation.watermark)) return;
    this.watermarkByView.delete(viewKeyOf(observation.view));
    const pending = observation.pending;
    observation.pending = undefined;
    pending?.cancel();
    pending?.resolve(outcome);
    if (this.observations.size === 0) this.detach();
  }

  private safeIsCurrent(view: NativePluginPanelObservationView): boolean {
    try {
      return this.options.isCurrent(view);
    } catch {
      return false;
    }
  }

  private countForAttachment(attachmentId: string): number {
    let count = 0;
    for (const observation of this.observations.values()) {
      if (observation.view.attachmentId === attachmentId) count += 1;
    }
    return count;
  }

  /** 生命周期注册按需挂上：没有观察时不占一份监听。 */
  private attach(): void {
    if (this.unsubscribe || this.disposed) return;
    const unsubscribe = this.options.onLifecycle((event) => this.handler(event));
    this.unsubscribe = () => unsubscribe();
  }

  private detach(): void {
    const unsubscribe = this.unsubscribe;
    this.unsubscribe = undefined;
    unsubscribe?.();
  }
}
