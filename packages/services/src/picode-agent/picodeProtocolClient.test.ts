import { getEventListeners } from "node:events";
import { Emitter } from "@picode/rpc";
import { zcodeProtocolMethods, type ZCodeProtocolMessage } from "@picode/shared";
import { expect, it, vi } from "vitest";
import { ZCodeProtocolClient, ZCodeProtocolRequestTimeoutError } from "./picodeProtocolClient.js";
import type { ZCodeProtocolTransportClosedEvent } from "./picodeProtocolTransport.js";

const observation = { lifecycle: "observation", timeoutMs: 15_000 } as const;

function storageState(phase: "waiting_for_lock" | "ready", sequence = 1): ZCodeProtocolMessage {
  return {
    method: "startup/storageState",
    params: {
      schemaVersion: 1,
      attemptId: "attempt-1",
      sequence,
      databaseId: "db-1",
      databaseKind: "session",
      phase,
      elapsedMs: 0,
    },
  };
}

it("expires during SQLite lock wait without sending or affecting an operation on the same client", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const messages = new Emitter<ZCodeProtocolMessage>();
  const close = new Emitter<ZCodeProtocolTransportClosedEvent>();
  const send = vi.fn(async (_message: ZCodeProtocolMessage) => {});
  const client = new ZCodeProtocolClient(
    { kind: "memory", onMessage: messages.event, onClose: close.event, send, dispose: () => {} },
    { requireStorageStartup: true, requestTimeoutMs: 15_000 },
  );
  const unhealthy = vi.fn();
  const drained = vi.fn();
  client.onRequestTimeout(unhealthy);
  client.onPendingRequestsDrained(drained);
  const controller = new AbortController();
  try {
    messages.fire(storageState("waiting_for_lock"));
    const operation = client.request("session/read");
    void operation.catch(() => undefined);
    const settled = vi.fn();
    const observed = client.request(zcodeProtocolMethods.nativePluginGui, {}, undefined, {
      ...observation,
      signal: controller.signal,
    });
    void observed.then(settled, settled);

    await vi.advanceTimersByTimeAsync(14_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledExactlyOnceWith(expect.any(ZCodeProtocolRequestTimeoutError));
    await expect(observed).rejects.toMatchObject({ timeoutMs: 15_000 });
    expect(send).not.toHaveBeenCalled();
    expect(client.pendingRequestCount).toBe(0);
    expect(client.storageStartup.snapshot?.phase).toBe("waiting_for_lock");
    expect(client.storageStartup.failed).toBe(false);
    expect(unhealthy).not.toHaveBeenCalled();
    expect(drained).not.toHaveBeenCalled();
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);

    messages.fire(storageState("ready", 2));
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ method: "session/read" }),
    );
    const next = client.request(zcodeProtocolMethods.nativePluginGui, {}, undefined, observation);
    const frames = send.mock.calls.map(([frame]) => frame);
    for (const frame of frames) {
      if (!("id" in frame)) throw new Error("Expected a request");
      messages.fire({ id: frame.id, result: {} });
    }
    await expect(operation).resolves.toEqual({});
    await expect(next).resolves.toEqual({});
    expect(client.pendingRequestCount).toBe(0);
    expect(drained).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    client.dispose();
    messages.dispose();
    close.dispose();
    vi.useRealTimers();
  }
});

it.each([true, false])(
  "keeps the entry deadline across SQLite startup (gate declared at launch: %s)",
  async (requireStorageStartup) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const messages = new Emitter<ZCodeProtocolMessage>();
    const close = new Emitter<ZCodeProtocolTransportClosedEvent>();
    const send = vi.fn(async (_message: ZCodeProtocolMessage) => {});
    const client = new ZCodeProtocolClient(
      { kind: "memory", onMessage: messages.event, onClose: close.event, send, dispose: () => {} },
      { requireStorageStartup },
    );
    const unhealthy = vi.fn();
    client.onRequestTimeout(unhealthy);
    try {
      if (requireStorageStartup) messages.fire(storageState("waiting_for_lock"));
      const settled = vi.fn();
      const observed = client.request(
        zcodeProtocolMethods.nativePluginGui,
        {},
        undefined,
        observation,
      );
      void observed.then(settled, settled);
      expect(send).toHaveBeenCalledTimes(requireStorageStartup ? 0 : 1);

      await vi.advanceTimersByTimeAsync(5_000);
      if (!requireStorageStartup) messages.fire(storageState("waiting_for_lock"));
      await vi.advanceTimersByTimeAsync(5_000);
      messages.fire(storageState("ready", 2));
      await vi.advanceTimersByTimeAsync(0);
      expect(send).toHaveBeenCalledOnce();
      expect(client.pendingRequestCount).toBe(1);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toHaveBeenCalledExactlyOnceWith(expect.any(ZCodeProtocolRequestTimeoutError));
      await expect(observed).rejects.toMatchObject({ timeoutMs: 15_000 });
      expect(client.pendingRequestCount).toBe(0);
      expect(unhealthy).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      client.dispose();
      messages.dispose();
      close.dispose();
      vi.useRealTimers();
    }
  },
);

it.each(["waiting_for_lock", "ready"] as const)(
  "honors caller abort and cleans up during SQLite phase %s",
  async (phase) => {
    vi.useFakeTimers();
    const messages = new Emitter<ZCodeProtocolMessage>();
    const close = new Emitter<ZCodeProtocolTransportClosedEvent>();
    const send = vi.fn(async (_message: ZCodeProtocolMessage) => {});
    const client = new ZCodeProtocolClient(
      { kind: "memory", onMessage: messages.event, onClose: close.event, send, dispose: () => {} },
      { requireStorageStartup: true },
    );
    const controller = new AbortController();
    const reason = new Error("caller cancelled");
    try {
      messages.fire(storageState(phase));
      const observed = client.request(zcodeProtocolMethods.nativePluginGui, {}, undefined, {
        ...observation,
        signal: controller.signal,
      });
      controller.abort(reason);
      await expect(observed).rejects.toBe(reason);
      if (phase === "waiting_for_lock") messages.fire(storageState("ready", 2));
      expect(send).toHaveBeenCalledTimes(phase === "ready" ? 1 : 0);
      expect(client.pendingRequestCount).toBe(0);
      expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      client.dispose();
      messages.dispose();
      close.dispose();
      vi.useRealTimers();
    }
  },
);

it("observes the directory on the ready transport without affecting runtime health or idle", async () => {
  vi.useFakeTimers();
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const messages = new Emitter<ZCodeProtocolMessage>();
  const close = new Emitter<ZCodeProtocolTransportClosedEvent>();
  const send = vi.fn(async (_message: ZCodeProtocolMessage) => {});
  const client = new ZCodeProtocolClient(
    { kind: "memory", onMessage: messages.event, onClose: close.event, send, dispose: () => {} },
    { requireStorageStartup: true, requestTimeoutMs: 100 },
  );
  const unhealthy = vi.fn();
  const drained = vi.fn();
  client.onRequestTimeout(unhealthy);
  client.onPendingRequestsDrained(drained);
  try {
    messages.fire(storageState("ready"));
    const query = client.request("session/subagents", { sessionId: "parent" }, undefined, {
      lifecycle: "observation",
    });
    const rejected = expect(query).rejects.toBeInstanceOf(ZCodeProtocolRequestTimeoutError);
    const request = send.mock.calls[0]?.[0];
    if (!request || !("id" in request)) throw new Error("Expected a directory request");
    expect(client.pendingRequestCount).toBe(1);
    expect(client.pendingOperationRequestCount).toBe(0);
    await vi.advanceTimersByTimeAsync(100);
    await rejected;
    expect(unhealthy).not.toHaveBeenCalled();
    expect(drained).not.toHaveBeenCalled();

    messages.fire({ id: request.id, result: {} });
    const directoryLogs = log.mock.calls.map(([, , fields]) => fields);
    expect(directoryLogs).toEqual(
      ["waiting_for_readiness", "ready", "sending", "timed_out", "received_late"].map((stage) =>
        expect.objectContaining({ requestId: request.id, stage }),
      ),
    );

    const next = client.request("session/read", { sessionId: "parent" });
    const nextRequest = send.mock.calls[1]?.[0];
    if (!nextRequest || !("id" in nextRequest)) throw new Error("Expected a normal request");
    messages.fire({ id: nextRequest.id, result: { available: true } });
    await expect(next).resolves.toEqual({ available: true });
    expect(drained).toHaveBeenCalledOnce();
  } finally {
    client.dispose();
    messages.dispose();
    close.dispose();
    log.mockRestore();
    vi.useRealTimers();
  }
});

it.each(["resolves", "rejects"])(
  "settles an observation at its deadline when send %s later",
  async (lateSend) => {
    vi.useFakeTimers();
    const messages = new Emitter<ZCodeProtocolMessage>();
    const close = new Emitter<ZCodeProtocolTransportClosedEvent>();
    const gate = Promise.withResolvers<void>();
    const send = vi
      .fn(async (_message: ZCodeProtocolMessage) => {})
      .mockReturnValueOnce(gate.promise);
    const client = new ZCodeProtocolClient({
      kind: "memory",
      onMessage: messages.event,
      onClose: close.event,
      send,
      dispose: () => {},
    });
    const unhealthy = vi.fn();
    const drained = vi.fn();
    client.onRequestTimeout(unhealthy);
    client.onPendingRequestsDrained(drained);
    try {
      const settled = vi.fn();
      const controller = new AbortController();
      const observed = client.request(zcodeProtocolMethods.nativePluginGui, {}, undefined, {
        lifecycle: "observation",
        timeoutMs: 100,
        signal: controller.signal,
      });
      void observed.then(settled, settled);
      const stale = send.mock.calls[0]?.[0];
      if (!stale || !("id" in stale)) throw new Error("Expected an observation request");

      await vi.advanceTimersByTimeAsync(100);
      expect(settled).toHaveBeenCalledExactlyOnceWith(expect.any(ZCodeProtocolRequestTimeoutError));
      expect(client.pendingRequestCount).toBe(0);
      expect(unhealthy).not.toHaveBeenCalled();
      expect(drained).not.toHaveBeenCalled();
      expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);

      const next = client.request("session/read", { sessionId: "parent" });
      const live = send.mock.calls[1]?.[0];
      if (!live || !("id" in live)) throw new Error("Expected a normal request");
      messages.fire({ id: stale.id, result: { stale: true } });
      if (lateSend === "rejects") gate.reject(new Error("late send failure"));
      else gate.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(client.pendingRequestCount).toBe(1);
      messages.fire({ id: live.id, result: { available: true } });
      await expect(next).resolves.toEqual({ available: true });
      expect(drained).toHaveBeenCalledOnce();
      expect(unhealthy).not.toHaveBeenCalled();
    } finally {
      gate.resolve();
      client.dispose();
      messages.dispose();
      close.dispose();
      vi.useRealTimers();
    }
  },
);

it("keeps an operation waiting for send and forwards a backend error received meanwhile", async () => {
  vi.useFakeTimers();
  const messages = new Emitter<ZCodeProtocolMessage>();
  const close = new Emitter<ZCodeProtocolTransportClosedEvent>();
  const gate = Promise.withResolvers<void>();
  const send = vi.fn((_message: ZCodeProtocolMessage) => gate.promise);
  const client = new ZCodeProtocolClient({
    kind: "memory",
    onMessage: messages.event,
    onClose: close.event,
    send,
    dispose: () => {},
  });
  try {
    const settled = vi.fn();
    const request = client.request("session/read", { sessionId: "parent" });
    void request.then(settled, settled);
    const frame = send.mock.calls[0]?.[0];
    if (!frame || !("id" in frame)) throw new Error("Expected an operation request");
    const backendError = {
      code: -32602,
      message: "Invalid parameters",
      data: { field: "sessionId" },
    };
    messages.fire({ id: frame.id, error: backendError });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).not.toHaveBeenCalled();
    expect(client.pendingOperationRequestCount).toBe(0);

    gate.resolve();
    await expect(request).rejects.toMatchObject(backendError);
  } finally {
    gate.resolve();
    client.dispose();
    messages.dispose();
    close.dispose();
    vi.useRealTimers();
  }
});
