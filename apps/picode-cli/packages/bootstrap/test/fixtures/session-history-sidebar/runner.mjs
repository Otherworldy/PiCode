import { createInterface } from "node:readline";
const send = (data) => process.stdout.write(JSON.stringify({ version: 1, ...data }) + "\n");
let update = null,
  waiting;
const refreshing = new Set();
const statusReads = new Set();
let statusRevision = 0, statusWait;
send({ type: "ready", sessionHistoryEvents: true, sessionStatusEvents: true });
for await (const line of createInterface({ input: process.stdin })) {
  const f = JSON.parse(line);
  if (f.type === "shutdown") break;
  if (f.type === "hostSessionStatusEvent") {
    if (Object.keys(f.payload).join() !== "revision") throw new Error("Unexpected status data");
    statusRevision = f.payload.revision;
    send({ type: "hostSessionStatusEventAck", id: f.id, sequence: f.sequence });
    if (statusWait) { send({ type: "result", id: statusWait, output: statusRevision }); statusWait = undefined; }
    continue;
  }
  if (f.type === "call" && f.action === "readStatus") {
    statusReads.add(f.id);
    send({ type: "hostRead", id: f.id, sequence: 1, capability: "session.status.read", input: {} });
    continue;
  }
  if (f.type === "hostReadResult" && statusReads.delete(f.id)) {
    send({ type: "result", id: f.id, output: f.status === "ok" ? f.output : f.status });
    continue;
  }
  if (f.type === "call" && f.action === "waitForStatus") {
    if (statusRevision) send({type:"result", id:f.id, output:statusRevision}); else statusWait=f.id;
    continue;
  }
  if (f.type === "call" && f.action === "waitForHistory" && !update?.messages) waiting = f.id;
  else if (f.type === "call" && f.action === "refreshHistory") {
    refreshing.add(f.id);
    send({
      type: "hostRead",
      id: f.id,
      sequence: 1,
      capability: "session.read",
      input: { kind: "page" },
    });
  } else if (f.type === "call") send({ type: "result", id: f.id, output: update });
  if (f.type === "hostSessionHistoryEvent") {
    update = { sequence: f.sequence, payload: f.payload };
    send({ type: "hostSessionHistoryEventAck", id: f.id, sequence: f.sequence });
    send({
      type: "hostRead",
      id: f.id,
      historyLeaseId: f.id,
      sequence: f.sequence,
      capability: "session.read",
      input: { kind: "page" },
    });
  }
  if (f.type === "hostReadResult") {
    const messages = f.status === "ok" ? f.output.page.entries.map((e) => e.text) : f.status;
    if (refreshing.delete(f.id)) {
      send({ type: "result", id: f.id, output: messages });
      continue;
    }
    update.messages = messages;
    if (waiting) {
      send({ type: "result", id: waiting, output: update });
      waiting = undefined;
    }
  }
}
