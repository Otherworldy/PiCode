import type {
  ZCodeNativePluginPanelOperation,
  ZCodeNativePluginPanelResult,
  ZCodeNativePluginPanelTarget,
} from "@picode/shared";
import { closeNativePluginPanelRunner } from "./panelRunner.js";

/**
 * 面板快照的失效观察（客户端消费侧）。
 *
 * 顺序是硬约束：先 `observe` 拿本轮基线，再 `open` 读整份快照。两次调用之间发生的任何变化
 * 都会让这份快照进入待结算状态（最多多读一次），而不会留下「快照已经旧了、水位却还是新的」
 * 的窗口。此后循环 `await` 同一水位：`idle` 继续停等；`invalidated` / `closed` 说明这份快照
 * 不再成立，调用方先独立关闭旧句柄，再由本循环重新 `observe` + `open` 换一份重新授权的快照。
 *
 * 这里只做编排，不解析视图、不持有句柄、不发动作调用：失效与重新打开都只影响读取，动作仍是
 * 一次手势一次 `invoke`，重新打开不会重放任何已发出的 `commandId`。
 *
 * 旧 Host 不支持 `observe`（按无效帧拒绝）时退回「只 `open` 一次」的既有读取：面板照常显示，
 * 只是没有失效信号，也不留下任何观察。
 *
 * 卸载／收起之后才到达的打开回执同样要收口：实例句柄立即关闭，静态快照只归还水位，
 * 因此不会留下再无人引用、也不会被任何人 `close` 的 runner 实例。
 */

/** 观察循环唯一需要的端口入口：换端口后旧循环必须停下。 */
export interface NativePluginPanelSnapshotPort {
  zcodeAgentService: {
    requestNativePluginSessionPanel(
      target: ZCodeNativePluginPanelTarget,
    ): Promise<ZCodeNativePluginPanelResult>;
  };
}

/**
 * 观察与打开共用同一份贡献选择器。
 *
 * `messageId` 用于会话消息操作栏与工具附页，`toolCallId` 只用于工具附页：手势那一刻冻结的
 * 目标由调用方给出，观察与打开都必须带同一份值（Host 每次都重新证明归属）。`await`／`release`
 * 不带它们——水位与实例已经绑定到那次选择器上。
 */
export interface NativePluginPanelSnapshotSelection {
  pluginId: string;
  contributionId: string;
  displayOnly?: true;
  messageId?: string;
  toolCallId?: string;
}

export interface NativePluginPanelSnapshotLoopOptions {
  port: NativePluginPanelSnapshotPort;
  selection: NativePluginPanelSnapshotSelection;
  /** 目标组装（工作区、会话与扩展点）：观察、打开与归还走同一份信封。 */
  buildTarget(operation: ZCodeNativePluginPanelOperation): ZCodeNativePluginPanelTarget;
  /** 是否仍属于当前视图：为假时不再交付，并把在途水位立即归还。 */
  isActive(): boolean;
  onLoading(): void;
  /** 一次成功的 `open` 回执与它使用的目标（句柄只对这份目标有效）。 */
  onSnapshot(result: ZCodeNativePluginPanelResult, target: ZCodeNativePluginPanelTarget): void;
  /** 宿主拒绝、传输失败，或失效后无法重新建立基线：停在不可用，不自动重试。 */
  onUnavailable(): void;
  /** 当前快照已失效：调用方独立关闭旧句柄（不等待），随后由本循环重新取快照。 */
  onInvalidated(): void;
  onError?(phase: "observe" | "open", error: unknown): void;
}

export interface NativePluginPanelSnapshotLoop {
  /** 卸载、换目标或换代：取消停等，并归还自己那份水位（不等待回执）。 */
  dispose(): void;
}

/** 停等终态：`lost` 表示无法再复核这份快照。 */
type WaitOutcome = "idle" | "invalidated" | "closed" | "lost";

export function startNativePluginPanelSnapshotLoop(
  options: NativePluginPanelSnapshotLoopOptions,
): NativePluginPanelSnapshotLoop {
  let disposed = false;
  /** 本轮自己拿到、还没归还的水位：卸载时只归还这一份。 */
  let watermark: string | undefined;

  const request = (operation: ZCodeNativePluginPanelOperation) =>
    options.port.zcodeAgentService.requestNativePluginSessionPanel(options.buildTarget(operation));

  /** 归还自己那份观察：卸载与迟到回执都只归还自己这一次的水位，不碰当前视图。 */
  function release(own: string): void {
    void request({ kind: "release", watermark: own }).catch(() => undefined);
  }

  /**
   * 卸载／收起后才到达的打开回执：句柄属于已经结束的生命周期，立即关闭。
   *
   * 不关闭就是泄漏：Host 已经签发了实例与观察，而客户端再也没有第二处引用能替它 `close`。
   * 静态快照没有句柄，因此只剩归还水位，不额外发帧。
   */
  function retireLateOpen(
    result: ZCodeNativePluginPanelResult,
    target: ZCodeNativePluginPanelTarget,
  ): void {
    if (result.status !== "opened") return;
    const runner = result.panel.runner;
    if (!runner) return;
    closeNativePluginPanelRunner({ instanceId: runner.instanceId, port: options.port, target });
  }

  /**
   * 建立基线。拿不到水位（旧 Host 不支持、视图此刻不成立）时退回只 `open` 一次：
   * 面板照旧显示，只是没有失效信号，也不留下需要归还的观察。
   */
  async function observe(): Promise<string | undefined> {
    let result: ZCodeNativePluginPanelResult;
    try {
      result = await request({
        contributionId: options.selection.contributionId,
        kind: "observe",
        pluginId: options.selection.pluginId,
        ...(options.selection.messageId ? { messageId: options.selection.messageId } : {}),
        ...(options.selection.toolCallId ? { toolCallId: options.selection.toolCallId } : {}),
      });
    } catch (error) {
      options.onError?.("observe", error);
      return undefined;
    }
    if (result.status !== "observed") return undefined;
    // 停等期间已经卸载：这次观察属于旧生命周期，立即归还，不写入当前视图。
    if (disposed) {
      release(result.watermark);
      return undefined;
    }
    watermark = result.watermark;
    return result.watermark;
  }

  /** 读一份整份快照；失败即停在不可用，不自动重试。 */
  async function open(): Promise<boolean> {
    if (disposed) return false;
    options.onLoading();
    const target = options.buildTarget({
      contributionId: options.selection.contributionId,
      kind: "open",
      pluginId: options.selection.pluginId,
      ...(options.selection.displayOnly ? { displayOnly: true as const } : {}),
      ...(options.selection.messageId ? { messageId: options.selection.messageId } : {}),
      ...(options.selection.toolCallId ? { toolCallId: options.selection.toolCallId } : {}),
    });
    let result: ZCodeNativePluginPanelResult;
    try {
      result = await options.port.zcodeAgentService.requestNativePluginSessionPanel(target);
    } catch (error) {
      if (disposed) return false;
      options.onError?.("open", error);
      options.onUnavailable();
      return false;
    }
    if (disposed) {
      retireLateOpen(result, target);
      return false;
    }
    options.onSnapshot(result, target);
    return true;
  }

  /** 一次停等：只有 `invalidated` / `closed` 需要重新读取整份快照。 */
  async function wait(current: string): Promise<WaitOutcome> {
    let result: ZCodeNativePluginPanelResult;
    try {
      result = await request({
        contributionId: options.selection.contributionId,
        kind: "await",
        pluginId: options.selection.pluginId,
        watermark: current,
      });
    } catch {
      // 传输失败或附件已换代：不把它当成失效去重读，也不重试这条水位。
      return "lost";
    }
    if (result.status === "idle") return "idle";
    if (result.status === "invalidated") return "invalidated";
    if (result.status === "closed") return "closed";
    return "lost";
  }

  /** 同一水位反复停等，直到失效、或这次停等无法继续。 */
  async function waitUntilInvalidated(current: string): Promise<"invalidated" | "lost" | "stop"> {
    for (;;) {
      const outcome = await wait(current);
      if (disposed) return "stop";
      if (outcome === "lost") return outcome;
      // `idle` 只是窗口到期：水位不变，继续等同一份快照。
      if (outcome !== "idle") return "invalidated";
    }
  }

  async function run(): Promise<void> {
    let current = await observe();
    if (disposed) return;
    for (;;) {
      if (!(await open())) return;
      // 没有基线（旧 Host 或视图此刻不可观察）：只读一次，与既有行为一致。
      if (!current) return;
      const outcome = await waitUntilInvalidated(current);
      if (outcome === "stop") return;
      // 失效与退休都只说明这一份快照不再成立：先让调用方独立关闭旧句柄，再换一份新快照。
      watermark = undefined;
      options.onInvalidated();
      if (outcome === "lost") {
        release(current);
        options.onUnavailable();
        return;
      }
      current = await observe();
      if (disposed) return;
      if (!current) {
        // 重新建立基线失败（撤权、租约已归还）：停在不可用，不重试、不展示旧快照。
        options.onUnavailable();
        return;
      }
    }
  }

  void run();

  return {
    dispose(): void {
      if (disposed) return;
      disposed = true;
      const own = watermark;
      watermark = undefined;
      if (own) release(own);
    },
  };
}
