import { expect } from "vitest";
import {
  NATIVE_PLUGIN_PAGE_OPAQUE_ORIGIN,
  NATIVE_PLUGIN_PAGE_PROTOCOL,
  NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
  type NativePluginPageBinding,
  type NativePluginPageCopyTextResultFrame,
} from "../contract.js";
import { createNativePluginPageChannel } from "./channel.js";

export const binding: NativePluginPageBinding = {
  contributionId: "board",
  installGeneration: 2,
  instanceId: "pg-1",
  pluginId: "acme.tools",
  scopeKey: "/work/acme",
};
export const token = "d".repeat(43);
export const frameWindow = { name: "frame" };

export function envelope(overrides: Record<string, unknown> = {}) {
  return {
    channel: token,
    instanceId: binding.instanceId,
    protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
    version: NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
    ...overrides,
  };
}

export function fixture(text = "hello", requestId = "req-1") {
  const channel = createNativePluginPageChannel({ binding, token });
  const accept = (data: unknown) =>
    channel.accept({
      event: { data, origin: NATIVE_PLUGIN_PAGE_OPAQUE_ORIGIN, source: frameWindow },
      expectedSource: frameWindow,
    });
  expect(accept(envelope({ type: "ready" })).accepted).toBe(true);
  expect(accept(envelope({ requestId, text, type: "copyTextRequest" })).accepted).toBe(true);
  const posted: NativePluginPageCopyTextResultFrame[] = [];
  return {
    accept,
    channel,
    post: (frame: NativePluginPageCopyTextResultFrame) => posted.push(frame),
    posted,
    requestId,
  };
}
