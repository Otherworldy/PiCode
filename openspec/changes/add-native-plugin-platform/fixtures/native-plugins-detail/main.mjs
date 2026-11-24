// 已安装插件详情验收用的 runner 入口：只记录一次显式执行，不读会话、不连网络、不启动 MCP。
import { appendFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const receiptDir = join(tmpdir(), "picode-native-acceptance");
const receipt = join(receiptDir, "plugins-detail-receipts.jsonl");
const send = (frame) =>
  process.stdout.write(JSON.stringify({ version: 1, ...frame }) + String.fromCharCode(10));

send({ type: "ready" });
for await (const line of createInterface({ input: process.stdin })) {
  const frame = JSON.parse(line);
  if (frame.type === "shutdown") break;
  if (frame.type !== "call") continue;
  await mkdir(receiptDir, { recursive: true });
  await appendFile(
    receipt,
    JSON.stringify({ actionId: frame.action, status: "executed" }) + String.fromCharCode(10),
  );
  send({ type: "result", id: frame.id, output: { recorded: true } });
}
