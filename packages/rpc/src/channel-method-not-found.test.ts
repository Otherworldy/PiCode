import { describe, expect, it } from "vitest";
import type { IChannel } from "./channels.js";
import { ChannelClient } from "./channelClient.js";
import { ChannelServer } from "./channelServer.js";
import { createQueuePair } from "./protocol.js";
import { ProxyChannel } from "./proxy-channel.js";

function connect(service: Record<string, unknown>) {
  const [clientProtocol, serverProtocol] = createQueuePair();
  const server = new ChannelServer(serverProtocol, "ctx");
  const client = new ChannelClient(clientProtocol);
  server.registerChannel("plugins", ProxyChannel.fromService(service));
  return {
    channel: client.getChannel<IChannel>("plugins"),
    dispose() {
      client.dispose();
      server.dispose();
    },
  };
}

describe("proxy channel method availability", () => {
  it("surfaces code -32601 with the method name when the peer lacks it", async () => {
    const { channel, dispose } = connect({ existing: () => "ok" });
    try {
      expect(await channel.call("existing", undefined)).toBe("ok");
      // 调用方据此区分“对端不做这个能力”与超时、断线、业务错误。
      await expect(
        channel.call("getPluginsOverviewWithSources", undefined),
      ).rejects.toMatchObject({
        code: -32601,
        message: "Method not found: getPluginsOverviewWithSources",
      });
    } finally {
      dispose();
    }
  });

  it("keeps an ordinary failure's message without adding that code", async () => {
    const { channel, dispose } = connect({
      fail: () => {
        throw new Error("Marketplace source is disabled: official");
      },
    });
    try {
      const error = await channel.call("fail", undefined).catch((caught: unknown) => caught);
      expect((error as { message?: string }).message).toBe(
        "Marketplace source is disabled: official",
      );
      expect((error as { code?: unknown }).code).toBeUndefined();
    } finally {
      dispose();
    }
  });
});
