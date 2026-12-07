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

    bridge.domains.automationSource.emit(`  ${ALPHA}  `);

    expect(parentPort.messages).toEqual([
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
    const automations: number[] = [];
    bridge.domains.automations.onDidChange(ALPHA, (change) => automations.push(change.revision));

    expect(bridge.deliver({ domain: "automations", workspaceKey: ALPHA })).toBe(true);

    expect(automations).toEqual([1]);
    expect(parentPort.messages).toEqual([]);
  });

  it("stops publishing and delivering after dispose", () => {
    const parentPort = createParentPort();
    const bridge = createWorkspaceTaskChangeHostBridge({ parentPort });
    const changes: number[] = [];
    bridge.domains.automations.onDidChange(ALPHA, (change) => changes.push(change.revision));

    bridge.dispose();
    bridge.dispose();
    bridge.domains.automationSource.emit(ALPHA);

    expect(bridge.deliver({ domain: "automations", workspaceKey: ALPHA })).toBe(false);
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
    bridge.domains.automationSource.onDidChange(ALPHA, (change) => changes.push(change.revision));

    expect(() => bridge.domains.automationSource.emit(ALPHA)).not.toThrow();
    expect(changes).toEqual([1]);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
