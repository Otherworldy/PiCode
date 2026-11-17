import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSdkSessionFactory } from "./session-factory.js";
import type { PiHostEvent } from "./types.js";

test(
  "factory Stop holds a background child result until the next explicit parent prompt",
  { timeout: 20_000 },
  async (t) => {
    const root = process.platform === "win32" ? "D:/tmp" : tmpdir();
    await mkdir(root, { recursive: true });
    const dir = await mkdtemp(join(root, "picode-background-stop-"));
    const childEntered = Promise.withResolvers<void>();
    const childRelease = Promise.withResolvers<void>();
    const parentEntered = Promise.withResolvers<void>();
    const delivered = Promise.withResolvers<void>();
    let parentRequests = 0;
    const contexts: unknown[][] = [];
    const session = await createSdkSessionFactory({
      agentDir: join(dir, "agent"),
      capabilities: {
        listSubagents: async () => [
          { name: "scout", description: "test child", systemPrompt: "Answer the task", tools: [] },
        ],
      },
      stream: async function* ({ messages, signal }) {
        if (!JSON.stringify(messages).includes("PARENT_TASK")) {
          childEntered.resolve();
          await childRelease.promise;
          yield { type: "text", text: "CHILD_FINDINGS" };
        } else {
          contexts.push(messages);
          parentRequests++;
          if (parentRequests === 1) {
            yield {
              type: "tool_call",
              id: "child-call",
              name: "picode_subagent",
              arguments: { agent: "scout", task: "CHILD_TASK", run_in_background: true },
            };
          } else if (parentRequests === 2) {
            parentEntered.resolve();
            await new Promise<void>((resolve) => {
              if (signal?.aborted) resolve();
              else signal?.addEventListener("abort", () => resolve(), { once: true });
            });
          } else {
            yield { type: "text", text: "parent continued" };
          }
        }
        yield { type: "done" };
      },
    })({
      sessionId: "background-stop",
      cwd: dir,
      sessionFile: join(dir, "session.jsonl"),
      loadExtensions: false,
    });
    const events: PiHostEvent[] = [];
    session.subscribe((event) => {
      events.push(event);
      if (
        event.type === "message_end" &&
        event.message.role === "custom" &&
        event.message.customType === "picode_subagent_result"
      )
        delivered.resolve();
    });
    t.after(async () => {
      childRelease.resolve();
      await session.dispose();
      await rm(dir, { recursive: true, force: true });
    });
    await session.prompt("PARENT_TASK");
    await Promise.all([childEntered.promise, parentEntered.promise]);
    await session.abort();
    await session.waitTurn?.();
    childRelease.resolve();
    await delivered.promise;
    assert.equal(parentRequests, 2, "a child completion must not undo Stop");
    assert.equal(session.isStreaming, false);
    assert.match(await readFile(session.sessionFile, "utf8"), /CHILD_FINDINGS/);
    assert.equal(events.filter((event) => event.type === "agent_start").length, 1);
    await session.prompt("Continue PARENT_TASK with those findings");
    await session.waitTurn?.();
    assert.equal(parentRequests, 3);
    assert.match(JSON.stringify(contexts.at(-1)), /CHILD_FINDINGS/);
    assert.equal(events.filter((event) => event.type === "agent_start").length, 2);
  },
);

for (const companion of ["read", "picode_subagent"] as const) {
  test(
    `foreground batch with ${companion} returns only the original tool results`,
    { timeout: 20_000 },
    async (t) => {
      const root = process.platform === "win32" ? "D:/tmp" : tmpdir();
      await mkdir(root, { recursive: true });
      const dir = await mkdtemp(join(root, "picode-foreground-batch-"));
      await writeFile(join(dir, "hello.txt"), "local tool output");
      const childEntered = Promise.withResolvers<void>();
      const childRelease = Promise.withResolvers<void>();
      const companionReady = Promise.withResolvers<void>();
      let children = 0;
      const contexts: unknown[][] = [];
      const session = await createSdkSessionFactory({
        agentDir: join(dir, "agent"),
        capabilities: {
          listSubagents: async () => [
            {
              name: "scout",
              description: "test child",
              systemPrompt: "Answer the task",
              tools: [],
            },
          ],
        },
        stream: async function* ({ messages }) {
          if (!JSON.stringify(messages).includes("PARENT_TASK")) {
            childEntered.resolve();
            if (++children === 2) companionReady.resolve();
            await childRelease.promise;
            yield { type: "text", text: "CHILD_FINDINGS" };
          } else {
            contexts.push(messages);
            if (contexts.length === 1) {
              yield {
                type: "tool_call",
                id: "child-call",
                name: "picode_subagent",
                arguments: { agent: "scout", task: "CHILD_TASK" },
              };
              yield {
                type: "tool_call",
                id: "local-call",
                name: companion,
                arguments:
                  companion === "read"
                    ? { path: "hello.txt" }
                    : { agent: "scout", task: "OTHER_CHILD_TASK" },
              };
            } else {
              yield { type: "text", text: "parent used both results" };
            }
          }
          yield { type: "done" };
        },
      })({
        sessionId: "foreground-batch",
        cwd: dir,
        sessionFile: join(dir, "session.jsonl"),
        loadExtensions: false,
      });
      const events: PiHostEvent[] = [];
      session.subscribe((event) => {
        events.push(event);
        if (event.type === "tool_execution_end" && event.toolCallId === "local-call")
          companionReady.resolve();
      });
      t.after(async () => {
        childRelease.resolve();
        await session.dispose();
        await rm(dir, { recursive: true, force: true });
      });
      await session.prompt("PARENT_TASK");
      await Promise.all([childEntered.promise, companionReady.promise]);
      assert.equal(contexts.length, 1, "the companion must run while the first child is pending");
      childRelease.resolve();
      await session.waitTurn?.();
      assert.equal(contexts.length, 2);
      const results = events.flatMap((event) =>
        event.type === "message_end" && event.message.role === "toolResult" ? [event.message] : [],
      );
      assert.deepEqual(
        results.map((message) => message.toolCallId),
        ["child-call", "local-call"],
      );
      assert.match(JSON.stringify(results[0]), /CHILD_FINDINGS/);
      assert.match(
        JSON.stringify(results[1]),
        companion === "read" ? /local tool output/ : /CHILD_FINDINGS/,
      );
      assert.ok(
        !events.some(
          (event) =>
            event.type === "message_start" &&
            event.message.role === "custom" &&
            event.message.customType === "picode_subagent_result",
        ),
      );
      assert.equal(events.filter((event) => event.type === "agent_start").length, 1);
    },
  );
}
