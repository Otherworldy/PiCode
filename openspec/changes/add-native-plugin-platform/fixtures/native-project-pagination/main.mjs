import { appendFile, realpath } from "node:fs/promises";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const send = (frame) => process.stdout.write(JSON.stringify({ version: 1, ...frame }) + "\n");
const receiptPath = "D:/tmp/picode-native-acceptance/project-pagination-product.jsonl";
const memberIsPublic = (member) => Object.keys(member).sort().join(",") === "kind,memberId" &&
  typeof member.memberId === "string" && ["local", "remote"].includes(member.kind);

export async function main() {
  let lastRevision;
  let expectedMembers;
  let pending;
  send({ type: "ready", hostWorkspaceChangesEvents: true });
  for await (const line of createInterface({ input: process.stdin })) {
    const frame = JSON.parse(line);
    if (frame.type === "shutdown") return;
    if (frame.type === "hostWorkspaceChangesEvent") {
      send({ type: "hostWorkspaceChangesEventAck", id: frame.id, sequence: frame.sequence });
      continue;
    }
    if (frame.type === "cancel" && pending?.id === frame.id) pending = undefined;
    if (frame.type === "call" && frame.hostRead === true) {
      pending = { id: frame.id, sequence: 0, mode: frame.action };
      if (frame.action === "stale" && lastRevision !== undefined) {
        read("projects.list", { revision: lastRevision, offset: 0, limit: 1 });
      } else if (frame.action === "paginate" && lastRevision !== undefined) {
        read("projects.list", { revision: lastRevision, offset: 0, limit: 1 });
      } else if (frame.action === "snapshot") {
        read("projects.read", {});
      } else {
        await finish(false);
      }
    }
    if (frame.type !== "hostReadResult" || pending?.id !== frame.id || pending.sequence !== frame.sequence) continue;
    if (frame.status !== "ok") {
      await finish(false);
      continue;
    }
    const value = frame.output;
    if (pending.mode === "stale") {
      await finish(value?.status === "failed" && value.code === "revision_conflict" && !Object.hasOwn(value, "view"));
      continue;
    }
    if (pending.mode === "snapshot") {
      if (!Number.isSafeInteger(value?.revision) || !Array.isArray(value.projects) || value.projects.length < 2 ||
        !value.projects.every(memberIsPublic)) {
        await finish(false);
        continue;
      }
      lastRevision = value.revision;
      expectedMembers = value.projects.slice(0, 2).map((member) => member.memberId);
      await finish(true);
      continue;
    }
    const page = value?.view;
    const offset = pending.sequence - 1;
    const valid = value?.status === "page" && page.revision === lastRevision && page.offset === offset &&
      page.projects.length === 1 && page.projects.every(memberIsPublic) &&
      page.projects[0].memberId === expectedMembers[offset];
    if (valid && offset === 0 && page.hasMore && page.nextOffset === 1) {
      read("projects.list", { revision: lastRevision, offset: page.nextOffset, limit: 1 });
    } else {
      await finish(valid && offset === 1);
    }
  }

  function read(capability, input) {
    send({ type: "hostRead", id: pending.id, sequence: ++pending.sequence, capability, input });
  }

  async function finish(valid) {
    const { id, mode, sequence } = pending;
    pending = undefined;
    await appendFile(receiptPath, JSON.stringify({ mode, valid, reads: sequence }) + "\n");
    send(valid ? { type: "result", id } : { type: "error", id, code: "invalid-page", message: "Project page check failed" });
  }
}

const entry = process.argv[1];
if (entry?.endsWith(".mjs") && await realpath(entry) === await realpath(fileURLToPath(import.meta.url))) await main();
