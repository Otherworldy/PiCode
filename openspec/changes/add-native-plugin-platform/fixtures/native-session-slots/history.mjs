import { appendFile } from "node:fs/promises";
import { createInterface } from "node:readline";

// 3.3 历史失效通知的验收夹具：只记录回执与序号，不落盘任何会话正文或游标。
//
// 帧方向与 SDK 一致：Host→runner 的 `hostSessionHistoryEvent` 只有 `{ revision }`，
// 本入口按回执号回 `hostSessionHistoryEventAck`，再用既有 `session.read` 重新查询一页。
const receipts = "D:/tmp/picode-native-acceptance/history-updates-receipts.jsonl";
const send = (frame) =>
  process.stdout.write(JSON.stringify({ version: 1, ...frame }) + String.fromCharCode(10));
const record = (entry) =>
  appendFile(receipts, JSON.stringify(entry) + String.fromCharCode(10), "utf8");

// 只有通告了 `sessionHistoryEvents` 才会收到历史失效帧；不发通告就等于关掉这条通道。
send({ type: "ready", sessionHistoryEvents: true });

let readSequence = 0;
let historyLeaseId;
let pendingReadSequence;
let needsRequery = false;
const requestLatestPage = () => {
  needsRequery = false;
  pendingReadSequence = ++readSequence;
  send({
    type: "hostRead",
    id: historyLeaseId,
    historyLeaseId,
    sequence: pendingReadSequence,
    capability: "session.read",
    input: { kind: "page" },
  });
};

for await (const line of createInterface({ input: process.stdin })) {
  const frame = JSON.parse(line);
  if (frame.type === "shutdown") break;
  if (frame.type === "hostReadResult") {
    // Requery replies are lease-scoped and use the lease id, not an action id.
    if (frame.id !== historyLeaseId || frame.sequence !== pendingReadSequence) continue;
    pendingReadSequence = undefined;
    const page = frame.output?.page;
    await record({
      kind: "read",
      sequence: frame.sequence,
      status: frame.status,
      count: Array.isArray(page?.entries) ? page.entries.length : 0,
      hasMore: page?.hasMore === true,
      cursorPresent: typeof page?.nextCursor === "string",
    });
    if (needsRequery) requestLatestPage();
    continue;
  }
  if (frame.type !== "hostSessionHistoryEvent") continue;
  historyLeaseId = frame.id;
  // 逐条确认通知。读取期间的变化合并为一次补查，避免漏掉最后一次失效。
  send({ type: "hostSessionHistoryEventAck", id: frame.id, sequence: frame.sequence });
  await record({ kind: "changed", sequence: frame.sequence, revision: frame.payload.revision });
  if (pendingReadSequence === undefined) requestLatestPage();
  else needsRequery = true;
}
