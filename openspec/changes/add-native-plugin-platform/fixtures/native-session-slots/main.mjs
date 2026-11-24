import { appendFile } from "node:fs/promises";
import { createInterface } from "node:readline";
const send = (frame) => process.stdout.write(JSON.stringify({ version: 1, ...frame }) + String.fromCharCode(10));
send({ type: "ready" });
for await (const line of createInterface({ input: process.stdin })) {
  const frame = JSON.parse(line);
  if (frame.type === "shutdown") break;
  if (frame.type !== "call" || frame.action !== "record") continue;
  await appendFile("D:/tmp/picode-native-acceptance/session-slots-receipts.jsonl", JSON.stringify({ status: 'ok' }) + String.fromCharCode(10));
  send({ type: "result", id: frame.id, output: { recorded: true } });
}
