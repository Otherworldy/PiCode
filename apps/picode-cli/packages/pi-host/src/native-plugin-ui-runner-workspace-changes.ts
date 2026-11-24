/**
 * runner 失效通知的交付队列，供独立的工作区变更和私有存储租约分别使用。
 *
 * 一个租约同一时刻只有一个在途帧：已发未 ACK 期间到达的 revision 只留最新一格，旧值被覆盖，
 * 不排队、不按超时重发。`revision` 是该租约观察到的失效序号，所以重复或迟到的旧值直接丢弃，
 * 交付跳号说明中间那些失效已经合并进这一格。
 *
 * 队列不持协议类型：发帧与 ACK 配对由调用方给出，这里只决定「什么时候发哪一格」。
 */

/**
 * 帧层与租约层共用的严格形状：对象只允许 `revision` 一个键，值是正安全整数。
 * 多一个键就整条拒绝——路径、列表或「已处理」之类的语义不能从这里漂进来。
 */
function parseChange(value: unknown): { revision: number } | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== 1 || keys[0] !== "revision") return undefined;
  const revision = (value as { revision: unknown }).revision;
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision <= 0) {
    return undefined;
  }
  return { revision };
}

export function createNativePluginUiRunnerWorkspaceChangesDelivery(input: {
  canDeliver(): boolean;
  send(sequence: number, change: { revision: number }): boolean;
}): {
  readonly closed: boolean;
  /** 只接受严格 `{ revision }`，且只接受比已接受值更大的 revision。 */
  offer(change: unknown): boolean;
  /** 只释放当前在途序号对应的槽位；不匹配的 ACK 不触发重投。 */
  ack(sequence: number): boolean;
  close(): void;
} {
  let closed = false;
  let sent = 0;
  let inFlight: number | undefined;
  let highestRevision = 0;
  let queued: { revision: number } | undefined;

  function close(): void {
    closed = true;
    inFlight = undefined;
    queued = undefined;
  }

  function flush(): void {
    if (closed || inFlight !== undefined || !queued) return;
    const change = queued;
    queued = undefined;
    try {
      if (sent === Number.MAX_SAFE_INTEGER || !input.canDeliver()) {
        close();
        return;
      }
      // 复核与发送同步完成：撤权不能跨过 await 边界把旧数据写进子进程。
      inFlight = ++sent;
      if (!input.send(inFlight, change)) close();
    } catch {
      close();
    }
  }

  return {
    get closed() {
      return closed;
    },
    offer(value: unknown): boolean {
      if (closed) return false;
      const change = parseChange(value);
      if (!change || change.revision <= highestRevision) return false;
      highestRevision = change.revision;
      queued = change;
      flush();
      return !closed;
    },
    ack(sequence: number): boolean {
      if (closed || inFlight === undefined || inFlight !== sequence) return false;
      inFlight = undefined;
      flush();
      return true;
    },
    close,
  };
}
