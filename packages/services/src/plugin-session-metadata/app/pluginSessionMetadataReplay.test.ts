import { describe, expect, it } from "vitest";
import { createPluginSessionMetadataBridge } from "./pluginSessionMetadataBridge.js";
import type { PluginTaskMetadataCall } from "../contract.js";
import {
  FIXTURE_WORKSPACE,
  createFakeOwner,
  createPluginTaskMetadataFakes,
  fixtureMeta,
} from "./fixture.js";

const BINDING = { bindingId: "binding-1" };
const TARGET = { ...FIXTURE_WORKSPACE, sessionId: "task-1" };
const GESTURE = () => true;

function setup() {
  const fakes = createPluginTaskMetadataFakes();
  const owner = createFakeOwner();
  const bridge = createPluginSessionMetadataBridge({ owner: owner.owner, tasks: fakes.port });
  return { bridge, fakes, owner };
}

function call(overrides: Partial<PluginTaskMetadataCall>): PluginTaskMetadataCall {
  return { action: "session.list", commandId: "cmd-1", target: TARGET, ...overrides };
}

describe("回执重放与并发", () => {
  it("不同签发绑定的相同命令 ID 不共享回执", async () => {
    const { bridge, fakes } = setup();
    const request = call({
      action: "session.rename",
      consumeUserGesture: GESTURE,
      input: { title: "A" },
    });
    await bridge.run(BINDING, request);
    const second = await bridge.run(
      { bindingId: "binding-2" },
      { ...request, input: { title: "B" } },
    );
    expect(second.replayed).toBeUndefined();
    expect(second.session?.title).toBe("B");
    expect(fakes.calls.renameTask).toHaveLength(2);
  });
  it("同一 commandId 只执行一次，重放标记 replayed", async () => {
    const { bridge, fakes } = setup();
    const request = call({
      action: "session.pin",
      commandId: "cmd-same",
      consumeUserGesture: GESTURE,
      input: { pinned: true },
    });
    const first = await bridge.run(BINDING, request);
    const second = await bridge.run(BINDING, request);

    expect(fakes.calls.setTaskPinned).toHaveLength(1);
    expect(first.replayed).toBeUndefined();
    expect(second).toMatchObject({ replayed: true, status: "ok" });
  });

  it("并发同 commandId 共享一个在途调用，不新增队列", async () => {
    const { bridge, fakes } = setup();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    fakes.handlers.setTaskPinned = async () => {
      await gate;
      return fixtureMeta();
    };
    const request = call({
      action: "session.pin",
      commandId: "cmd-concurrent",
      consumeUserGesture: GESTURE,
      input: { pinned: true },
    });

    const first = bridge.run(BINDING, request);
    const second = bridge.run(BINDING, request);
    release();
    const [left, right] = await Promise.all([first, second]);

    expect(fakes.calls.setTaskPinned).toHaveLength(1);
    expect(left.status).toBe("ok");
    expect(right).toMatchObject({ replayed: true, status: "ok" });
  });

  it("换 commandId 或换目标都不算同一次动作", async () => {
    const { bridge, fakes } = setup();
    const base = call({
      action: "session.pin",
      commandId: "cmd-key",
      consumeUserGesture: GESTURE,
      input: { pinned: true },
    });
    await bridge.run(BINDING, base);
    await bridge.run(BINDING, { ...base, commandId: "cmd-key-2" });
    await bridge.run(BINDING, { ...base, target: { ...TARGET, sessionId: "task-2" } });
    expect(fakes.calls.setTaskPinned).toHaveLength(3);
  });

  it("失败结果不进回执记忆，允许重试", async () => {
    const { bridge, fakes } = setup();
    let attempt = 0;
    fakes.handlers.setTaskPinned = async () => {
      attempt += 1;
      if (attempt === 1) throw new Error("transient");
      return fixtureMeta();
    };
    const request = call({
      action: "session.pin",
      commandId: "cmd-retry",
      consumeUserGesture: GESTURE,
      input: { pinned: true },
    });
    expect((await bridge.run(BINDING, request)).status).toBe("failed");
    expect((await bridge.run(BINDING, request)).status).toBe("ok");
    expect(fakes.calls.setTaskPinned).toHaveLength(2);
  });

  it("冲突回执同样进记忆，重放不会重复提交删除", async () => {
    const { bridge, fakes } = setup();
    fakes.handlers.deleteArchivedTasks = async (params) => ({
      deletedTaskIds: [],
      failedTaskIds: [],
      skippedTaskIds: params.taskIds,
    });
    const request = call({
      action: "session.deleteArchived",
      commandId: "cmd-conflict",
      consumeUserGesture: GESTURE,
    });
    const first = await bridge.run(BINDING, request);
    const second = await bridge.run(BINDING, request);

    expect(first.status).toBe("conflict");
    expect(second).toMatchObject({ replayed: true, status: "conflict" });
    expect(fakes.calls.deleteArchivedTasks).toHaveLength(1);
    expect(fakes.calls.deleteArchivedTask).toBeUndefined();
  });
});

describe("授权复核", () => {
  it("撤权后重复命令不得读取旧回执", async () => {
    const { bridge, fakes, owner } = setup();
    const request = call({
      action: "session.rename",
      consumeUserGesture: GESTURE,
      input: { title: "x" },
    });
    await expect(bridge.run(BINDING, request)).resolves.toMatchObject({ status: "ok" });
    const revoked = Object.assign(new Error("revoked"), { code: "plugin_authority_revoked" });
    owner.failNext(revoked);
    await expect(bridge.run(BINDING, request)).rejects.toBe(revoked);
    expect(fakes.calls.renameTask).toHaveLength(1);
  });
  it("读动作的复核失败同样原样上抛", async () => {
    const { bridge, fakes, owner } = setup();
    const revoked = Object.assign(new Error("revoked"), { code: "plugin_authority_revoked" });
    owner.failNext(revoked);

    await expect(
      bridge.run(
        BINDING,
        call({ commandId: "cmd-read-revoked", target: { ...FIXTURE_WORKSPACE } }),
      ),
    ).rejects.toBe(revoked);
    expect(fakes.calls.listTaskList).toBeUndefined();
  });

  it("owner 复核失败原样上抛，不改成插件可读回执", async () => {
    const { bridge, fakes, owner } = setup();
    const revoked = Object.assign(new Error("revoked"), { code: "plugin_authority_revoked" });
    owner.failNext(revoked);

    await expect(
      bridge.run(
        BINDING,
        call({
          action: "session.rename",
          commandId: "cmd-revoked",
          consumeUserGesture: GESTURE,
          input: { title: "x" },
        }),
      ),
    ).rejects.toBe(revoked);
    expect(fakes.calls.renameTask).toBeUndefined();
  });

  it("写动作在提交前再复核一次", async () => {
    const { bridge, owner } = setup();
    await bridge.run(
      BINDING,
      call({
        action: "session.pin",
        commandId: "cmd-verify",
        consumeUserGesture: GESTURE,
        input: { pinned: false },
      }),
    );
    // commit：authorize → prepare → authorize → write。
    expect(owner.calls.commit).toBe(1);
    expect(owner.calls.authorize.filter((scope) => scope?.kind === "session")).toHaveLength(2);
  });
});
