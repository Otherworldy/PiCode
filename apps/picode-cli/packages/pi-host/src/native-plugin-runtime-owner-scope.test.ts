import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { FakePiSession } from "./fake-session.js";
import { HostSessionRegistry } from "./session-registry.js";

interface ScopeCall {
  sessionId: string;
  workspaceKey: string;
  workspacePath: string;
  reason: "open" | "reload";
}

/**
 * 原生插件运行时 owner 的会话生命周期接线：pi-host 只在真实会话打开/重载/关闭时
 * 通知 owner，作用域 key 由 Host 从会话身份派生（不是 Renderer 载荷）。
 */
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "picode-native-plugin-scope-"));
  const pi = Object.assign(new FakePiSession("native-plugin-scope"), {
    isIdle: true,
    reloadCalls: 0,
    async reloadResources() {
      this.reloadCalls++;
    },
  });
  const opened: ScopeCall[] = [];
  const closed: ScopeCall[] = [];
  const registry = new HostSessionRegistry({
    storageRoot: join(root, "meta"),
    nativeSessionsRoot: join(root, "sessions"),
    createSession: async () => pi,
    capabilities: {
      listSubagents: async () => [],
      nativePluginRuntimeOwner: {
        openSessionScope: (input) => {
          opened.push(input);
          return () => {
            closed.push(input);
          };
        },
      },
    },
  });
  const hosted = await registry.create({ sessionId: pi.sessionId, workspacePath: root });
  return {
    closed,
    hosted,
    opened,
    root,
    workspacePath: resolve(root),
    async close() {
      await hosted.dispose();
      await rm(root, { force: true, recursive: true });
    },
  };
}

test("opening a real session claims the owner scope with Host-derived keys", async () => {
  const f = await fixture();
  try {
    assert.deepEqual(f.opened, [
      {
        reason: "open",
        sessionId: f.hosted.sessionId,
        workspaceKey: f.workspacePath,
        workspacePath: f.workspacePath,
      },
    ]);
    assert.deepEqual(f.closed, []);
  } finally {
    await f.close();
  }
});

test("resource reload renews the scope generation and close releases it", async () => {
  const f = await fixture();
  try {
    await f.hosted.reloadResources();
    assert.deepEqual(
      f.opened.map((call) => call.reason),
      ["open", "reload"],
    );
    assert.equal(f.opened[1]?.sessionId, f.hosted.sessionId);
    // 重载不换会话身份：作用域 key 与打开时一致，只有租约代次前进。
    assert.equal(f.opened[1]?.workspaceKey, f.opened[0]?.workspaceKey);

    assert.deepEqual(
      f.closed.map((call) => call.reason),
      ["open"],
    );
    await f.hosted.dispose();
    assert.deepEqual(
      f.closed.map((call) => call.reason),
      ["open", "reload"],
    );
    assert.ok(f.closed.every((call) => call.sessionId === f.hosted.sessionId));
  } finally {
    await f.close();
  }
});

test("reload rejected by guard does not renew the owner scope", async () => {
  const f = await fixture();
  try {
    f.hosted.queue.enqueue(
      f.hosted.queue.createItem({
        sourceCommandId: "q",
        clientId: "test",
        text: "queued",
        admitted: "queue",
      }),
    );
    await assert.rejects(f.hosted.reloadResources(), { reasonCode: "guard.sessionReloadBusy" });
    assert.deepEqual(
      f.opened.map((call) => call.reason),
      ["open"],
    );
  } finally {
    await f.close();
  }
});
