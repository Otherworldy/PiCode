import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { readPiJsonl } from "./jsonl-history.js";
import { createSdkSessionFactory } from "./session-factory.js";

async function fixture(t: TestContext, texts: string[]) {
  const root = process.platform === "win32" ? "D:/tmp" : tmpdir();
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, "picode-branch-selection-"));
  const manager = SessionManager.create(dir, dir);
  const ids = texts.map((content) =>
    manager.appendMessage({ role: "user", content, timestamp: 1 }),
  );
  const sessionFile = manager.getSessionFile()!;
  const session = await createSdkSessionFactory({ agentDir: join(dir, "agent") })({
    cwd: dir,
    sessionId: manager.getSessionId(),
    sessionFile,
    loadExtensions: false,
  });
  t.after(async () => {
    await session.dispose();
    await rm(dir, { recursive: true, force: true });
  });
  return { ids, session, sessionFile };
}

function diskUsers(content: string) {
  return readPiJsonl(content).events.flatMap((event) =>
    event.type === "message_start" && event.message.role === "user" ? [event.message.content] : [],
  );
}

test("a real Pi navigation persists the earlier branch before another turn", async (t) => {
  const { ids, session, sessionFile } = await fixture(t, ["keep", "go back to", "abandon"]);
  const result = await session.navigateTree!(ids[1]!);
  assert.equal(result?.cancelled, false);
  assert.deepEqual(diskUsers(await readFile(sessionFile, "utf8")), ["keep"]);
  assert.deepEqual(
    SessionManager.open(sessionFile)
      .buildSessionContext()
      .messages.map((item) => item.role),
    ["user"],
  );
});

test("the only user entry is not resurrected after persisting a return to the root", async (t) => {
  const { ids, session, sessionFile } = await fixture(t, ["abandon"]);
  await session.navigateTree!(ids[0]!);
  const written = await readFile(sessionFile, "utf8");
  assert.deepEqual(diskUsers(written), []);
  assert.deepEqual(SessionManager.open(sessionFile).buildSessionContext().messages, []);
  await session.navigateTree!(ids[0]!);
  assert.equal(await readFile(sessionFile, "utf8"), written);
});

test("failed branch persistence keeps the original live selection", async (t) => {
  const { ids, session, sessionFile } = await fixture(t, ["keep", "abandon"]);
  const originalLeaf = session.readTree!().find((node) => node.leaf)?.id;
  assert.ok(originalLeaf);
  const backup = `${sessionFile}.backup`;
  await rename(sessionFile, backup);
  await mkdir(sessionFile);
  try {
    await assert.rejects(session.navigateTree!(ids[1]!));
    assert.equal(session.readTree!().find((node) => node.leaf)?.id, originalLeaf);
  } finally {
    await rm(sessionFile, { recursive: true, force: true });
    await rename(backup, sessionFile);
  }
  assert.deepEqual(diskUsers(await readFile(sessionFile, "utf8")), ["keep", "abandon"]);
});
