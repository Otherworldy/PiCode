import { appendFile, realpath } from "node:fs/promises";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const domain = __DOMAIN__;
const receiptPath = __RECEIPTS_PATH__;
const send = (frame) => process.stdout.write(`${JSON.stringify({ version: 1, ...frame })}\n`);
const record = (kind, fields) => appendFile(receiptPath, `${JSON.stringify({ domain, kind, ...fields })}\n`);

export async function main() {
  const input = createInterface({ input: process.stdin });
  let revision;
  const pending = new Set();
  send({ type: "ready", hostWorkspaceChangesEvents: true });
  for await (const line of input) {
    const frame = JSON.parse(line);
    if (frame.type === "shutdown") {
      input.close();
      return;
    }
    if (frame.type === "hostWorkspaceChangesEvent") {
      const next = frame.payload?.revision;
      const valid = Number.isSafeInteger(next) && next >= 0 && Object.keys(frame.payload).length === 1;
      await record("changed", { valid, increasing: valid && (revision === undefined || next > revision) });
      if (valid) revision = next;
      send({ type: "hostWorkspaceChangesEventAck", id: frame.id, sequence: frame.sequence });
    } else if (frame.type === "call" && frame.action === domain && frame.hostRead) {
      pending.add(frame.id);
      send({ type: "hostRead", id: frame.id, sequence: 1, capability: `workspace.${domain}.read`, input: { view: "list" } });
    } else if (frame.type === "hostReadResult" && pending.delete(frame.id)) {
      const items = frame.output?.view?.items;
      const valid = frame.status === "ok" && frame.output?.status === "available" && Array.isArray(items);
      await record("read", { valid, count: valid ? items.length : 0 });
      if (valid) send({ type: "result", id: frame.id });
      else send({ type: "error", id: frame.id, code: "projection-invalid", message: "Projection invalid" });
    }
  }
}

const entry = process.argv[1];
if (entry?.endsWith(".mjs") && await realpath(entry) === await realpath(fileURLToPath(import.meta.url))) {
  await main();
}
