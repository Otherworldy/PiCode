import { PassThrough } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { expect, it } from "vitest";
import { zcodeProtocolMethods } from "@picode/shared";
import { createProtocolPiProviderAuth } from "./pi-provider-auth.js";
import { ZCodeProtocolNdjsonConnection } from "./transport.js";

it("acknowledges the operation before prompting and cancels despite an occupied session queue", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const unblock = Promise.withResolvers<void>();
  const received: Record<string, unknown>[] = [];
  const scope = {
    attachmentId: "a",
    workspace: { workspacePath: "/fixture", workspaceKey: "/fixture" },
  };
  const protocol = createProtocolPiProviderAuth(
    (params) => {
      transport.send({ method: zcodeProtocolMethods.piProviderAuthEvent, params });
    },
    async () => ({
      list: async () => ({ status: "ok", providers: [] }),
      logout: async () => ({ status: "ok" }),
      async login(_id, interaction) {
        await expect(
          interaction.prompt({ type: "secret", message: "fixture prompt" }),
        ).rejects.toBeDefined();
        expect(interaction.signal?.aborted).toBe(true);
        return { status: "cancelled" };
      },
    }),
  );
  const transport = new ZCodeProtocolNdjsonConnection({
    input,
    output,
    onTransportClosed: protocol.disconnect,
    async handleMessage(message) {
      if (!("id" in message && "method" in message)) return;
      if (message.method === "session/send") await unblock.promise;
      const result =
        message.method === zcodeProtocolMethods.piProviderAuth
          ? await protocol.request(message.params)
          : {};
      return { id: message.id, result };
    },
  });
  output.on("data", (chunk: Buffer) => {
    for (const line of chunk.toString().trim().split("\n")) received.push(JSON.parse(line));
  });
  const auth = (id: number, params: Record<string, unknown>) => ({
    id,
    method: zcodeProtocolMethods.piProviderAuth,
    params: { ...scope, ...params },
  });
  const send = (...messages: unknown[]) =>
    input.write(messages.map((message) => JSON.stringify(message)).join("\n") + "\n");
  transport.start();
  try {
    send(
      { id: 1, method: "session/send" },
      { id: 2, method: "session/read" },
      auth(3, { action: "start", providerId: "fixture" }),
    );
    await setImmediate();
    expect(received).toHaveLength(1);
    const operationId = (received[0]?.result as { operationId: string }).operationId;
    expect(operationId).toBeTruthy();
    send(auth(4, { action: "activate", operationId }));
    await setImmediate();
    const prompt = received.find(
      (entry) => entry.method === zcodeProtocolMethods.piProviderAuthEvent,
    )?.params as { requestId: string };
    expect(prompt.requestId).toBeTruthy();
    send(
      auth(5, {
        action: "answer",
        operationId,
        requestId: prompt.requestId,
        attachmentId: "other",
        answer: "ignored",
      }),
      auth(6, { action: "cancel", operationId }),
    );
    await setImmediate();
    expect(received).toContainEqual({
      id: 5,
      result: { status: "error", code: "invalid-operation" },
    });
    expect(received).toContainEqual({ id: 6, result: { status: "ok" } });
    expect(received).toContainEqual({
      method: zcodeProtocolMethods.piProviderAuthEvent,
      params: { ...scope, operationId, kind: "outcome", result: { status: "cancelled" } },
    });
    expect(received.some(({ id }) => id === 1 || id === 2)).toBe(false);
  } finally {
    unblock.resolve();
    input.end();
    await transport.waitForClose();
  }
});

it("executes workspace/readPresentation immediately even when multiple session requests occupy the FIFO queue", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const unblock = Promise.withResolvers<void>();
  const received: Record<string, unknown>[] = [];
  const transport = new ZCodeProtocolNdjsonConnection({
    input,
    output,
    async handleMessage(message) {
      if (!("id" in message && "method" in message)) return;
      if (message.method === "session/send" || message.method === "session/read") {
        await unblock.promise;
      }
      return { id: message.id, result: { method: message.method } };
    },
  });
  output.on("data", (chunk: Buffer) => {
    for (const line of chunk.toString().trim().split("\n")) received.push(JSON.parse(line));
  });
  const send = (...messages: unknown[]) =>
    input.write(messages.map((message) => JSON.stringify(message)).join("\n") + "\n");
  transport.start();
  try {
    send(
      { id: 1, method: "session/send" },
      { id: 2, method: "session/read" },
      {
        id: 3,
        method: zcodeProtocolMethods.workspaceReadPresentation,
        params: { workspace: { workspacePath: "/fixture", workspaceKey: "/fixture" } },
      },
    );
    await setImmediate();
    expect(received).toEqual([
      { id: 3, result: { method: zcodeProtocolMethods.workspaceReadPresentation } },
    ]);
  } finally {
    unblock.resolve();
    input.end();
    await transport.waitForClose();
  }
});
