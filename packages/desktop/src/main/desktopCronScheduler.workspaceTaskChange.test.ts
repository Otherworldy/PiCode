import { beforeEach, describe, expect, it, vi } from "vitest";

const fork = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ utilityProcess: { fork } }));
vi.mock("./desktopRuntimeEnv.js", () => ({
  buildHostProcessEnv: () => ({}),
  schedulerModulePath: "/virtual/scheduler.js",
}));

import { spawnCronScheduler } from "./desktopCronScheduler.js";

interface FakeChild {
  pid: number;
  readonly messages: unknown[];
  send(message: unknown): void;
  postMessage(message: unknown): void;
  on(event: string, listener: (...args: unknown[]) => void): void;
  once(event: string, listener: (...args: unknown[]) => void): void;
  kill(): void;
}

function createFakeChild(): FakeChild {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const messages: unknown[] = [];
  return {
    pid: 42,
    messages,
    send(message) {
      for (const listener of listeners.get("message") ?? []) listener(message);
    },
    postMessage(message) {
      messages.push(message);
    },
    on(event, listener) {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
    },
    once(event, listener) {
      const wrapped = (...args: unknown[]) => {
        const list = (listeners.get(event) ?? []).filter((item) => item !== wrapped);
        listeners.set(event, list);
        listener(...args);
      };
      const list = listeners.get(event) ?? [];
      list.push(wrapped);
      listeners.set(event, list);
    },
    kill() {},
  };
}

function createLogger() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

describe("cron scheduler workspace task change IPC", () => {
  beforeEach(() => {
    fork.mockReset();
  });

  it("forwards a valid scheduler publish once and ignores malformed frames", () => {
    const child = createFakeChild();
    fork.mockReturnValue(child);
    const onWorkspaceTaskChange = vi.fn();
    spawnCronScheduler({
      hostProcessLocalEnv: {},
      logger: createLogger(),
      resolveDispatchHost: () => null,
      onWorkspaceTaskChange,
    });

    child.send({
      type: "workspace-task-change-publish",
      domain: "automations",
      workspaceKey: " identity-alpha ",
    });
    expect(onWorkspaceTaskChange).toHaveBeenCalledTimes(1);
    expect(onWorkspaceTaskChange).toHaveBeenCalledWith({
      domain: "automations",
      workspaceKey: "identity-alpha",
    });

    child.send({
      type: "workspace-task-change-publish",
      domain: "automations",
      workspaceKey: "identity-alpha",
      revision: 7,
    });
    child.send({
      type: "workspace-task-change-publish",
      domain: "todos",
      workspaceKey: "identity-alpha",
    });
    expect(onWorkspaceTaskChange).toHaveBeenCalledTimes(1);
  });

  it("posts a strict deliver frame to the scheduler handle", () => {
    const child = createFakeChild();
    fork.mockReturnValue(child);
    const handle = spawnCronScheduler({
      hostProcessLocalEnv: {},
      logger: createLogger(),
      resolveDispatchHost: () => null,
    });
    child.messages.length = 0;

    handle.publishWorkspaceTaskChange({ domain: "automations", workspaceKey: "/projects/alpha" });

    expect(child.messages).toEqual([
      {
        type: "workspace-task-change-deliver",
        domain: "automations",
        workspaceKey: "/projects/alpha",
      },
    ]);
  });
});
