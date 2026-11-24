import type { IDisposable } from "@picode/rpc";
import type { ZCodeNativePluginPageSettingsTarget } from "@picode/shared";
import type {
  NativePluginPageChannel,
  NativePluginPageHostSettingsEvent,
  NativePluginPageHostSettingsPort,
  NativePluginPageHostSettingsService,
} from "../contract.js";

export interface NativePluginPageHostSettingsBridgeInput {
  channel: NativePluginPageChannel;
  instanceId: string;
  service: NativePluginPageHostSettingsService;
  /**
   * 延迟释放调度器，由 UI 层注入（domain 不直接使用定时器）。
   * 返回取消函数；缺省时 `release` 立即释放。
   */
  schedule?: (dispose: () => void) => () => void;
}

/**
 * 单个页面实例的设置端口桥。
 *
 * 端口只来自通过 `accept` 的首个有效 ready；桥只把当前通道的帧写给该端口，并把同一端口的 ACK
 * 交还宿主服务。没有授权缓存、事件队列、重试或第二份租约。
 */
export interface NativePluginPageHostSettingsBridge {
  /** 接管首个端口；未协商、已释放或已有端口时立即关闭新端口。 */
  adoptPort(port: NativePluginPageHostSettingsPort): void;
  /** 取消挂起的延迟释放；Strict Mode 同步重跑 effect 时继续使用同一端口与租约。 */
  retain(): void;
  /** 延迟到下一个任务释放；随后的 `retain` 可以取消。 */
  release(): void;
  /** 立即释放端口、退订并交还租约；幂等。 */
  dispose(): void;
}

/**
 * 读取宿主服务上的可选设置面。两个方法都存在才启用，调用时保留原服务作为 `this`。
 * 旧 host 或测试 double 缺少方法时返回 `null`，页面展示行为不变。
 */
export function readNativePluginPageHostSettingsService(
  value: unknown,
): NativePluginPageHostSettingsService | null {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as Partial<NativePluginPageHostSettingsService>;
  if (typeof candidate.requestSettings !== "function") return null;
  if (typeof candidate.onHostSettings !== "function") return null;
  return {
    onHostSettings: (instanceId) => candidate.onHostSettings!.call(value, instanceId),
    requestSettings: (target) => candidate.requestSettings!.call(value, target),
  };
}

export function createNativePluginPageHostSettingsBridge(
  input: NativePluginPageHostSettingsBridgeInput,
): NativePluginPageHostSettingsBridge {
  const { channel, instanceId, schedule, service } = input;
  let port: NativePluginPageHostSettingsPort | null = null;
  let subscription: IDisposable | null = null;
  let cancelRelease: (() => void) | null = null;
  let disposed = false;
  let leaseRequested = false;
  let released = false;
  let deliveredSequence: number | undefined;

  const request = (target: ZCodeNativePluginPageSettingsTarget): Promise<void> => {
    try {
      return Promise.resolve(service.requestSettings(target));
    } catch (error) {
      return Promise.reject(error);
    }
  };

  const releaseLease = (): void => {
    if (!leaseRequested) return;
    leaseRequested = false;
    void request({ action: "release", instanceId }).catch(ignore);
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    cancelRelease?.();
    cancelRelease = null;
    const current = port;
    port = null;
    if (current) {
      try {
        current.onmessage = null;
      } catch (error) {
        ignore(error);
      }
      closePort(current);
    }
    subscription?.dispose();
    subscription = null;
    releaseLease();
  };

  const handleAck = (sequence: number): void => {
    void request({ action: "ack", instanceId, sequence }).catch(dispose);
  };

  const handlePortMessage = (event: { data: unknown }): void => {
    if (disposed || released) return;
    const ack = channel.acceptHostSettingsEventAck(event.data);
    if (!ack || ack.sequence !== deliveredSequence) return;
    // 仅回执已实际写入当前文档端口的帧。CLI 仍拥有在途槽位，最终匹配由它完成。
    deliveredSequence = undefined;
    handleAck(ack.sequence);
  };

  const handleDelivery = (event: NativePluginPageHostSettingsEvent): void => {
    if (disposed || released) return;
    if (event.status === "closed") {
      dispose();
      return;
    }
    if (!port || channel.state !== "ready" || !channel.hostSettingsEvents) {
      dispose();
      return;
    }
    const frame = channel.prepareHostSettingsEvent({
      payload: event.payload,
      sequence: event.sequence,
    });
    // 载荷或序号不合法只跳过该次事件；通道/授权/传输失败才释放租约。
    if (!frame) return;
    try {
      port.postMessage(frame);
      deliveredSequence = frame.sequence;
    } catch (error) {
      ignore(error);
      dispose();
    }
  };

  return {
    adoptPort(next) {
      if (!isHostSettingsPort(next)) return;
      if (disposed || released || port !== null || channel.state !== "ready" || !channel.hostSettingsEvents) {
        closePort(next);
        return;
      }
      port = next;
      try {
        next.onmessage = handlePortMessage;
      } catch (error) {
        ignore(error);
        port = null;
        closePort(next);
        return;
      }
      next.start?.();
      if (disposed) return;
      try {
        subscription = service.onHostSettings(instanceId)(handleDelivery);
      } catch (error) {
        ignore(error);
        port = null;
        closePort(next);
        return;
      }
      // 订阅注册期间同步收到 closed 时，不再申请第二份租约。
      if (disposed) {
        subscription.dispose();
        subscription = null;
        return;
      }
      leaseRequested = true;
      void request({ action: "subscribe", instanceId }).catch(dispose);
    },
    retain() {
      released = false;
      cancelRelease?.();
      cancelRelease = null;
    },
    release() {
      if (disposed) return;
      released = true;
      if (!schedule) {
        dispose();
        return;
      }
      if (cancelRelease !== null) return;
      cancelRelease = schedule(() => {
        cancelRelease = null;
        dispose();
      });
    },
    dispose,
  };
}

function isHostSettingsPort(value: unknown): value is NativePluginPageHostSettingsPort {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<NativePluginPageHostSettingsPort>;
  return typeof candidate.close === "function" && typeof candidate.postMessage === "function";
}

/** 关闭端口是尽力而为：页面侧或宿主可能已经先关闭，重复关闭不应抛到调用方。 */
function closePort(port: NativePluginPageHostSettingsPort): void {
  try {
    port.close();
  } catch (error) {
    ignore(error);
  }
}

function ignore(_error: unknown): void {
  // 端口/租约的释放失败不重试，也不改变页面展示。
}
