import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSdkSessionFactory } from "./session-factory.js";
import type { ZCodeModelStreamPort } from "./model-delegate.js";

// 只读兼容：Goal 已移除，旧会话 JSONL 里的 goal-state 隐藏上下文不能再投影给模型。
test("legacy goal-state hidden context stays out of the model projection", { timeout: 20_000 }, async () => {
  const root = process.platform === "win32" ? "D:/tmp" : tmpdir();
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, "pi-legacy-hidden-"));
  const file = join(dir, "session.jsonl");
  const header =
    '{"type":"session","version":3,"id":"legacy-hidden","timestamp":"2026-01-02T03:04:05.000Z","cwd":"' +
    JSON.stringify(dir).slice(1, -1) +
    '"}';
  const legacyGoalState =
    '{"type":"custom_message","id":"g1","parentId":null,"timestamp":"2026-01-02T03:04:06.000Z","customType":"goal-state","content":"Old active Goal","display":false}';
  const ordinaryCustomMessage =
    '{"type":"custom_message","id":"c1","parentId":"g1","timestamp":"2026-01-02T03:04:06.500Z","customType":"plugin-note","content":"Keep ordinary custom context","display":false}';
  const userMessage =
    '{"type":"message","id":"u1","parentId":"c1","timestamp":"2026-01-02T03:04:07.000Z","message":{"role":"user","content":[{"type":"text","text":"hello"}]}}';
  await writeFile(file, [header, legacyGoalState, ordinaryCustomMessage, userMessage].join("\n"));
  const requests: Parameters<ZCodeModelStreamPort["stream"]>[0][] = [];
  const factory = createSdkSessionFactory({
    agentDir: join(dir, "agent"),
    stream: async function* (input) {
      requests.push(input);
      yield { type: "text", text: "ok" };
      yield { type: "done" };
    },
  });
  const session = await factory({
    sessionId: "legacy-hidden",
    cwd: dir,
    sessionFile: file,
    loadExtensions: false,
  });
  try {
    await session.prompt("hello again");
    await session.waitTurn!();
    const context = JSON.stringify(requests.at(-1)?.messages ?? []);
    assert.match(context, /hello again/);
    assert.match(context, /Keep ordinary custom context/);
    assert.doesNotMatch(context, /Old active Goal/);
  } finally {
    await session.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
