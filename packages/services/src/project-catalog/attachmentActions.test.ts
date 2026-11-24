import { describe, expect, it, vi } from "vitest";
import type { IChannelServer, IServerChannel } from "@picode/rpc";
import { exposeProjectCatalogActionsChannel } from "./node.js";

function capture() {
  const channels = new Map<string, IServerChannel>();
  const server: IChannelServer = {
    registerChannel(name, channel) {
      channels.set(name, channel);
    },
  };
  return { channels, server };
}

function owner() {
  return {
    registerMember: vi.fn(),
    setMemberAlias: vi.fn(async (_input: { memberId: string; alias?: string }) => ({
      id: "a",
      kind: "local" as const,
      workspacePath: "/work",
      workspaceKey: "/work",
      alias: "New",
    })),
    reorderMember: vi.fn(),
    removeMember: vi.fn(),
    resolveOpenTarget: vi.fn(),
  };
}

describe("window project catalog actions", () => {
  it("does not expose actions on attachments without a directory owner", () => {
    const { channels, server } = capture();
    expect(exposeProjectCatalogActionsChannel(server, undefined)).toBe(false);
    expect(channels.size).toBe(0);
  });

  it("forwards only exact commands and leaves events on the read channel", async () => {
    const { channels, server } = capture();
    const catalog = owner();
    expect(exposeProjectCatalogActionsChannel(server, catalog)).toBe(true);
    const channel = channels.get("project-catalog-actions")!;
    const alias = { memberId: "a", alias: "New" };
    await expect(channel.call("host", "setMemberAlias", [alias])).resolves.toMatchObject({
      id: "a",
      alias: "New",
    });
    expect(catalog.setMemberAlias).toHaveBeenCalledExactlyOnceWith(alias);
    for (const [command, args] of [
      ["setMemberAlias", [alias, "ignored"]],
      ["setMemberAlias", [{ ...alias, workspacePath: "/other" }]],
      ["reorderMember", [{ memberId: "a", toIndex: -1 }]],
      ["registerMember", [{ kind: "other", workspacePath: "/work" }]],
      ["dispose", []],
      ["getSnapshot", []],
    ] as const) {
      await expect(channel.call("host", command, args)).rejects.toThrow();
    }
    expect(catalog.setMemberAlias).toHaveBeenCalledTimes(1);
    expect(catalog.reorderMember).not.toHaveBeenCalled();
    expect(catalog.registerMember).not.toHaveBeenCalled();
    expect(() => channel.listen("host", "onChanged")).toThrow();
  });
});
