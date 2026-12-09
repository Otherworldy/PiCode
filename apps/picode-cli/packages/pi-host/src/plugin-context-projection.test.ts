import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSdkSessionFactory } from "./session-factory.js";
import { HostSessionRegistry } from "./session-registry.js";

test(
  "Pi delivers only confirmed snapshots to their own immediate and queued model input; transcript remains unedited",
  { timeout: 25_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "picode-confirmed-context-"));
    const workspacePath = join(root, "work");
    await mkdir(workspacePath);
    const release = Promise.withResolvers<void>(),
      started = Promise.withResolvers<void>(),
      second = Promise.withResolvers<void>(),
      requests: unknown[][] = [];
    const registry = new HostSessionRegistry({
      storageRoot: join(root, "meta"),
      nativeSessionsRoot: join(root, "sessions"),
      loadExtensions: false,
      createSession: createSdkSessionFactory({
        agentDir: join(root, "agent"),
        stream: async function* ({ messages }) {
          requests.push(messages);
          if (requests.length === 1) {
            started.resolve();
            await release.promise;
          } else second.resolve();
          yield { type: "text", text: "answer" };
          yield { type: "done" };
        },
      }),
      readTitleSummarySettings: async () => ({ enabled: false }),
    });
    const hosted = await registry.create({ workspacePath });
    t.after(async () => {
      release.resolve();
      await hosted.dispose();
      await rm(root, { recursive: true, force: true });
    });
    const ref = (content: string) => ({
      format: 1 as const,
      pluginId: "p",
      contributionId: "tickets",
      viewId: "v1",
      target: { scope: "workspace" as const, workspaceKey: workspacePath },
      preview: { id: "ticket", label: "Ticket", version: "1", content },
    });
    await hosted.bridge.admitSend({
      text: "",
      clientId: "test",
      commandId: "A",
      delivery: "startNow",
      streaming: false,
      pluginReferences: [ref("first approved content")],
    });
    await started.promise;
    const queued = await hosted.bridge.admitSend({
      text: "second text",
      clientId: "test",
      commandId: "B",
      delivery: "queue",
      streaming: true,
      pluginReferences: [ref("second approved content")],
    });
    assert.equal(queued.kind, "queued");
    release.resolve();
    await hosted.waitTurn();
    await hosted.bridge.drainNext();
    await second.promise;
    await hosted.waitTurn();
    assert.equal(requests.length, 2);
    const users = (r: unknown[]) =>
      r.filter((m: any) => m.role === "user") as { content: unknown }[];
    assert.equal(users(requests[0]!).length, 1);
    assert.equal(users(requests[1]!).length, 2);
    for (const [i, term] of ["first approved content", "second approved content"].entries()) {
      const content = JSON.stringify(users(requests[1]!)[i]!.content);
      assert.equal(content.split(term).length - 1, 1);
      assert.doesNotMatch(
        content,
        new RegExp(i ? "first approved content" : "second approved content"),
      );
    }
    const entries = (await readFile(hosted.sessionFile, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const originals = entries
      .filter((r) => r.message?.role === "user")
      .map((r) => JSON.stringify(r.message.content));
    assert.equal(originals.length, 2);
    assert.ok(originals.every((c) => !c.includes("approved content")));
    assert.match(originals[1]!, /second text/u);
  },
);
