import type { PluginUiRunnerEventFrame, PluginUiRunnerHostFrame } from "@picode/contracts";
import {
  pluginRunnerError,
  type NativePluginUiRunnerAuthorizer,
  type NativePluginUiRunnerCounters,
  type NativePluginUiRunnerError,
  type NativePluginUiRunnerEventHandler,
  type NativePluginUiRunnerIssue,
  type NativePluginUiRunnerLease,
} from "./native-plugin-ui-runner-types.js";

/**
 * 订阅租约登记表：多个消费者共享同一个子进程订阅，按租约计数。
 *
 * - `retain()` 增加一个租约并交回可幂等 `release()` 的句柄；最后一个租约释放时才写
 *   `unsubscribe` 并通知空闲回收。
 * - 每个消费者有自己的授权复核与有界队列：共享订阅帧不等于共享授权。消费者慢时丢最旧的
 *   中间态，`droppedEvents` 记录丢弃数，`sequence` 保证不会被旧事件覆盖。
 * - 交付前后各复核一次该消费者的授权；`await` 之后撤权或租约释放时丢弃剩余排队事件，
 *   不让旧事件补投。旧帧 id（退订后、重启前）的补发帧算迟到，不进入队列。
 */

export interface NativePluginUiRunnerSubscriptionsInput {
  maxSubscriptions: number;
  maxPendingEvents: number;
  counters: NativePluginUiRunnerCounters;
  /** 记录结构化诊断（消费者抛错等）。 */
  record(issue: NativePluginUiRunnerIssue): void;
  /** 只有 ready 之后才写帧。 */
  write(frame: PluginUiRunnerHostFrame): boolean;
  onIdle(): void;
  /** 致命协议错误（事件序号倒退）。 */
  onFatal(error: NativePluginUiRunnerError, issue: NativePluginUiRunnerIssue): void;
}

/** 一个调用方的订阅视图：授权、队列与投递进度都属于它自己。 */
interface SubscriptionConsumer {
  handler: NativePluginUiRunnerEventHandler;
  authorize: NativePluginUiRunnerAuthorizer;
  queue: unknown[];
  draining: boolean;
  released: boolean;
}

interface ActiveSubscription {
  eventId: string;
  /** 子进程侧的订阅帧 id；重启后换成新的，旧 id 的帧算迟到。 */
  frameId?: string;
  consumers: Set<SubscriptionConsumer>;
  lastSequence: number;
}

export class NativePluginUiRunnerSubscriptions {
  private readonly subscriptions = new Map<string, ActiveSubscription>();
  private sequence = 0;

  constructor(private readonly input: NativePluginUiRunnerSubscriptionsInput) {}

  get size(): number {
    return this.subscriptions.size;
  }

  retainCount(eventId: string): number {
    return this.subscriptions.get(eventId)?.consumers.size ?? 0;
  }

  /** 增加一个共享租约；子进程必须已经 ready。`authorize` 按调用方保存。 */
  retain(
    eventId: string,
    handler: NativePluginUiRunnerEventHandler,
    authorize: NativePluginUiRunnerAuthorizer,
  ): NativePluginUiRunnerLease {
    let entry = this.subscriptions.get(eventId);
    if (!entry) {
      if (this.subscriptions.size >= this.input.maxSubscriptions) {
        throw pluginRunnerError(
          "plugin_runner_queue_full",
          `Native plugin UI runner already holds ${this.input.maxSubscriptions} subscriptions`,
        );
      }
      entry = {
        consumers: new Set(),
        eventId,
        lastSequence: 0,
      };
      this.subscriptions.set(eventId, entry);
    }
    if (!entry.frameId && !this.writeSubscribe(entry)) {
      this.subscriptions.delete(eventId);
      throw pluginRunnerError(
        "plugin_runner_exited",
        "Native plugin UI runner is not accepting subscriptions",
      );
    }
    const consumer: SubscriptionConsumer = {
      authorize,
      draining: false,
      handler,
      queue: [],
      released: false,
    };
    entry.consumers.add(consumer);
    const subscription = entry;
    return {
      get released(): boolean {
        return consumer.released;
      },
      eventId,
      release: () => {
        if (consumer.released) return;
        consumer.released = true;
        this.release(subscription, consumer);
      },
    };
  }

  /** ready（含重启）之后重新订阅所有保留的租约；旧帧 id 一律失效。 */
  resubscribe(): boolean {
    for (const entry of this.subscriptions.values()) {
      entry.frameId = undefined;
      entry.lastSequence = 0;
      this.clearQueues(entry);
      if (!this.writeSubscribe(entry)) return false;
    }
    return true;
  }

  /** 子进程退出：清空队列并让旧帧 id 失效，租约计数保留。 */
  reset(): void {
    for (const entry of this.subscriptions.values()) {
      entry.frameId = undefined;
      entry.lastSequence = 0;
      this.clearQueues(entry);
    }
  }

  /** runner 关闭：释放所有租约，不再投递。 */
  close(): void {
    for (const entry of this.subscriptions.values()) {
      entry.frameId = undefined;
      for (const consumer of entry.consumers) {
        consumer.released = true;
        consumer.queue.length = 0;
      }
      entry.consumers.clear();
    }
    this.subscriptions.clear();
  }

  handleEvent(frame: PluginUiRunnerEventFrame): void {
    const entry = [...this.subscriptions.values()].find(
      (candidate) => candidate.frameId === frame.id,
    );
    if (!entry) {
      this.input.counters.lateFrames += 1;
      return;
    }
    if (frame.sequence <= entry.lastSequence) {
      this.input.onFatal(
        pluginRunnerError(
          "plugin_runner_protocol_error",
          "Native plugin UI runner event sequence must increase",
        ),
        {
          category: "protocol",
          code: "plugin_runner_protocol_error",
          eventId: entry.eventId,
          message: "Event sequence must increase",
          retryable: false,
        },
      );
      return;
    }
    entry.lastSequence = frame.sequence;
    for (const consumer of Array.from(entry.consumers)) {
      if (consumer.released) continue;
      try {
        // 每个消费者按自己的绑定验权：撤权后停止该消费者的投递，不影响其他调用方。
        consumer.authorize();
      } catch {
        // 撤权的消费者不再持有租约，否则共享订阅会因一个失效调用方一直存活。
        this.revoke(entry, consumer);
        continue;
      }
      while (consumer.queue.length >= this.input.maxPendingEvents) {
        consumer.queue.shift();
        this.input.counters.droppedEvents += 1;
      }
      consumer.queue.push(frame.payload);
      void this.drain(entry, consumer);
    }
  }

  private async drain(entry: ActiveSubscription, consumer: SubscriptionConsumer): Promise<void> {
    if (consumer.draining) return;
    consumer.draining = true;
    try {
      while (!consumer.released && entry.consumers.has(consumer)) {
        if (consumer.queue.length === 0) return;
        try {
          consumer.authorize();
        } catch {
          // 排队期间撤权：剩余旧事件全部丢弃，并释放这个调用方的租约。
          this.revoke(entry, consumer);
          return;
        }
        const payload = consumer.queue.shift();
        try {
          await consumer.handler(payload);
        } catch {
          this.input.record({
            category: "lifecycle",
            code: "plugin_runner_handler_failed",
            eventId: entry.eventId,
            message: "Subscription consumer threw while handling an event",
            retryable: false,
          });
        }
        // await 期间可能撤权、换代、退订或子进程退出：旧事件不再交付。
        try {
          consumer.authorize();
        } catch {
          this.revoke(entry, consumer);
          return;
        }
        if (consumer.released || !entry.consumers.has(consumer)) {
          consumer.queue.length = 0;
          return;
        }
      }
    } finally {
      consumer.draining = false;
    }
  }

  private clearQueues(entry: ActiveSubscription): void {
    for (const consumer of entry.consumers) consumer.queue.length = 0;
  }

  private writeSubscribe(entry: ActiveSubscription): boolean {
    this.sequence += 1;
    const id = `event:${this.sequence}`;
    const frame: PluginUiRunnerHostFrame = {
      event: entry.eventId,
      id,
      type: "subscribe",
      version: 1,
    };
    if (!this.input.write(frame)) return false;
    entry.frameId = id;
    entry.lastSequence = 0;
    return true;
  }

  private revoke(entry: ActiveSubscription, consumer: SubscriptionConsumer): void {
    if (consumer.released) return;
    consumer.released = true;
    this.release(entry, consumer);
  }

  private release(entry: ActiveSubscription, consumer: SubscriptionConsumer): void {
    entry.consumers.delete(consumer);
    consumer.queue.length = 0;
    if (entry.consumers.size > 0) return;
    if (this.subscriptions.get(entry.eventId) === entry) {
      this.subscriptions.delete(entry.eventId);
    }
    if (entry.frameId) {
      this.input.write({ id: entry.frameId, type: "unsubscribe", version: 1 });
      entry.frameId = undefined;
    }
    this.input.onIdle();
  }
}
