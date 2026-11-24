import { describe, expect, it, vi } from "vitest";
import { HostMessageTypes, HostResponseTypes } from "@picode/shared";
import { BroadcastHub } from "./broadcastHub.js";

vi.mock("./logger.js", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

interface FakeHost {
  readonly messages: unknown[];
  send(message: unknown): void;
}

function createFakeHost(): FakeHost {
  let listener: ((message: unknown) => void) | undefined;
  const messages: unknown[] = [];
  return {
    messages,
    send(message) {
      listener?.(message);
    },
    // BroadcastHub 只依赖 on("message", listener) 与 postMessage(message)。
    on(event: string, next: (message: unknown) => void) {
      if (event === "message") listener = next;
    },
    postMessage(message: unknown) {
      messages.push(message);
    },
  } as FakeHost & {
    on(event: string, next: (message: unknown) => void): void;
    postMessage(message: unknown): void;
  };
}

function publishFrame(domain: "todos" | "automations", workspaceKey: string) {
  return { type: HostResponseTypes.WorkspaceTaskChangePublish, domain, workspaceKey };
}

describe("BroadcastHub workspace task change relay", () => {
  it("relays one domain-tagged frame to every other host and the scheduler sink", () => {
    const hub = new BroadcastHub();
    const source = createFakeHost();
    const peer = createFakeHost();
    const late = createFakeHost();
    const sink = vi.fn();
    hub.register(1, source as never);
    hub.register(2, peer as never);
    hub.register(3, late as never);
    hub.setWorkspaceTaskChangeSink(sink);

    source.send(publishFrame("todos", "/projects/alpha"));

    expect(source.messages).toEqual([]);
    expect(peer.messages).toEqual([
      {
        type: HostMessageTypes.WorkspaceTaskChangeDeliver,
        domain: "todos",
        workspaceKey: "/projects/alpha",
      },
    ]);
    expect(late.messages).toHaveLength(1);
    expect(sink).toHaveBeenCalledTimes(1);
    expect(sink).toHaveBeenCalledWith({ domain: "todos", workspaceKey: "/projects/alpha" });
  });

  it("drops invalid frames and hosts that have been unregistered", () => {
    const hub = new BroadcastHub();
    const source = createFakeHost();
    const peer = createFakeHost();
    const sink = vi.fn();
    hub.register(1, source as never);
    hub.register(2, peer as never);
    hub.setWorkspaceTaskChangeSink(sink);

    source.send({ ...publishFrame("todos", "/projects/alpha"), row: { id: "todo-1" } });
    source.send({ ...publishFrame("todos", "/projects/alpha"), domain: "sessions" });
    expect(peer.messages).toEqual([]);
    expect(sink).not.toHaveBeenCalled();

    hub.unregister(2);
    source.send(publishFrame("todos", "/projects/alpha"));
    expect(peer.messages).toEqual([]);
    expect(sink).toHaveBeenCalledTimes(1);
  });

  it("drops a late publish from a host that has already been unregistered", () => {
    const hub = new BroadcastHub();
    const source = createFakeHost();
    const peer = createFakeHost();
    const sink = vi.fn();
    hub.register(1, source as never);
    hub.register(2, peer as never);
    hub.setWorkspaceTaskChangeSink(sink);

    hub.unregister(1);
    source.send(publishFrame("todos", "/projects/alpha"));

    expect(peer.messages).toEqual([]);
    expect(sink).not.toHaveBeenCalled();
  });

  it("broadcasts scheduler-originated frames to all hosts without echoing to the sink", () => {
    const hub = new BroadcastHub();
    const first = createFakeHost();
    const second = createFakeHost();
    const sink = vi.fn();
    hub.register(1, first as never);
    hub.register(2, second as never);
    hub.setWorkspaceTaskChangeSink(sink);

    hub.publishWorkspaceTaskChangeFromScheduler({
      domain: "automations",
      workspaceKey: "identity-alpha",
    });

    expect(first.messages).toEqual([
      {
        type: HostMessageTypes.WorkspaceTaskChangeDeliver,
        domain: "automations",
        workspaceKey: "identity-alpha",
      },
    ]);
    expect(second.messages).toHaveLength(1);
    expect(sink).not.toHaveBeenCalled();
  });

  it("continues relaying when the scheduler sink throws", () => {
    const hub = new BroadcastHub();
    const source = createFakeHost();
    const peer = createFakeHost();
    hub.register(1, source as never);
    hub.register(2, peer as never);
    hub.setWorkspaceTaskChangeSink(() => {
      throw new Error("scheduler unavailable");
    });

    expect(() => source.send(publishFrame("todos", "/projects/alpha"))).not.toThrow();
    expect(peer.messages).toHaveLength(1);
  });
});
