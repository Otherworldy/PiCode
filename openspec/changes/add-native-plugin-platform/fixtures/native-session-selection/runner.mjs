import { existsSync, realpathSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const expected = "PiCode selection fixture amber 7319";
const defaultReceiptPath = "D:/tmp/picode-native-acceptance/navigation/selection-receipt.json";
const send = (frame) => process.stdout.write(`${JSON.stringify({ ...frame, version: 1 })}\n`);

export async function main(receiptPath = defaultReceiptPath) {
  const pending = new Set();
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });

  async function finish(id, status, output) {
    const kind = output?.kind === "selection" && Array.isArray(output.selections)
      ? "selection"
      : output?.kind === "empty" ? "empty" : null;
    const selections = kind === "selection" ? output.selections : [];
    const receipt = {
      status,
      kind,
      count: selections.length,
      roleMatch: selections.length === 1 && selections[0]?.role === "assistant",
      textMatches: selections.length === 1 && selections[0]?.text === expected,
    };
    try {
      await writeFile(receiptPath, `${JSON.stringify(receipt)}\n`, "utf8");
      send({ type: "result", id });
    } catch {
      send({ type: "error", id, code: "receipt_write_failed", message: "Could not save fixture receipt" });
    }
  }

  send({ type: "ready" });
  for await (const line of lines) {
    const frame = JSON.parse(line);
    if (frame.version !== 1) continue;
    if (frame.type === "shutdown") break;
    if (frame.type === "cancel") pending.delete(frame.id);
    if (frame.type === "call" && frame.action === "check-selection") {
      if (frame.hostRead !== true) {
        await finish(frame.id, "unavailable");
        continue;
      }
      pending.add(frame.id);
      send({ type: "hostRead", id: frame.id, sequence: 1, capability: "session.selection.read", input: {} });
    }
    if (frame.type === "hostReadResult" && frame.sequence === 1 && pending.delete(frame.id)) {
      const status = frame.status === "ok" || frame.status === "denied" ? frame.status : "unavailable";
      await finish(frame.id, status, status === "ok" ? frame.output : undefined);
    }
  }
}

const entry = process.argv[1];
if (entry && existsSync(entry) && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))) {
  await main();
}
