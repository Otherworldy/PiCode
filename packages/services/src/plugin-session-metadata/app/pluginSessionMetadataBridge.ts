/**
 * 会话列表与元数据动作的宿主适配器（app 层，OpenSpec task 3.2）。
 *
 * ```text
 * 宿主动作桥（已认证 attachment + 绑定 + 用户手势）
 *   → 动作目录校验（未知 ID 直接拒绝）
 *   → 作用域由动作与目标推导，交给现有 owner 端口复核（authorize/commit/deliver）
 *   → Task/Session 领域服务单一所有者提交（见 sessionMetadataWrites.ts）
 *   → 有界回执（不含本地路径/正文）→ 领域事件驱动两端列表刷新
 * ```
 *
 * 边界：
 * - 这里不保存第二份任务状态，也不排队：写动作直接 await 领域服务；同一 commandId 的并发
 *   调用共享同一个在途 promise，不做「隐性 accepted 队列」。
 * - 读只等已接纳的同工作区写落定（在途写集合），不因等待而触发领域写；列表分页与订阅见
 *   pluginSessionMetadataRead.ts。
 * - 幂等只在内存里：本 bridge 存活期内同一 commandId 返回记忆的回执（`replayed: true`）。
 *   没有持久幂等表的动作不承诺重连重试；`retryable` 只表达重发是否安全。
 * - 归档删除只走批量归档删除（逐项归档 guard + tombstone），不调用会先删会话历史的单条接口。
 */
import type {
  PluginTaskMetadataActionDescriptor,
  PluginTaskMetadataBridge,
  PluginTaskMetadataBridgeOptions,
  PluginTaskMetadataCall,
  PluginTaskMetadataListEvent,
  PluginTaskMetadataListInput,
  PluginTaskMetadataResult,
  PluginTaskMetadataScope,
  PluginTaskMetadataSubscription,
  PluginTaskMetadataTarget,
} from "../contract.js";
import {
  PLUGIN_TASK_METADATA_MAX_REMEMBERED_COMMANDS,
  PluginTaskMetadataError,
  pluginTaskMetadataErrorCode,
} from "../contract.js";
import {
  getPluginTaskMetadataAction,
  pluginTaskMetadataWorkspaceKey,
  resolvePluginTaskMetadataScope,
} from "../domain/actions.js";
import { parsePluginTaskMetadataListInput } from "../domain/input.js";
import {
  createSessionListSubscription,
  readSessionList,
  type MetadataPageOutcome,
} from "./pluginSessionMetadataRead.js";
import { writeSessionCall, type MetadataReceipt } from "./sessionMetadataWrites.js";

const REMEMBERED_STATUSES = new Set(["ok", "conflict", "stale"]);

/** 真实用户手势接纳：缺注入、抛错或返回非 true 都按没有手势处理。 */
async function admitUserGesture(
  consume: PluginTaskMetadataCall["consumeUserGesture"],
): Promise<boolean> {
  if (!consume) return false;
  try {
    return (await consume()) === true;
  } catch {
    return false;
  }
}

export function createPluginSessionMetadataBridge<Binding extends { bindingId: string }>(
  options: PluginTaskMetadataBridgeOptions<Binding>,
): PluginTaskMetadataBridge<Binding> {
  const maxRemembered =
    options.maxRememberedCommands ?? PLUGIN_TASK_METADATA_MAX_REMEMBERED_COMMANDS;
  const settled = new Map<string, PluginTaskMetadataResult>();
  const inFlight = new Map<string, Promise<PluginTaskMetadataResult>>();
  /** 同一绑定 + 工作区的在途写：读要等它们提交后才查领域（read-after-write）。 */
  const pendingWrites = new Map<string, Set<Promise<unknown>>>();

  function receipt(
    call: PluginTaskMetadataCall,
    descriptor: PluginTaskMetadataActionDescriptor | undefined,
    status: PluginTaskMetadataResult["status"],
    extra: Omit<PluginTaskMetadataResult, "action" | "commandId" | "status" | "retryable"> = {},
  ): PluginTaskMetadataResult {
    return {
      action: call.action,
      commandId: call.commandId,
      retryable: descriptor?.retryable ?? false,
      status,
      ...extra,
    };
  }

  function remember(key: string, result: PluginTaskMetadataResult): void {
    if (settled.size >= maxRemembered) {
      const oldest = settled.keys().next();
      if (!oldest.done) settled.delete(oldest.value);
    }
    settled.set(key, result);
  }

  function commandKey(binding: Binding, call: PluginTaskMetadataCall): string {
    return JSON.stringify([
      binding.bindingId,
      pluginTaskMetadataWorkspaceKey(call.target),
      call.target.sessionId ?? "",
      call.action,
      call.commandId,
    ]);
  }

  function pendingKey(binding: Binding, target: PluginTaskMetadataTarget): string {
    return JSON.stringify([binding.bindingId, pluginTaskMetadataWorkspaceKey(target)]);
  }

  /** 记住已接纳的写；读只等这些提交，不排队新写，也不因等待而触发领域写。 */
  function trackPendingWrite(
    binding: Binding,
    target: PluginTaskMetadataTarget,
    write: Promise<PluginTaskMetadataResult>,
  ): void {
    const key = pendingKey(binding, target);
    const pending = pendingWrites.get(key) ?? new Set<Promise<unknown>>();
    pending.add(write);
    pendingWrites.set(key, pending);
    const release = () => {
      pending.delete(write);
      if (pending.size === 0) pendingWrites.delete(key);
    };
    void write.then(release, release);
  }

  async function awaitPendingWrites(
    binding: Binding,
    target: PluginTaskMetadataTarget,
  ): Promise<void> {
    const pending = pendingWrites.get(pendingKey(binding, target));
    if (!pending) return;
    await Promise.allSettled(pending);
  }

  /** 一次读取：owner 交付前先让同工作区的在途写落定，再读领域确认后的列表。 */
  async function deliverPage(
    binding: Binding,
    scope: PluginTaskMetadataScope,
    target: PluginTaskMetadataTarget,
    input: PluginTaskMetadataListInput,
  ): Promise<MetadataPageOutcome> {
    return options.owner.deliver(binding, {
      scope,
      produce: async () => {
        await awaitPendingWrites(binding, target);
        return readSessionList(options.tasks, target, input);
      },
    });
  }

  async function run(
    binding: Binding,
    call: PluginTaskMetadataCall,
  ): Promise<PluginTaskMetadataResult> {
    const descriptor = getPluginTaskMetadataAction(call.action);
    if (!descriptor) return receipt(call, undefined, "rejected", { code: "unknown-action" });
    // 现有领域排序会清除 Host 全局组顺序，不能用工作区或会话绑定调用。
    if (call.action === "session.group") {
      return receipt(call, descriptor, "rejected", { code: "plugin_capability_unsupported" });
    }
    if (!call.commandId?.trim()) {
      return receipt(call, descriptor, "rejected", { code: "invalid-input" });
    }
    let scope: PluginTaskMetadataScope;
    try {
      scope = resolvePluginTaskMetadataScope(call.target, descriptor);
    } catch (error) {
      return receipt(call, descriptor, "rejected", { code: pluginTaskMetadataErrorCode(error) });
    }
    const target = call.target;

    if (descriptor.access === "read") {
      let input: PluginTaskMetadataListInput;
      try {
        input = parsePluginTaskMetadataListInput(call.input);
      } catch (error) {
        return receipt(call, descriptor, "rejected", { code: pluginTaskMetadataErrorCode(error) });
      }
      const produced = await deliverPage(binding, scope, target, input);
      if ("code" in produced) {
        return receipt(call, descriptor, "failed", { code: produced.code });
      }
      return receipt(call, descriptor, "ok", { page: produced.page });
    }

    // 写动作必须有宿主接纳的真实用户手势；页面/runner 不能转交或批量执行。
    if (!(await admitUserGesture(call.consumeUserGesture))) {
      return receipt(call, descriptor, "rejected", { code: "gesture-missing" });
    }

    const key = commandKey(binding, call);
    const replay = settled.get(key) ?? inFlight.get(key);
    if (replay) {
      // 撤权、卸载或附件换代后，不得通过重放读取已提交的旧回执。
      return options.owner.deliver(binding, {
        scope,
        produce: async () => ({ ...(await replay), replayed: true }),
      });
    }

    const writeReceipt: MetadataReceipt = (status, extra) =>
      receipt(call, descriptor, status, extra);
    const task = options.owner.commit(binding, {
      scope,
      prepare: async () => undefined,
      write: () => writeSessionCall({ call, receipt: writeReceipt, target, tasks: options.tasks }),
    });

    inFlight.set(key, task);
    trackPendingWrite(binding, target, task);
    try {
      const result = await task;
      if (REMEMBERED_STATUSES.has(result.status)) remember(key, result);
      return result;
    } finally {
      inFlight.delete(key);
    }
  }

  /**
   * 订阅列表变化：同一 `session.list` 授权与过滤条件，只观察第一页。
   * 事件不携带路径或 task meta，订阅者只拿到重新授权读取后的有界页。
   */
  async function subscribe(
    binding: Binding,
    call: PluginTaskMetadataCall,
    listener: (event: PluginTaskMetadataListEvent) => void,
  ): Promise<PluginTaskMetadataSubscription> {
    const descriptor = getPluginTaskMetadataAction(call.action);
    if (!descriptor) {
      throw new PluginTaskMetadataError(
        "unknown-action",
        `Unknown task metadata action: ${call.action}`,
      );
    }
    // 订阅只对列表读取成立：单会话动作没有可重读的列表页。
    if (call.action !== "session.list") {
      throw new PluginTaskMetadataError("invalid-input", "Only session.list can be subscribed");
    }
    if (!call.commandId?.trim()) {
      throw new PluginTaskMetadataError("invalid-input", "Subscription needs a commandId");
    }
    const changes = options.changes;
    if (!changes) {
      throw new PluginTaskMetadataError(
        "plugin_capability_unsupported",
        "Task list change source is not wired",
      );
    }
    const scope = resolvePluginTaskMetadataScope(call.target, descriptor);
    const input = parsePluginTaskMetadataListInput(call.input);
    if ((input.offset ?? 0) > 0) {
      throw new PluginTaskMetadataError("invalid-input", "Subscriptions watch the first page only");
    }
    const target = call.target;
    options.owner.authorize(binding, scope);
    return createSessionListSubscription({
      changes,
      listener,
      readPage: () => deliverPage(binding, scope, target, input),
      target,
    });
  }

  return { run, subscribe };
}
