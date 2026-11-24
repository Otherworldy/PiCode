import { appendFile } from "node:fs/promises";
import { createInterface } from "node:readline";

const receipts = __RECEIPTS_PATH__;
const marker = "picode-private-storage-fixture";
const send = (frame) => process.stdout.write(`${JSON.stringify({ version: 1, ...frame })}\n`);
const input = createInterface({ input: process.stdin });
const pending = new Map();

send({ type: "ready" });
for await (const line of input) {
  const frame = JSON.parse(line);
  if (frame.type === "shutdown") {
    input.close();
    break;
  }
  if (frame.type === "call") {
    if (frame.action === "write" && frame.hostWrite) {
      pending.set(frame.id, "write");
      send({ type: "hostWrite", id: frame.id, sequence: 1, capability: "plugin.settings.write", input: { set: { marker } } });
    } else if (frame.action === "read" && frame.hostRead) {
      pending.set(frame.id, "read");
      send({ type: "hostRead", id: frame.id, sequence: 1, capability: "plugin.settings.read", input: {} });
    } else {
      send({ type: "error", id: frame.id, code: "storage-port-unavailable", message: "Storage port unavailable" });
    }
    continue;
  }
  const action = pending.get(frame.id);
  if (frame.sequence !== 1 ||
      (action === "read" && frame.type !== "hostReadResult") ||
      (action === "write" && frame.type !== "hostWriteResult") || !action) continue;
  pending.delete(frame.id);
  const matches = action === "read" && frame.output?.values?.marker === marker;
  await appendFile(receipts, `${JSON.stringify({ action, status: frame.status, matches })}\n`);
  if (frame.status === "ok") {
    send({ type: "result", id: frame.id });
  } else {
    send({ type: "error", id: frame.id, code: "storage-unavailable", message: "Storage unavailable" });
  }
}
