import { describe, expect, it, vi } from "vitest";
import { createNativePluginSessionMenuRoute } from "./nativePluginSessionMenuRoute.js";

const row = { sessionId: "task", workspacePath: "/shared", workspaceIdentity: "first" };
const install = {
  pluginId: "example@picode-local",
  contributionId: "details",
  title: "Details",
  installIdentity: "a".repeat(64),
  grantEpoch: 2,
  hostId: "owner",
};

function setup() {
  const getTaskMeta = vi.fn(
    async ({
      taskId,
      workspacePath,
      workspaceIdentity,
    }: {
      taskId: string;
      workspacePath: string;
      workspaceIdentity?: string;
    }) => ({ taskId, workspacePath, workspaceIdentity, title: "private" }),
  );
  const read = vi.fn(async () => [install]);
  return { getTaskMeta, read, route: createNativePluginSessionMenuRoute({ getTaskMeta, read }) };
}

describe("native session menu Host route", () => {
  it("lists only labels, attribution and handles, and proves the captured row again on activation", async () => {
    const { route, read, getTaskMeta } = setup();
    const [entry] = await route.list(row);
    expect(entry).toEqual({
      pluginId: install.pluginId,
      title: install.title,
      actionHandle: expect.any(String),
    });
    expect(read).toHaveBeenCalledTimes(1);
    expect(getTaskMeta).toHaveBeenCalledWith({
      taskId: row.sessionId,
      workspacePath: row.workspacePath,
      workspaceIdentity: row.workspaceIdentity,
    });
    await expect(
      route.openDetails({ target: row, actionHandle: entry!.actionHandle }),
    ).resolves.toEqual({ pluginId: install.pluginId, installIdentity: install.installIdentity });
    expect(getTaskMeta).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenLastCalledWith(row, {
      pluginId: install.pluginId,
      contributionId: install.contributionId,
    });
    await expect(
      route.openDetails({ target: row, actionHandle: entry!.actionHandle }),
    ).rejects.toThrow();
  });

  it("isolates same-path identities and independent desktop and paired attachments", async () => {
    const desktop = setup();
    const paired = setup();
    const [entry] = await desktop.route.list(row);
    const request = { target: row, actionHandle: entry!.actionHandle };
    await expect(
      desktop.route.openDetails({ ...request, target: { ...row, workspaceIdentity: "second" } }),
    ).rejects.toThrow();
    await expect(paired.route.openDetails(request)).rejects.toThrow();
    await expect(paired.route.list({ ...row, remoteSessionId: "ssh" })).resolves.toEqual([]);
    expect(paired.getTaskMeta).not.toHaveBeenCalled();
    const [own] = await paired.route.list(row);
    paired.route.dispose();
    await expect(
      paired.route.openDetails({ target: row, actionHandle: own!.actionHandle }),
    ).rejects.toThrow();
  });

  it("drops an in-flight activation when its port is disposed", async () => {
    const { route, read } = setup();
    const [entry] = await route.list(row);
    const started = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<(typeof install)[]>();
    read.mockImplementationOnce(() => {
      started.resolve();
      return reply.promise;
    });
    const activation = route.openDetails({ target: row, actionHandle: entry!.actionHandle });
    await started.promise;
    route.dispose();
    reply.resolve([install]);
    await expect(activation).rejects.toThrow();
  });

  it.each([
    { current: [] },
    { current: [{ ...install, installIdentity: "b".repeat(64) }] },
    { current: [{ ...install, grantEpoch: 3 }] },
    { current: [{ ...install, hostId: "replacement-owner" }] },
  ])("rejects a stale authorization snapshot %#", async ({ current }) => {
    const { route, read } = setup();
    const [entry] = await route.list(row);
    read.mockResolvedValueOnce(current);
    await expect(
      route.openDetails({ target: row, actionHandle: entry!.actionHandle }),
    ).rejects.toThrow();
  });
});
