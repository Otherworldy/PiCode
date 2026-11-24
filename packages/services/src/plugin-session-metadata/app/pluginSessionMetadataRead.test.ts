import { describe, expect, it } from "vitest";
import { createPluginSessionMetadataBridge } from "./pluginSessionMetadataBridge.js";
import type {
  PluginTaskMetadataCall,
  PluginTaskMetadataListEvent,
  PluginTaskMetadataPage,
} from "../contract.js";
import {
  FIXTURE_WORKSPACE,
  createFakeChanges,
  createFakeOwner,
  createPluginTaskMetadataFakes,
  fixtureMeta,
} from "./fixture.js";

const BINDING = { bindingId: "binding-1" };
const WORKSPACE_TARGET = { ...FIXTURE_WORKSPACE };
const TARGET = { ...FIXTURE_WORKSPACE, sessionId: "task-1" };
const GESTURE = () => true;

function setup(options: { changes?: boolean } = {}) {
  const fakes = createPluginTaskMetadataFakes();
  const owner = createFakeOwner();
  const changes = createFakeChanges();
  const bridge = createPluginSessionMetadataBridge({
    owner: owner.owner,
    tasks: fakes.port,
    ...(options.changes === false ? {} : { changes: changes.port }),
  });
  return { bridge, changes, fakes, owner };
}

function call(overrides: Partial<PluginTaskMetadataCall>): PluginTaskMetadataCall {
  return { action: "session.list", commandId: "cmd-1", target: WORKSPACE_TARGET, ...overrides };
}

/** 让 owner 事件触发的异步重读跑完（真实定时器，不依赖内部实现细节）。 */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 5));
}

function pagedList(total: number) {
  return async (params: { limit?: number }) => {
    const rows = Array.from({ length: total }, (_, index) =>
      fixtureMeta({ taskId: `task-${index}`, title: `标题 ${index}` }),
    );
    const limit = params.limit ?? rows.length;
    return { hasMore: limit < rows.length, items: rows.slice(0, limit), total: rows.length };
  };
}

describe("会话列表分页与过滤", () => {
  it("按 offset + limit 分页，并给出下一页位置", async () => {
    const { bridge, fakes } = setup();
    fakes.handlers.listTaskList = pagedList(120);

    const first = await bridge.run(
      BINDING,
      call({ commandId: "cmd-page-1", input: { limit: 50 } }),
    );
    expect(first.page).toMatchObject({ hasMore: true, offset: 0, total: 120, nextOffset: 50 });
    expect(first.page?.items).toHaveLength(50);
    expect(fakes.calls.listTaskList?.[0]).toEqual({
      kind: "timeline",
      limit: 50,
      sortBy: "updated",
      workspaceScopes: [FIXTURE_WORKSPACE],
    });

    const last = await bridge.run(
      BINDING,
      call({ commandId: "cmd-page-2", input: { limit: 50, offset: 100 } }),
    );
    expect(fakes.calls.listTaskList?.[1]).toMatchObject({ limit: 150 });
    expect(last.page).toMatchObject({ hasMore: false, offset: 100 });
    expect(last.page?.items).toHaveLength(20);
    expect(last.page?.nextOffset).toBeUndefined();
  });

  it("过滤条件随分页透传，不改成客户端筛选", async () => {
    const { bridge, fakes } = setup();
    fakes.handlers.listTaskList = pagedList(10);

    await bridge.run(
      BINDING,
      call({
        commandId: "cmd-page-filter",
        input: { kind: "archived", limit: 5, offset: 5, search: "周报", sortBy: "created" },
      }),
    );

    expect(fakes.calls.listTaskList?.[0]).toMatchObject({
      kind: "archived",
      limit: 10,
      search: "周报",
      sortBy: "created",
      workspaceScopes: [FIXTURE_WORKSPACE],
    });
  });

  it("超过有限扫描或非法 offset 的请求不落到领域", async () => {
    const { bridge, fakes } = setup();

    const beyondScan = await bridge.run(
      BINDING,
      call({ commandId: "cmd-scan", input: { limit: 100, offset: 401 } }),
    );
    const negative = await bridge.run(
      BINDING,
      call({ commandId: "cmd-negative", input: { offset: -1 } }),
    );

    expect(beyondScan).toMatchObject({ code: "invalid-input", status: "rejected" });
    expect(negative).toMatchObject({ code: "invalid-input", status: "rejected" });
    expect(fakes.calls.listTaskList).toBeUndefined();
  });
});

describe("读取与在途写收敛", () => {
  it("读取等到同工作区在途写入提交后才查领域", async () => {
    const { bridge, fakes } = setup();
    const writeGate = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    let committed = false;
    fakes.handlers.setTaskPinned = async () => {
      started.resolve();
      await writeGate.promise;
      committed = true;
      return fixtureMeta({ updatedAt: 99 });
    };
    let readObservedCommitted = false;
    fakes.handlers.listTaskList = async () => {
      readObservedCommitted = committed;
      return { hasMore: false, items: [fixtureMeta()], total: 1 };
    };

    const write = bridge.run(
      BINDING,
      call({
        action: "session.pin",
        commandId: "cmd-write",
        consumeUserGesture: GESTURE,
        input: { pinned: true },
        target: TARGET,
      }),
    );
    await started.promise;
    const read = bridge.run(BINDING, call({ commandId: "cmd-read-after" }));
    await flush();
    // 写入未提交前不查领域：读不会与在途写抢同一份列表。
    expect(fakes.calls.listTaskList).toBeUndefined();
    writeGate.resolve();
    await write;

    const page = await read;
    expect(page.status).toBe("ok");
    expect(fakes.calls.listTaskList).toHaveLength(1);
    expect(readObservedCommitted).toBe(true);
  });
});

describe("列表订阅", () => {
  it("建立订阅时先监听再读第一页，owner 事件后按同一条件重读并交付整页", async () => {
    const { bridge, changes, fakes, owner } = setup();
    const events: PluginTaskMetadataListEvent[] = [];
    const subscription = await bridge.subscribe(
      BINDING,
      call({ commandId: "cmd-sub", input: { kind: "pinned", limit: 10 } }),
      (event) => events.push(event),
    );

    expect(subscription.initialPage).toMatchObject({
      hasMore: false,
      kind: "pinned",
      offset: 0,
      total: 1,
    });
    expect(subscription.closed).toBe(false);
    expect(changes.calls).toEqual([FIXTURE_WORKSPACE]);
    expect(fakes.calls.listTaskList?.[0]).toMatchObject({
      kind: "pinned",
      limit: 10,
      sortBy: "updated",
      workspaceScopes: [FIXTURE_WORKSPACE],
    });
    expect(owner.calls.deliver).toBe(1);

    fakes.handlers.listTaskList = async () => ({
      hasMore: false,
      items: [fixtureMeta({ taskId: "task-9", title: "另一端改名" })],
      total: 1,
    });
    changes.emit();
    await flush();

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      page: { items: [{ sessionId: "task-9", title: "另一端改名" }], kind: "pinned", offset: 0 },
      type: "page",
    });
    expect(fakes.calls.listTaskList?.[1]).toMatchObject({ kind: "pinned", limit: 10 });
    expect(owner.calls.deliver).toBe(2);
    // 交付前后仍各复核一次，与单次读取同一口径。
    expect(owner.calls.reverified).toBe(2);

    subscription.dispose();
    expect(subscription.closed).toBe(true);
    expect(changes.unsubscribed).toBe(1);
    subscription.dispose();
    expect(changes.unsubscribed).toBe(1);
  });

  it("事件突发只合并成一次额外重读，不重叠读取", async () => {
    const { bridge, changes, fakes } = setup();
    const pages: PluginTaskMetadataPage[] = [];
    const subscription = await bridge.subscribe(
      BINDING,
      call({ commandId: "cmd-sub-burst" }),
      (event) => {
        if (event.type === "page") pages.push(event.page);
      },
    );
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let gated = true;
    fakes.handlers.listTaskList = async () => {
      if (gated) {
        gated = false;
        await gate;
      }
      return { hasMore: false, items: [fixtureMeta()], total: 1 };
    };

    changes.emit();
    await flush();
    changes.emit();
    changes.emit();
    // 初始页 + 进行中的一次重读；后续事件只置脏标记，不并发再读。
    expect(fakes.calls.listTaskList).toHaveLength(2);
    release();
    await flush();
    await flush();

    expect(fakes.calls.listTaskList).toHaveLength(3);
    expect(pages).toHaveLength(2);
    subscription.dispose();
  });

  it("第一页在途时的提交触发补读，不会永久停在旧快照", async () => {
    const { bridge, changes, fakes } = setup();
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const latest = Promise.withResolvers<PluginTaskMetadataListEvent>();
    fakes.handlers.listTaskList = async () => {
      started.resolve();
      await gate.promise;
      return { hasMore: false, items: [fixtureMeta({ title: "Before" })], total: 1 };
    };
    const opening = bridge.subscribe(BINDING, call({}), latest.resolve);
    await started.promise;
    fakes.handlers.listTaskList = async () => ({
      hasMore: false,
      items: [fixtureMeta({ title: "After" })],
      total: 1,
    });
    changes.emit();
    gate.resolve();
    const subscription = await opening;
    try {
      expect(subscription.initialPage.items[0]?.title).toBe("Before");
      expect(fakes.calls.listTaskList).toHaveLength(2);
      await expect(latest.promise).resolves.toMatchObject({
        type: "page",
        page: { items: [{ title: "After" }] },
      });
    } finally {
      subscription.dispose();
    }
  });

  it("订阅建立期间读失败会释放变更监听", async () => {
    const { bridge, changes, fakes } = setup();
    fakes.handlers.listTaskList = async () => { throw new Error("index unavailable"); };
    await expect(bridge.subscribe(BINDING, call({}), () => undefined)).rejects.toMatchObject({
      code: "task-service-failed",
    });
    expect(changes.unsubscribed).toBe(1);
  });

  it("退订后不再读取或交付", async () => {
    const { bridge, changes, fakes } = setup();
    const events: PluginTaskMetadataListEvent[] = [];
    const subscription = await bridge.subscribe(
      BINDING,
      call({ commandId: "cmd-sub-dispose" }),
      (event) => events.push(event),
    );
    subscription.dispose();
    changes.emit();
    await flush();

    expect(events).toHaveLength(0);
    expect(fakes.calls.listTaskList).toHaveLength(1);
  });

  it("读动作的订阅不需要用户手势", async () => {
    const { bridge } = setup();
    const subscription = await bridge.subscribe(
      BINDING,
      call({ commandId: "cmd-sub-gesture", consumeUserGesture: () => false }),
      () => undefined,
    );
    expect(subscription.closed).toBe(false);
    subscription.dispose();
  });
});

describe("订阅终止与失效", () => {
  it("撤权或连接失效后订阅终止，不再读取或交付", async () => {
    const { bridge, changes, fakes, owner } = setup();
    const events: PluginTaskMetadataListEvent[] = [];
    const subscription = await bridge.subscribe(
      BINDING,
      call({ commandId: "cmd-sub-revoke" }),
      (event) => events.push(event),
    );
    const revoked = Object.assign(new Error("revoked"), { code: "plugin_authority_revoked" });
    owner.failNext(revoked);

    changes.emit();
    await flush();

    expect(subscription.closed).toBe(true);
    expect(changes.unsubscribed).toBe(1);
    expect(events).toEqual([{ reason: revoked, type: "closed" }]);
    expect(fakes.calls.listTaskList).toHaveLength(1);

    changes.emit();
    await flush();
    expect(events).toHaveLength(1);
    expect(fakes.calls.listTaskList).toHaveLength(1);
  });

  it("重读遇到领域失败只报结构化失败码，订阅保留", async () => {
    const { bridge, changes, fakes } = setup();
    const events: PluginTaskMetadataListEvent[] = [];
    const subscription = await bridge.subscribe(
      BINDING,
      call({ commandId: "cmd-sub-failed" }),
      (event) => events.push(event),
    );
    fakes.handlers.listTaskList = async () => {
      throw new Error("task index 中不存在 task: task-1");
    };

    changes.emit();
    await flush();
    expect(events).toEqual([{ code: "task-service-failed", type: "failed" }]);
    expect(subscription.closed).toBe(false);

    fakes.handlers.listTaskList = async () => ({
      hasMore: false,
      items: [fixtureMeta({ title: "恢复" })],
      total: 1,
    });
    changes.emit();
    await flush();
    expect(events.at(-1)).toMatchObject({ page: { items: [{ title: "恢复" }] }, type: "page" });
    subscription.dispose();
  });

  it("订阅只接受已解析的列表读调用，非法输入不落到领域或变更源", async () => {
    const { bridge, changes, fakes } = setup();

    await expect(
      bridge.subscribe(BINDING, call({ target: TARGET }), () => undefined),
    ).rejects.toMatchObject({ code: "invalid-target" });
    await expect(
      bridge.subscribe(BINDING, call({ action: "session.create" }), () => undefined),
    ).rejects.toMatchObject({ code: "invalid-input" });
    await expect(
      bridge.subscribe(BINDING, call({ action: "session.nope" }), () => undefined),
    ).rejects.toMatchObject({ code: "unknown-action" });
    await expect(
      bridge.subscribe(BINDING, call({ input: { offset: 50 } }), () => undefined),
    ).rejects.toMatchObject({ code: "invalid-input" });
    expect(changes.calls).toHaveLength(0);
    expect(fakes.calls.listTaskList).toBeUndefined();
  });

  it("没有任务索引变更源时订阅明确拒绝", async () => {
    const { bridge } = setup({ changes: false });
    await expect(bridge.subscribe(BINDING, call({}), () => undefined)).rejects.toMatchObject({
      code: "plugin_capability_unsupported",
    });
  });
});
