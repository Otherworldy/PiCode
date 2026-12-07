import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFileWatcherService } from "../fileWatcher/fileWatcherService.js";
import {
  createWorkspaceChangeObservation,
  type WorkspaceChangeFeed,
} from "../fileWatcher/workspaceChangeObservation.js";
import {
  createPluginWorkspaceChangesPort,
  respondToNativePluginWorkspaceChangesRequest,
  type NativePluginWorkspaceChangesFailureReason,
  type NativePluginWorkspaceChangesPort,
  type NativePluginWorkspaceChangesWorkspace,
} from "./nativePluginWorkspaceChanges.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";

/**
 * 私有 stdio `nativePlugin/workspaceChanges` 的 Host 侧验收（OpenSpec 4.3 的有界变更监听）。
 *
 * 覆盖应答边界：严格帧、受信主 stdio 客户端、工作区 identity/path 精确匹配、停等前后复核、
 * 「有失效就交付一次无路径的 changed / 其余一律不可用且只回答一次」，以及释放、重号与断连后
 * 不出现跨客户端或迟到交付。
 */

const managed: NativePluginWorkspaceChangesWorkspace = {
  workspacePath: "/workspace/project",
  workspaceIdentity: "local:project",
};

function frame(overrides?: {
  step?: "subscribe" | "next" | "release";
  workspace?: Partial<NativePluginWorkspaceChangesWorkspace>;
  subscriptionId?: string;
}): unknown {
  const step = overrides?.step ?? "subscribe";
  const workspace = { ...managed, ...overrides?.workspace };
  return step === "subscribe"
    ? { step, workspace }
    : { step, workspace, subscriptionId: overrides?.subscriptionId ?? "wc-1" };
}

interface HarnessOptions {
  params?: unknown;
  withPort?: boolean;
  port?: NativePluginWorkspaceChangesPort;
  /** 端口返回的应答；`throws` 表示端口失败，`undefined` 表示订阅没有建立。 */
  result?: unknown;
  /** 端口交付前不调用 `authorize`，用于只观察应答方自己的复核。 */
  portAuthorizes?: boolean;
  transportKind?: "stdio" | "websocket" | "memory";
  workspace?: NativePluginWorkspaceChangesWorkspace;
  /** `null` 表示该 client 不是本工作区的 Host 托管主客户端。 */
  managedWorkspace?: NativePluginWorkspaceChangesWorkspace | null;
  withResolver?: boolean;
  respondThrows?: Error;
  /** 第 N 次调用起托管入口消失，用来模拟停等期间换代。 */
  revokeAfter?: number;
}

type Captured = {
  workspace: NativePluginWorkspaceChangesWorkspace;
  instance: object;
  params: unknown;
};

function createHarness(overrides: HarnessOptions = {}) {
  const responses: unknown[] = [];
  const failures: NativePluginWorkspaceChangesFailureReason[] = [];
  const calls: Captured[] = [];
  const releases: object[] = [];
  let authorizeCalls = 0;
  let resolveCalls = 0;
  let requestId = 71;

  const handle = vi.fn(async (call: Captured & { authorize(): void }) => {
    calls.push({ instance: call.instance, params: call.params, workspace: call.workspace });
    if (overrides.portAuthorizes !== false) {
      authorizeCalls += 1;
      call.authorize();
    }
    const result =
      "result" in overrides ? overrides.result : { status: "subscribed", subscriptionId: "wc-1" };
    if (result === "throws") {
      throw new Error(`change listen failed in ${call.workspace.workspacePath}`);
    }
    return result as Awaited<ReturnType<NativePluginWorkspaceChangesPort["handle"]>>;
  });

  const port =
    overrides.port ??
    ({
      handle,
      release(instance: object) {
        releases.push(instance);
      },
    } satisfies NativePluginWorkspaceChangesPort);

  const client = {
    transportKind: overrides.transportKind ?? "stdio",
    async respond(_id: unknown, result: unknown) {
      if (overrides.respondThrows) throw overrides.respondThrows;
      responses.push(result);
    },
  } as unknown as Pick<ZCodeProtocolClient, "respond" | "transportKind">;

  async function dispatch(params: unknown): Promise<void> {
    await respondToNativePluginWorkspaceChangesRequest({
      client,
      requestId: requestId++,
      params,
      workspace: overrides.workspace ?? managed,
      ...(overrides.withResolver === false
        ? {}
        : {
            resolveManagedWorkspace: () => {
              resolveCalls += 1;
              if (overrides.revokeAfter !== undefined && resolveCalls >= overrides.revokeAfter) {
                return undefined;
              }
              return overrides.managedWorkspace === null
                ? undefined
                : (overrides.managedWorkspace ?? managed);
            },
          }),
      ...(overrides.withPort === false ? {} : { port }),
      onFailure: (failure) => failures.push(failure.reason),
    });
  }

  return {
    calls,
    client: client as object,
    dispatch,
    failures,
    handle,
    port,
    releases,
    responses,
    get authorizeCalls() {
      return authorizeCalls;
    },
    get resolveCalls() {
      return resolveCalls;
    },
  };
}

async function run(overrides: HarnessOptions = {}) {
  const harness = createHarness(overrides);
  await harness.dispatch("params" in overrides ? overrides.params : frame());
  return harness;
}

describe("nativePlugin/workspaceChanges", () => {
  it("subscribes the wired workspace over the trusted stdio client", async () => {
    const { calls, failures, responses } = await run();
    // 订阅目标是 Host 侧托管工作区，实例是这次授权的 client 附件。
    expect(calls).toHaveLength(1);
    expect(calls[0]?.workspace).toEqual(managed);
    expect(calls[0]?.params).toEqual({ step: "subscribe", workspace: managed });
    expect(failures).toEqual([]);
    expect(responses).toEqual([{ status: "subscribed", subscriptionId: "wc-1" }]);
  });

  it("delivers one coalesced invalidation without path or file values", async () => {
    const { responses } = await run({
      params: frame({ step: "next" }),
      result: { status: "changed", revision: 4 },
    });
    expect(responses).toEqual([{ status: "changed", revision: 4 }]);
    expect(Object.keys(responses[0] as object)).toEqual(["status", "revision"]);
    expect(JSON.stringify(responses)).not.toContain(managed.workspacePath);
  });

  it("delivers the idle, released and unavailable answers unchanged", async () => {
    for (const result of [{ status: "idle" }, { status: "released" }, { status: "unavailable" }]) {
      const { failures, responses } = await run({ result });
      expect(failures).toEqual([]);
      expect(responses).toEqual([result]);
    }
  });

  it("releases the instance when the port cannot establish a subscription", async () => {
    const { calls, releases, responses } = await run({ result: undefined });
    expect(calls).toHaveLength(1);
    expect(responses).toEqual([{ status: "unavailable" }]);
    // 订阅没有建立（目录不存在、监听失败）：不保留该实例的任何订阅。
    expect(releases).toHaveLength(1);
  });

  it("keeps the subscription when a parked receive is refused as busy", async () => {
    const { releases, responses } = await run({
      params: frame({ step: "next" }),
      result: { status: "unavailable" },
    });
    // busy 只是拒绝这一次接收，订阅仍然有效。
    expect(responses).toEqual([{ status: "unavailable" }]);
    expect(releases).toEqual([]);
  });

  it("never reaches the port for malformed frames and answers unavailable once", async () => {
    for (const params of [
      undefined,
      null,
      [],
      {},
      { step: "subscribe" },
      { step: "watch", workspace: managed },
      { workspace: managed },
      { step: "subscribe", workspace: { ...managed, workspaceKey: "local:project" } },
      { step: "subscribe", workspace: { ...managed, remoteSessionId: "remote-1" } },
      { step: "next", workspace: managed },
      { step: "release", workspace: managed },
      { step: "next", workspace: managed, subscriptionId: "" },
      { step: "subscribe", workspace: { workspacePath: " " } },
      { step: "subscribe", workspace: managed, extra: true },
    ]) {
      const { failures, handle, responses } = await run({ params });
      expect(handle).not.toHaveBeenCalled();
      expect(failures).toEqual(["invalid-params"]);
      expect(responses).toEqual([{ status: "unavailable" }]);
    }
  });

  it("fails closed without a window-Host port and for non-stdio transports", async () => {
    const scopes: HarnessOptions[] = [
      { withPort: false },
      { transportKind: "websocket" },
      { transportKind: "memory" },
    ];
    for (const scope of scopes) {
      const { failures, handle, responses } = await run(scope);
      expect(handle).not.toHaveBeenCalled();
      expect(failures).toEqual(["untrusted-client"]);
      expect(responses).toEqual([{ status: "unavailable" }]);
    }
  });

  it("fails closed for remote workspaces and for clients outside the managed entry", async () => {
    const remoteIdentity = "remote:ssh:example-host:22:dev:/srv/workspace";
    const scopes: HarnessOptions[] = [
      { workspace: { ...managed, remoteSessionId: "remote-session-1" } },
      {
        workspace: { workspaceIdentity: remoteIdentity, workspacePath: managed.workspacePath },
        managedWorkspace: {
          workspaceIdentity: remoteIdentity,
          workspacePath: managed.workspacePath,
        },
        params: frame({ workspace: { workspaceIdentity: remoteIdentity } }),
      },
      { withResolver: false },
      { managedWorkspace: null },
      // 该 client 不是主客户端：托管入口里是另一个工作区的实例。
      {
        managedWorkspace: { workspacePath: "/workspace/other", workspaceIdentity: "local:other" },
      },
    ];
    for (const scope of scopes) {
      const { failures, handle, responses } = await run(scope);
      expect(handle).not.toHaveBeenCalled();
      expect(failures).toEqual(["untrusted-client"]);
      expect(responses).toEqual([{ status: "unavailable" }]);
    }
  });

  it("treats an empty remote session id as the local window Host", async () => {
    const { responses } = await run({ workspace: { ...managed, remoteSessionId: "" } });
    expect(responses).toEqual([{ status: "subscribed", subscriptionId: "wc-1" }]);
  });

  it("rejects frames whose workspace identity or path drifted from the wired entry", async () => {
    const drifted: unknown[] = [
      // 同路径不同身份
      frame({ workspace: { workspaceIdentity: "local:other" } }),
      // 同身份不同路径
      frame({ workspace: { workspacePath: "/workspace/other" } }),
      // 每个 step 都要比对：next 与 release 不能只靠 subscribe 那次通过。
      frame({ step: "next", workspace: { workspaceIdentity: "local:other" } }),
      frame({ step: "release", workspace: { workspacePath: "/workspace/other" } }),
    ];
    for (const params of drifted) {
      const { failures, handle, responses } = await run({ params });
      expect(handle).not.toHaveBeenCalled();
      expect(failures).toEqual(["workspace-mismatch"]);
      expect(responses).toEqual([{ status: "unavailable" }]);
    }
    // 帧多给一个身份而托管工作区没有：同样不匹配，且不能按路径放行。
    const { failures, handle, responses } = await run({
      managedWorkspace: { workspacePath: managed.workspacePath },
      params: { step: "subscribe", workspace: managed },
      workspace: { workspacePath: managed.workspacePath },
    });
    expect(handle).not.toHaveBeenCalled();
    expect(failures).toEqual(["workspace-mismatch"]);
    expect(responses).toEqual([{ status: "unavailable" }]);
  });

  it("answers unavailable when the port fails and releases the instance", async () => {
    const { failures, releases, responses } = await run({ result: "throws" });
    expect(failures).toEqual(["listen-failed"]);
    expect(responses).toEqual([{ status: "unavailable" }]);
    // 端口失败后不留下无人回收的 watcher。
    expect(releases).toHaveLength(1);
    expect(JSON.stringify(responses)).not.toContain(managed.workspacePath);
    expect(JSON.stringify(responses)).not.toContain("change listen failed");
  });

  it("rechecks the binding before delivering a parked invalidation", async () => {
    // 预检查通过（第 1 次），交付前复核时托管入口已经换代（第 2 次）。
    const { authorizeCalls, failures, releases, responses, resolveCalls } = await run({
      params: frame({ step: "next" }),
      result: { status: "changed", revision: 2 },
      portAuthorizes: false,
      revokeAfter: 2,
    });
    expect(authorizeCalls).toBe(0);
    expect(resolveCalls).toBe(2);
    expect(failures).toEqual(["listen-failed"]);
    expect(responses).toEqual([{ status: "unavailable" }]);
    expect(releases).toHaveLength(1);
  });

  it("re-validates the delivered answer and drops over-bound results", async () => {
    const invalidResults: unknown[] = [
      { status: "changed" },
      { status: "changed", revision: 0 },
      { status: "changed", revision: 1, changedPath: "/workspace/project/a.ts" },
      { status: "subscribed" },
      { status: "idle", revision: 1 },
      { status: "unavailable", code: "untrusted-client" },
      { status: "streaming" },
    ];
    for (const result of invalidResults) {
      const { failures, responses } = await run({ result });
      expect(failures).toEqual(["invalid-result"]);
      expect(responses).toEqual([{ status: "unavailable" }]);
    }
  });

  it("sends exactly one response when the transport is already gone", async () => {
    const { failures, responses } = await run({
      respondThrows: new Error("PiCode Protocol client is disposed"),
    });
    expect(failures).toEqual(["respond-failed"]);
    expect(responses).toEqual([]);
  });
});

/** 领域提交信号的替身：只记录按工作区键挂了几份监听，并手动派发一次提交。 */
function createAutomationFeed() {
  const listeners = new Map<string, Set<() => void>>();
  const feed: WorkspaceChangeFeed & {
    emit(workspaceKey: string): void;
    count(workspaceKey: string): number;
  } = {
    onDidChange(workspaceKey, listener) {
      const keyed = listeners.get(workspaceKey) ?? new Set();
      const wrapped = (): void => listener({ revision: 1 });
      keyed.add(wrapped);
      listeners.set(workspaceKey, keyed);
      return () => {
        keyed.delete(wrapped);
        if (keyed.size === 0) listeners.delete(workspaceKey);
      };
    },
    emit(workspaceKey) {
      for (const listener of [...(listeners.get(workspaceKey) ?? [])]) listener();
    },
    count(workspaceKey) {
      return listeners.get(workspaceKey)?.size ?? 0;
    },
  };
  return feed;
}

describe("createPluginWorkspaceChangesPort", () => {
  const temporaryWorkspaces: string[] = [];
  const cleanups: Array<() => void> = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    await Promise.all(
      temporaryWorkspaces.splice(0).map((path) => rm(path, { force: true, recursive: true })),
    );
  });

  async function makeWorkspace(): Promise<string> {
    const workspacePath = await mkdtemp(join(tmpdir(), "plugin-workspace-changes-port-"));
    temporaryWorkspaces.push(workspacePath);
    return workspacePath;
  }

  /** 真实 FileWatcherService + 真实投影 + 真实私有帧：实例就是受信 stdio client。 */
  function wire(workspacePath: string, holdMs = 5_000) {
    const watcher = createFileWatcherService();
    const observation = createWorkspaceChangeObservation({ watcher });
    cleanups.push(() => {
      observation.dispose();
      watcher.disposeAll();
    });
    const harness = createHarness({
      managedWorkspace: { workspacePath },
      port: createPluginWorkspaceChangesPort(observation, { holdMs }),
      workspace: { workspacePath },
    });
    const workspace = { workspacePath };
    return { harness, observation, workspace };
  }

  it("reports a real workspace change as one bounded invalidation", async () => {
    const { harness, observation, workspace } = wire(await makeWorkspace());
    await harness.dispatch({ step: "subscribe", workspace });
    const subscribed = harness.responses[0] as { status: string; subscriptionId: string };
    expect(subscribed.status).toBe("subscribed");
    const subscriptionId = subscribed.subscriptionId;
    expect(subscriptionId).toMatch(/^wc-\d+$/u);
    expect(observation.current(harness.client)?.subscriptionId).toBe(subscriptionId);

    // 停等中的 next：真实写入后交付一次 changed，且不带路径。
    const parked = harness.dispatch({ step: "next", workspace, subscriptionId });
    await new Promise((resolve) => setTimeout(resolve, 50));
    await writeFile(join(workspace.workspacePath, "notes.md"), "one");
    await parked;

    const changed = harness.responses[1] as { status: string; revision: number };
    expect(changed.status).toBe("changed");
    expect(changed.revision).toBeGreaterThanOrEqual(1);
    expect(Object.keys(changed)).toEqual(["status", "revision"]);
    expect(JSON.stringify(harness.responses)).not.toContain("notes.md");
    expect(JSON.stringify(harness.responses)).not.toContain(workspace.workspacePath);

    // 释放后同一个编号只回答 released，不再重建订阅。
    await harness.dispatch({ step: "release", workspace, subscriptionId });
    expect(harness.responses[2]).toEqual({ status: "released" });
    expect(observation.current(harness.client)).toBeUndefined();
    await harness.dispatch({ step: "next", workspace, subscriptionId });
    expect(harness.responses[3]).toEqual({ status: "released" });
  });

  it("allows one parked receive per subscription", async () => {
    const { harness, workspace } = wire(await makeWorkspace());
    await harness.dispatch({ step: "subscribe", workspace });
    const subscriptionId = (harness.responses[0] as { subscriptionId: string }).subscriptionId;

    const parked = harness.dispatch({ step: "next", workspace, subscriptionId });
    await new Promise((resolve) => setTimeout(resolve, 50));
    // 第二次接收不排队：立刻按不可用回答，不动在途那一次。
    await harness.dispatch({ step: "next", workspace, subscriptionId });
    expect(harness.responses[1]).toEqual({ status: "unavailable" });

    await writeFile(join(workspace.workspacePath, "a.ts"), "a");
    await parked;
    expect((harness.responses[2] as { status: string }).status).toBe("changed");
  });

  it("answers idle when nothing changed inside the hold window", async () => {
    const { harness, workspace } = wire(await makeWorkspace(), 40);
    await harness.dispatch({ step: "subscribe", workspace });
    const subscriptionId = (harness.responses[0] as { subscriptionId: string }).subscriptionId;

    await harness.dispatch({ step: "next", workspace, subscriptionId });
    expect(harness.responses[1]).toEqual({ status: "idle" });
  });

  it("does not rebuild a subscription for a foreign or stale id", async () => {
    const { harness, observation, workspace } = wire(await makeWorkspace());
    await harness.dispatch({ step: "subscribe", workspace });
    const subscriptionId = (harness.responses[0] as { subscriptionId: string }).subscriptionId;

    await harness.dispatch({ step: "next", workspace, subscriptionId: "wc-999" });
    expect(harness.responses[1]).toEqual({ status: "released" });
    // 编号不属于本实例：不改动既有订阅，也不新建。
    expect(observation.current(harness.client)?.subscriptionId).toBe(subscriptionId);

    await harness.dispatch({ step: "release", workspace, subscriptionId: "wc-999" });
    expect(harness.responses[2]).toEqual({ status: "released" });
    expect(observation.current(harness.client)?.subscriptionId).toBe(subscriptionId);
  });

  /** 领域提交信号（OpenSpec 4.4）：帧里的 `event` 决定观察哪一份领域失效。 */
  function wireWithFeeds(workspacePath: string, holdMs = 5_000) {
    const watcher = createFileWatcherService();
    const automations = createAutomationFeed();
    const observation = createWorkspaceChangeObservation({
      watcher,
      feeds: () => ({ "workspace.automations.changed": automations }),
    });
    cleanups.push(() => {
      observation.dispose();
      watcher.disposeAll();
    });
    const harness = createHarness({
      managedWorkspace: { workspacePath },
      port: createPluginWorkspaceChangesPort(observation, { holdMs }),
      workspace: { workspacePath },
    });
    return { harness, observation, automations, workspace: { workspacePath } };
  }

  it("routes a typed event to its own feed and keeps events apart", async () => {
    const { harness, observation, automations, workspace } = wireWithFeeds(
      await makeWorkspace(),
      300,
    );
    await harness.dispatch({
      step: "subscribe",
      workspace,
      event: "workspace.automations.changed",
    });
    const subscribed = harness.responses[0] as { status: string; subscriptionId: string };
    expect(subscribed.status).toBe("subscribed");
    const subscriptionId = subscribed.subscriptionId;
    expect(
      observation.current(harness.client, "workspace.automations.changed")?.subscriptionId,
    ).toBe(subscriptionId);
    // 事件是各自的订阅：自动化订阅不会顺带打开文件监听。
    expect(observation.current(harness.client, "workspace.changed")).toBeUndefined();
    expect(automations.count(workspace.workspacePath)).toBe(1);

    const parked = harness.dispatch({
      step: "next",
      workspace,
      subscriptionId,
      event: "workspace.automations.changed",
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    automations.emit(workspace.workspacePath);
    await parked;

    const changed = harness.responses[1] as { status: string; revision: number };
    expect(changed).toEqual({ status: "changed", revision: 1 });

    // 别的键的提交不投递给这份订阅。
    automations.emit("/workspace/other");
    await harness.dispatch({
      step: "next",
      workspace,
      subscriptionId,
      event: "workspace.automations.changed",
    });
    expect(harness.responses[2]).toEqual({ status: "idle" });
  });

  it("rejects the retired Todo event on every step without disturbing automation", async () => {
    const { harness, observation, workspace } = wireWithFeeds(await makeWorkspace());
    await harness.dispatch({
      step: "subscribe",
      workspace,
      event: "workspace.automations.changed",
    });
    const automationSubscription = observation.current(
      harness.client,
      "workspace.automations.changed",
    );
    expect(automationSubscription).toBeDefined();
    // 即使自动化订阅已存在，旧事件也不建立、接收或释放订阅。
    for (const step of ["subscribe", "next", "release"] as const) {
      await harness.dispatch({
        step,
        workspace,
        event: "workspace.todos.changed",
        ...(step === "subscribe" ? {} : { subscriptionId: "wc-1" }),
      });
    }
    expect(harness.responses.slice(1)).toEqual([
      { status: "unavailable" },
      { status: "unavailable" },
      { status: "unavailable" },
    ]);
    expect(observation.current(harness.client, "workspace.automations.changed")).toBe(
      automationSubscription,
    );
  });

  it("stops delivering once the client binding is gone", async () => {
    const { harness, observation, workspace } = wire(await makeWorkspace());
    await harness.dispatch({ step: "subscribe", workspace });
    const subscriptionId = (harness.responses[0] as { subscriptionId: string }).subscriptionId;

    // 端口层释放（stdio client 关闭时 `wireClient` 的 disposables 走的就是这一步）。
    harness.port.release(harness.client);
    expect(observation.current(harness.client)).toBeUndefined();
    await harness.dispatch({ step: "next", workspace, subscriptionId });
    expect(harness.responses[1]).toEqual({ status: "released" });
  });
});
