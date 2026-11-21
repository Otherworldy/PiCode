import { Emitter } from "@picode/rpc";
import type { ZCodeProtocolMessage } from "@picode/shared";
import { expect, it, vi } from "vitest";
import { ZCodeProtocolClient, ZCodeProtocolRequestTimeoutError } from "./picodeProtocolClient.js";
import type { ZCodeProtocolTransportClosedEvent } from "./picodeProtocolTransport.js";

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
    const query = client.request("session/subagents", { sessionId: "parent" }, undefined, {
      lifecycle: "observation",
    });
    const rejected = expect(query).rejects.toBeInstanceOf(ZCodeProtocolRequestTimeoutError);
    await vi.advanceTimersByTimeAsync(100);
    expect(send).not.toHaveBeenCalled();
    expect(client.pendingRequestCount).toBe(0);

    messages.fire({
      method: "startup/storageState",
      params: {
        schemaVersion: 1,
        attemptId: "attempt-1",
        sequence: 1,
        databaseId: "db-1",
        databaseKind: "session",
        phase: "ready",
        elapsedMs: 100,
      },
    });
    await vi.advanceTimersByTimeAsync(0);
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
