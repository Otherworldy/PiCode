import { describe, expect, it, vi } from "vitest";
import { createPluginHostPreferencesDelivery } from "./plugin-host-preferences-delivery.js";

function event(revision: number) {
  return {
    changed: ["appearance.theme"],
    contractVersion: 1,
    revision,
    values: {
      "appearance.theme": "light",
      "appearance.locale": "system",
      "notifications.task.enabled": true,
      "notifications.task.soundEnabled": true,
    },
  };
}

describe("per-lease plugin Host preferences delivery", () => {
  it("keeps one in flight and replaces queued snapshots with the latest revision", () => {
    const send = vi.fn(() => true);
    const stream = createPluginHostPreferencesDelivery({ canDeliver: () => true, send });
    expect(stream.offer(event(4))).toBe(true);
    expect(stream.offer(event(7))).toBe(true);
    expect(stream.offer(event(6))).toBe(false);
    expect(stream.offer(event(9))).toBe(true);
    expect(send).toHaveBeenCalledExactlyOnceWith(1, event(4));
    expect(stream.ack(2)).toBe(false);
    expect(stream.ack(1)).toBe(true);
    expect(send.mock.calls).toEqual([
      [1, event(4)],
      [2, event(9)],
    ]);
    expect(stream.ack(1)).toBe(false);
    expect(stream.ack(2)).toBe(true);
  });

  it("does not emit a queued frame when the grant or instance becomes invalid", () => {
    let authorized = true;
    const send = vi.fn(() => true);
    const stream = createPluginHostPreferencesDelivery({ canDeliver: () => authorized, send });
    stream.offer(event(1));
    stream.offer(event(2));
    authorized = false;
    stream.ack(1);
    authorized = true;
    expect(stream.offer(event(3))).toBe(false);
    expect(send).toHaveBeenCalledExactlyOnceWith(1, event(1));
  });

  it("rejects malformed snapshots and drops work on disconnect or send failure", () => {
    const send = vi.fn(() => false);
    const stream = createPluginHostPreferencesDelivery({ canDeliver: () => true, send });
    expect(stream.offer({ ...event(1), workspacePath: "internal" })).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(stream.offer(event(1))).toBe(false);
    expect(stream.offer(event(2))).toBe(false);
    expect(stream.ack(1)).toBe(false);

    const reopened = createPluginHostPreferencesDelivery({
      canDeliver: () => true,
      send: () => true,
    });
    expect(reopened.ack(1)).toBe(false);
    expect(reopened.offer(event(3))).toBe(true);
    reopened.offer(event(4));
    reopened.close();
    expect(reopened.ack(1)).toBe(false);
    expect(reopened.offer(event(5))).toBe(false);
  });
});
