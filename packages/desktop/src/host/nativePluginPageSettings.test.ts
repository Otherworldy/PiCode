import type { PluginHostPreferencesEvent, PluginHostPreferencesSnapshot } from "@picode/shared";
import { describe, expect, it, vi } from "vitest";
import { createNativePluginPageSettings } from "./nativePluginPageSettings.js";

const snapshot: PluginHostPreferencesSnapshot = {
  contractVersion: 1,
  revision: 0,
  values: {
    "appearance.theme": "system",
    "appearance.locale": "system",
    "notifications.task.enabled": true,
    "notifications.task.soundEnabled": true,
  },
};
const change = (revision: number): PluginHostPreferencesEvent => ({
  ...snapshot,
  revision,
  changed: ["appearance.theme"],
});

type Dependencies = Parameters<typeof createNativePluginPageSettings>[0];

function fixture(overrides: Partial<Dependencies> = {}) {
  let emit: ((event: PluginHostPreferencesEvent) => void) | undefined;
  const stop = vi.fn(() => {
    emit = undefined;
  });
  const send = vi.fn<Dependencies["send"]>(async (command) => {
    if (command.action === "subscribe") return { status: "subscribed" };
    if (command.action === "offer") {
      return { status: "delivery", sequence: command.event.revision + 1, payload: command.event };
    }
    return { status: "idle" };
  });
  const read = vi.fn<Dependencies["source"]["read"]>(async () => snapshot);
  const subscription = createNativePluginPageSettings({
    instanceId: "page-a",
    send,
    source: {
      read,
      subscribe(listener) {
        emit = listener;
        return stop;
      },
    },
    ...overrides,
  });
  const delivered = vi.fn();
  const disposable = subscription.event(delivered);
  return {
    subscription,
    send,
    read,
    stop,
    delivered,
    disposable,
    publish: (value: PluginHostPreferencesEvent) => emit?.(value),
  };
}

describe("native plugin page Host settings", () => {
  it("reads after listener registration and delivers all keys in the first committed snapshot", async () => {
    const { subscription, send, delivered } = fixture();
    await subscription.request({ action: "subscribe", instanceId: "page-a" });
    await vi.waitFor(() => expect(delivered).toHaveBeenCalledOnce());
    expect(delivered).toHaveBeenCalledWith({
      status: "delivery",
      sequence: 1,
      payload: { ...snapshot, changed: Object.keys(snapshot.values) },
    });
    await subscription.request({ action: "ack", instanceId: "page-a", sequence: 1 });
    expect(send).toHaveBeenLastCalledWith({ action: "ack", instanceId: "page-a", sequence: 1 });
    subscription.dispose();
  });

  it("forwards the latest change when the initial read returns out of order", async () => {
    const initial = Promise.withResolvers<PluginHostPreferencesSnapshot>();
    const { subscription, read, publish, delivered } = fixture();
    read.mockReturnValueOnce(initial.promise);
    const started = subscription.request({ action: "subscribe", instanceId: "page-a" });
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
    publish(change(9));
    await vi.waitFor(() => expect(delivered).toHaveBeenCalledOnce());
    initial.resolve(snapshot);
    await started;
    expect(delivered).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ payload: expect.objectContaining({ revision: 9 }) }),
    );
    subscription.dispose();
  });

  it("drops an authorized frame if its route closed while the request was pending", async () => {
    const { subscription, send, delivered, stop } = fixture();
    const pending = Promise.withResolvers<Awaited<ReturnType<Dependencies["send"]>>>();
    send.mockResolvedValueOnce({ status: "subscribed" }).mockReturnValueOnce(pending.promise);
    const opening = subscription.request({ action: "subscribe", instanceId: "page-a" });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    subscription.dispose();
    pending.resolve({ status: "delivery", sequence: 1, payload: change(1) });
    await opening;
    expect(delivered).toHaveBeenCalledExactlyOnceWith({ status: "closed" });
    expect(stop).toHaveBeenCalledOnce();
  });

  it("stops listening after the CLI withdraws the lease and ignores later updates", async () => {
    const { subscription, send, delivered, publish, stop } = fixture();
    await subscription.request({ action: "subscribe", instanceId: "page-a" });
    await vi.waitFor(() => expect(delivered).toHaveBeenCalledOnce());
    send.mockResolvedValueOnce({ status: "unavailable" });
    publish(change(4));
    await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
    expect(delivered).toHaveBeenLastCalledWith({ status: "closed" });
    const calls = send.mock.calls.length;
    publish(change(5));
    expect(send).toHaveBeenCalledTimes(calls);
  });
});
