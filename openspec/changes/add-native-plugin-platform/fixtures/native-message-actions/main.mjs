// 消息操作栏验收用的 runner 入口：本切片不该执行它。
// 一旦执行就写一条回执，验收脚本据此断言"零执行"。
import { appendFile, mkdir } from "node:fs/promises";
import { createInterface } from "node:readline";

const receipt = "D:/tmp/picode-native-acceptance/message-actions-receipts.jsonl";
const send = (frame) =>
  process.stdout.write(JSON.stringify({ version: 1, ...frame }) + String.fromCharCode(10));

send({ type: "ready" });
for await (const line of createInterface({ input: process.stdin })) {
  const frame = JSON.parse(line);
  if (frame.type === "shutdown") break;
  if (frame.type !== "call") continue;
  await mkdir("D:/tmp/picode-native-acceptance", { recursive: true });
  await appendFile(
    receipt,
    JSON.stringify({ actionId: frame.action, status: "executed" }) + String.fromCharCode(10),
  );
  send({ type: "result", id: frame.id, output: { recorded: true } });
}