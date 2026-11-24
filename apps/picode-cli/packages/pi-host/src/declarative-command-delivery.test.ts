import assert from "node:assert/strict";
import test from "node:test";
import { CommandBridge } from "./command-bridge.js";
import { FakePiSession } from "./fake-session.js";
import { HostQueue } from "./host-queue.js";

const command = "/native-probe";

test("Pi 在用户命令交付时展开，排队期间的撤权对出队生效", async () => {
  const session = new FakePiSession("native-command");
  const queue = new HostQueue();
  let granted = true;
  let checks = 0;
  const bridge = new CommandBridge(session, queue, undefined, undefined, undefined, async (text) => {
    checks += 1;
    return granted && text === command ? "expanded command" : undefined;
  });
  const input = { clientId: "desktop", text: command };
  await bridge.admitSend({ ...input, commandId: "now", delivery: "startNow", streaming: false });
  assert.deepEqual(session.prompts, ["expanded command"]);
  await bridge.admitSend({ ...input, commandId: "later", delivery: "queue", streaming: true });
  assert.equal(checks, 1);
  assert.equal(queue.snapshot().items[0]?.text, command);
  granted = false;
  session.isStreaming = false;
  assert.equal(await bridge.drainNext(), true);
  assert.deepEqual(session.prompts, ["expanded command", command]);
  assert.equal(checks, 2);
});
