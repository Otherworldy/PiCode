import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSdkSessionFactory } from "./session-factory.js";
import type { ZCodeModelStreamPort } from "./model-delegate.js";

// 覆盖真实工具等待与 replay：控制事实不能变成调用和结果之间的一条模型消息。
test(
  "durable Goal clear during a tool preserves model ordering and cold context",
  { timeout: 20_000 },
  async () => {
    const root = process.platform === "win32" ? "D:/tmp" : tmpdir();
    await mkdir(root, { recursive: true });
    const dir = await mkdtemp(join(root, "pi-goal-tool-context-"));
    await writeFile(join(dir, "requirements.txt"), "ordinary tool evidence");
    const waiting = Promise.withResolvers<void>();
    const permission = Promise.withResolvers<"allow">();
    const requests: Parameters<ZCodeModelStreamPort["stream"]>[0][] = [];
    const factory = createSdkSessionFactory({
      agentDir: join(dir, "agent"),
      stream: async function* (input) {
        requests.push(input);
        if (requests.length === 1) {
          yield {
            type: "tool_call",
            id: "ordinary-read",
            name: "read",
            arguments: { path: "requirements.txt" },
          };
        } else yield { type: "text", text: "ordinary completed" };
        yield { type: "done" };
      },
    });
    const session = await factory({
      sessionId: "goal-tool-context",
      cwd: dir,
      sessionFile: join(dir, "session.jsonl"),
      loadExtensions: false,
      checkPermission: async () => {
        waiting.resolve();
        return permission.promise;
      },
    });
    const file = session.sessionFile!;
    try {
      await session.goalContext!("Old active Goal");
      await session.prompt("ordinary read");
      await waiting.promise;
      await session.goalContext!("No active Goal");
      assert.equal(session.isStreaming, true);
      const entries = (await readFile(file, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.ok(
        entries.some(
          (e) =>
            e.type === "custom" &&
            e.customType === "goal-state" &&
            e.data.content === "No active Goal",
        ),
      );
      assert.equal(
        entries.filter((e) => e.type === "custom_message" && e.customType === "goal-state").length,
        0,
      );
      permission.resolve("allow");
      await session.waitTurn!();
      assert.equal(requests.length, 2);
      const text = JSON.stringify(requests[1]!.messages);
      assert.match(text, /No active Goal/);
      assert.doesNotMatch(text, /Old active Goal/);
      const toolCalls = new Set<string>();
      for (const message of requests[1]!.messages as any[]) {
        if (toolCalls.size)
          assert.equal(message.role, "toolResult", "control context split a tool pair");
        if (message.role === "toolResult") toolCalls.delete(message.toolCallId);
        if (message.role === "assistant")
          for (const part of message.content ?? []) {
            if (part.type === "toolCall") toolCalls.add(part.id);
          }
      }
      assert.equal(toolCalls.size, 0);
      await session.dispose();
      const reopened = await factory({
        sessionId: "goal-tool-context",
        cwd: dir,
        sessionFile: file,
        loadExtensions: false,
      });
      try {
        await reopened.prompt("ordinary after reopen");
        await reopened.waitTurn!();
        const context = JSON.stringify(requests.at(-1)!.messages);
        assert.match(context, /No active Goal/);
        assert.doesNotMatch(context, /Old active Goal/);
      } finally {
        await reopened.dispose();
      }
    } finally {
      permission.resolve("allow");
      await session.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  },
);
