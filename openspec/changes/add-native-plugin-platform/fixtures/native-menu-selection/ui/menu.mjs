import { appendFile, realpath } from "node:fs/promises";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const send = (frame) => process.stdout.write(JSON.stringify({ version: 1, ...frame }) + "\n");

export async function main() {
  send({ type: "ready" });
  for await (const line of createInterface({ input: process.stdin })) {
    const frame = JSON.parse(line);
    if (frame.type === "shutdown") return;
    if (frame.type === "call" && frame.action === "snapshot" && frame.hostRead === true) {
      send({ type: "hostRead", id: frame.id, sequence: 1, capability: "projects.read", input: {} });
    } else if (frame.type === "hostReadResult") {
      const projects = frame.output?.projects;
      const valid = frame.status === "ok" && Array.isArray(projects) && projects.length > 0 &&
        projects.every((project) => Object.keys(project).sort().join(",") === "kind,memberId");
      await appendFile("D:/tmp/picode-native-acceptance/project-menu-product.jsonl", JSON.stringify({ valid }) + "\n");
      send(valid ? { type: "result", id: frame.id } : { type: "error", id: frame.id, code: "invalid-view", message: "Unexpected project projection" });
    }
  }
}

const entry = process.argv[1];
if (entry?.endsWith(".mjs") && await realpath(entry) === await realpath(fileURLToPath(import.meta.url))) await main();
