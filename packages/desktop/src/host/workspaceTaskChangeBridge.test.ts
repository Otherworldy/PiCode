import { describe, expect, it, vi } from "vitest";
import { HostResponseTypes } from "@picode/shared";
import { createWorkspaceTaskChangeHostBridge } from "./workspaceTaskChangeBridge.js";

const ALPHA = "/projects/alpha";

function createParentPort() {
  const messages: unknown[] = [];
  return {
    messages,
    postMessage(message: unknown) {
      messages.push(message);
    },
  };
}

describe("workspace task change host bridge", () => {
  it("publishes one narrow frame per local domain commit", () => {
    const parentPort = createParentPort();
    const bridge = createWorkspaceTaskChangeHostBridge({ parentPort });

    bridge.domains.todoSource.emit(ALPHA);
    bridge.domains.automationSource.emit(`  ${ALPHA}  `);

    expect(parentPort.messages).toEqual([
      {
        type: HostResponseTypes.WorkspaceTaskChangePublish,
        domain: "todos",
        workspaceKey: ALPHA,
      },
      {
        type: HostResponseTypes.WorkspaceTaskChangePublish,
        domain: "automations",
        workspaceKey: ALPHA,
      },
    ]);
  });

  it("delivers a remote frame into the matching hub without publishing it back", () => {
    const parentPort = createParentPort();
    const bridge = createWorkspaceTaskChangeHostBridge({ parentPort });
    const todos: number[] = [];
    const automations: number[] = [];
    bridge.domains.todos.onDidChange(ALPHA, (change) => todos.push(change.revision));
    bridge.domains.automations.onDidChange(ALPHA, (change) => automations.push(change.revision));

    expect(bridge.deliver({ domain: "todos", workspaceKey: ALPHA })).toBe(true);

    expect(todos).toEqual([1]);
    expect(automations).toEqual([]);
    expect(parentPort.messages).toEqual([]);
  });

  it("stops publishing and delivering after dispose", () => {
    const parentPort = createParentPort();
    const bridge = createWorkspaceTaskChangeHostBridge({ parentPort });
    const changes: number[] = [];
    bridge.domains.todos.onDidChange(ALPHA, (change) => changes.push(change.revision));

    bridge.dispose();
    bridge.dispose();
    bridge.domains.todoSource.emit(ALPHA);

    expect(bridge.deliver({ domain: "todos", workspaceKey: ALPHA })).toBe(false);
    expect(parentPort.messages).toEqual([]);
    expect(changes).toEqual([]);
  });

  it("keeps a failing parent port from breaking the local hub", () => {
    const warn = vi.fn();
    const bridge = createWorkspaceTaskChangeHostBridge({
      parentPort: {
        postMessage() {
          throw new Error("main closed");
        },
      },
      logger: { warn },
    });
    const changes: number[] = [];
    bridge.domains.todoSource.onDidChange(ALPHA, (change) => changes.push(change.revision));

    expect(() => bridge.domains.todoSource.emit(ALPHA)).not.toThrow();
    expect(changes).toEqual([1]);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
