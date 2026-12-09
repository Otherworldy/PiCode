import { expect, it, vi } from "vitest";
import type { IZCodeAgentService } from "@picode/services";
import { sshChatAttachmentClients } from "@picode/services/node";
import { buildRemoteWorkspaceIdentity } from "@picode/shared";
import {
  createSshChatTransferPort,
  unscopedSshChatTransfer,
} from "../src/host/sshChatTransferPort.js";

const w = (host: string, id: string) => ({
  kind: "remote" as const,
  workspacePath: "/same",
  workspaceIdentity: buildRemoteWorkspaceIdentity("/same", { kind: "ssh", host, username: "test" }),
  remoteSessionId: id,
});
const a = w("fixture-a", "a"),
  b = w("fixture-b", "b");
const stage = {
  ...a,
  fileName: "x.png",
  mime: "image/png",
  localPath: "C:/input/x.png",
  sessionId: "s",
  operationId: "op",
};
const agent = {} as IZCodeAgentService;
it("the inherited SSH service never opens a desktop path or reserves a byte upload", async () => {
  await expect(unscopedSshChatTransfer.stage(stage)).rejects.toThrow("sshChatScope");
  await expect(unscopedSshChatTransfer.reserveSshUpload!(stage)).rejects.toThrow("sshChatScope");
});

it("only the online SSH desktop port can issue or reserve; a late response is released on its original client", async () => {
  const pending = Promise.withResolvers<void>(),
    started = Promise.withResolvers<void>();
  const request = vi.fn(async (method, input) => {
    if (method === "runtime/capabilities") return { sshChatAttachments: 1 };
    if (input.action === "release") return { kind: "released" };
    started.resolve();
    await pending.promise;
    return {
      kind: "ssh-chat-v1",
      staged: false,
      ref: "ssh-chat:" + "1".repeat(32),
      bytes: 1,
      workspaceIdentity: a.workspaceIdentity,
      remoteSessionId: "a",
      sessionId: "s",
      operationId: "op",
    };
  });
  const open = vi.fn(async () => ({ request }));
  sshChatAttachmentClients.set(agent, open as never);
  let gen = 3,
    kind = "ssh",
    state = "online";
  const lookup = (id: string) => ({
    target: { kind },
    state,
    generation: gen,
    ...(id === "a" ? a : b),
  });
  const port = (scope: typeof a, mode = "desktop-continuous", g = 3) =>
    createSshChatTransferPort(agent, scope, mode, g, "test-port", lookup);
  expect(port(a, "web-remote-replayable")).toBeUndefined();
  expect(
    createSshChatTransferPort(
      agent,
      { kind: "local" },
      "desktop-continuous",
      3,
      "test-port",
      lookup,
    ),
  ).toBeUndefined();
  for (kind of ["wsl", "docker"]) expect(port(a)).toBeUndefined();
  kind = "ssh";
  state = "disconnected";
  expect(port(a)).toBeUndefined();
  state = "online";
  expect(port(a, "desktop-continuous", 2)).toBeUndefined();
  const p = port(a)!;
  await expect(
    p.service.stage({
      ...stage,
      remoteSessionId: b.remoteSessionId,
      workspaceIdentity: b.workspaceIdentity,
    }),
  ).rejects.toThrow("sshChatScope");
  expect(open).not.toHaveBeenCalled();
  const result = p.service.stage(stage);
  await started.promise;
  gen++;
  pending.resolve();
  await expect(result).rejects.toThrow("sshChatScope");
  expect(request.mock.calls.at(-1)?.[1]).toMatchObject({
    action: "release",
    remoteSessionId: "a",
    connectionId: "test-port",
  });
  expect(open).toHaveBeenCalledTimes(1);
  expect(open.mock.calls[0]?.[0]).toMatchObject({ workspaceKey: a.workspaceIdentity });
  p.dispose();
});
