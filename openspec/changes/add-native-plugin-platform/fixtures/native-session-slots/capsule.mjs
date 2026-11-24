import { appendFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

const contributionsByAction = new Map([
  ["record", "section-runner"],
  ["record-body", "capsule-body"],
]);

export async function main() {
  const send = (frame) => process.stdout.write(`${JSON.stringify({ version: 1, ...frame })}\n`);
  send({ type: "ready" });
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    const frame = JSON.parse(line);
    if (frame.type === "shutdown") break;
    if (frame.type !== "call") continue;
    const contributionId = contributionsByAction.get(frame.action);
    if (!contributionId) continue;
    await appendFile(
      "D:/tmp/picode-native-acceptance/capsule-section-receipts.jsonl",
      `${JSON.stringify({ contributionId, action: frame.action })}\n`,
    );
    send({ type: "result", id: frame.id, output: { recorded: true } });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
