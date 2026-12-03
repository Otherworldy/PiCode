import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { ZCodeProtocolNdjsonConnection } from "./transport.js";

describe("MCP App NDJSON admission", () => {
  it("admits cancellation, close and another app while a real wire request is pending", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const received = Promise.withResolvers<void>();
    const order: string[] = [];
    const transport = new ZCodeProtocolNdjsonConnection({
      input,
      output,
      async handleMessage(message) {
        if (!("method" in message) || !("id" in message)) return;
        order.push(message.method);
        if (message.method === "mcp/uiCallTool") {
          entered.resolve();
          await finish.promise;
        }
        if (message.method === "mcp/uiCloseInstance") received.resolve();
        return { id: message.id, result: {} };
      },
    });
    transport.start();
    try {
      input.write(JSON.stringify({ id: 1, method: "mcp/uiCallTool" }) + "\n");
      await entered.promise;
      for (const [index, method] of [
        "mcp/uiValidateInstance",
        "mcp/uiCancelCall",
        "mcp/uiCloseInstance",
      ].entries())
        input.write(JSON.stringify({ id: index + 2, method }) + "\n");
      await received.promise;
      expect(order).toEqual([
        "mcp/uiCallTool",
        "mcp/uiValidateInstance",
        "mcp/uiCancelCall",
        "mcp/uiCloseInstance",
      ]);
    } finally {
      finish.resolve();
      input.end();
      await transport.waitForClose();
    }
  });

  it("preserves ordinary request order and starts app control only after earlier admission", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const controls = Promise.withResolvers<void>();
    const order: string[] = [];
    const transport = new ZCodeProtocolNdjsonConnection({
      input,
      output,
      async handleMessage(message) {
        if (!("method" in message) || !("id" in message)) return;
        order.push(message.method);
        if (message.method === "session/create") {
          started.resolve();
          await finish.promise;
        }
        if (message.method === "mcp/uiCancelCall") controls.resolve();
        return { id: message.id, result: {} };
      },
    });
    transport.start();
    input.write(
      '{"id":1,"method":"session/create"}\n{"id":2,"method":"mcp/uiCancelCall"}\n{"id":3,"method":"session/read"}\n',
    );
    await started.promise;
    await controls.promise;
    expect(order).toEqual(["session/create", "mcp/uiCancelCall"]);
    finish.resolve();
    input.end();
    await transport.waitForClose();
    expect(order).toEqual(["session/create", "mcp/uiCancelCall", "session/read"]);
  });

  it("admits settings catalog reads while a session command is still running", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const reads = Promise.withResolvers<void>();
    const order: string[] = [];
    const transport = new ZCodeProtocolNdjsonConnection({
      input,
      output,
      async handleMessage(message) {
        if (!("method" in message) || !("id" in message)) return;
        const action =
          "params" in message && message.params && typeof message.params === "object"
            ? (message.params as { action?: string }).action
            : undefined;
        const label = action ? `${message.method}:${action}` : message.method;
        order.push(label);
        if (message.method === "session/send") {
          started.resolve();
          await finish.promise;
        }
        if (label === "pi/plugins:search") reads.resolve();
        return { id: message.id, result: {} };
      },
    });
    transport.start();
    try {
      input.write(
        [
          JSON.stringify({ id: 1, method: "session/send" }),
          JSON.stringify({ id: 2, method: "pi/models", params: { action: "get" } }),
          JSON.stringify({ id: 3, method: "pi/plugins", params: { action: "list" } }),
          JSON.stringify({ id: 5, method: "pi/plugins", params: { action: "search" } }),
          JSON.stringify({ id: 4, method: "pi/plugins", params: { action: "checkUpdates" } }),
        ].join("\n") + "\n",
      );
      await started.promise;
      await reads.promise;
      expect(order).toEqual([
        "session/send",
        "pi/models:get",
        "pi/plugins:list",
        "pi/plugins:search",
      ]);
    } finally {
      finish.resolve();
      input.end();
      await transport.waitForClose();
    }
    expect(order).toEqual([
      "session/send",
      "pi/models:get",
      "pi/plugins:list",
      "pi/plugins:search",
      "pi/plugins:checkUpdates",
    ]);
  });

  it("admits native plugin catalog reads while marketplace update is still running", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const reads = Promise.withResolvers<void>();
    const order: string[] = [];
    const transport = new ZCodeProtocolNdjsonConnection({
      input,
      output,
      async handleMessage(message) {
        if (!("method" in message) || !("id" in message)) return;
        order.push(message.method);
        if (message.method === "plugins/marketplace/update") {
          started.resolve();
          await finish.promise;
        }
        if (message.method === "plugins/describe") reads.resolve();
        return { id: message.id, result: {} };
      },
    });
    transport.start();
    try {
      input.write(
        [
          JSON.stringify({ id: 1, method: "plugins/marketplace/update" }),
          JSON.stringify({ id: 2, method: "plugins/list" }),
          JSON.stringify({ id: 3, method: "plugins/overview" }),
          JSON.stringify({ id: 4, method: "plugins/capabilities" }),
          JSON.stringify({ id: 5, method: "plugins/describe" }),
          JSON.stringify({ id: 6, method: "plugins/install" }),
        ].join("\n") + "\n",
      );
      await started.promise;
      await reads.promise;
      expect(order).toEqual([
        "plugins/marketplace/update",
        "plugins/list",
        "plugins/overview",
        "plugins/capabilities",
        "plugins/describe",
      ]);
    } finally {
      finish.resolve();
      input.end();
      await transport.waitForClose();
    }
    expect(order).toEqual([
      "plugins/marketplace/update",
      "plugins/list",
      "plugins/overview",
      "plugins/capabilities",
      "plugins/describe",
      "plugins/install",
    ]);
  });


  it("keeps the source toggle queued behind an in-flight write while the source read passes", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const updateEntered = Promise.withResolvers<void>();
    const releaseUpdate = Promise.withResolvers<void>();
    const toggleEntered = Promise.withResolvers<void>();
    const releaseToggle = Promise.withResolvers<void>();
    const addEntered = Promise.withResolvers<void>();
    const readEntered = Promise.withResolvers<void>();
    const order: string[] = [];
    const transport = new ZCodeProtocolNdjsonConnection({
      input,
      output,
      async handleMessage(message) {
        if (!("method" in message) || !("id" in message)) return;
        order.push(message.method);
        if (message.method === "plugins/marketplace/update") {
          updateEntered.resolve();
          await releaseUpdate.promise;
        }
        if (message.method === "plugins/marketplace/setSourceEnabled") {
          toggleEntered.resolve();
          await releaseToggle.promise;
        }
        if (message.method === "plugins/marketplace/add") addEntered.resolve();
        if (message.method === "plugins/overviewWithSources") readEntered.resolve();
        return { id: message.id, result: {} };
      },
    });
    transport.start();
    try {
      input.write(
        [
          JSON.stringify({ id: 1, method: "plugins/marketplace/update" }),
          // 只读目录紧跟写命令：它只等前一条请求进入 handler，不等它跑完。
          JSON.stringify({ id: 2, method: "plugins/overviewWithSources" }),
          JSON.stringify({ id: 3, method: "plugins/marketplace/setSourceEnabled" }),
          JSON.stringify({ id: 4, method: "plugins/marketplace/add" }),
        ].join("\n") + "\n",
      );
      await updateEntered.promise;
      // 只读的目录查询在写命令在途时仍被旁路，否则设置页会被一次市场写卡住。
      await readEntered.promise;
      expect(order).toEqual(["plugins/marketplace/update", "plugins/overviewWithSources"]);
      // 开关是写命令：前一个市场写没结束前不得进入处理器。
      releaseUpdate.resolve();
      await toggleEntered.promise;
      expect(order).toEqual([
        "plugins/marketplace/update",
        "plugins/overviewWithSources",
        "plugins/marketplace/setSourceEnabled",
      ]);
      // 后一个写也不能越过正在执行的开关。
      expect(order).not.toContain("plugins/marketplace/add");
      releaseToggle.resolve();
      await addEntered.promise;
      expect(order).toEqual([
        "plugins/marketplace/update",
        "plugins/overviewWithSources",
        "plugins/marketplace/setSourceEnabled",
        "plugins/marketplace/add",
      ]);
    } finally {
      releaseUpdate.resolve();
      releaseToggle.resolve();
      input.end();
      await transport.waitForClose();
    }
  });
});

describe("native plugin gui bridge admission", () => {
  it("admits attachment lifecycle and the GUI directory ahead of a session backlog", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const releaseRead = Promise.withResolvers<void>();
    const releaseSend = Promise.withResolvers<void>();
    const entered: Array<string | number> = [];
    const responded: Array<string | number> = [];
    output.on("data", (line: Buffer) => responded.push(JSON.parse(line.toString()).id));
    const transport = new ZCodeProtocolNdjsonConnection({
      input,
      output,
      async handleMessage(message) {
        if (!("method" in message) || !("id" in message)) return;
        entered.push(message.id);
        if (message.id === "read") await releaseRead.promise;
        if (message.id === "send") await releaseSend.promise;
        return { id: message.id, result: {} };
      },
    });
    const target = { workspacePath: "/work" };
    const workspace = { ...target, workspaceKey: "/work" };
    const connection = { attachmentId: "window", connectionGeneration: 1, workspace };
    const owner = { ...connection, clientKind: "desktop" };
    const session = { sessionId: "session" };
    const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
    transport.start();
    try {
      input.write(`${JSON.stringify({ id: "read", method: "session/read", params: session })}\n`);
      await flush();
      expect(entered).toEqual(["read"]);

      input.write(
        [
          { id: "send", method: "session/send", params: { ...session, content: "queued" } },
          {
            id: "attach",
            method: "nativePlugin/attachment",
            params: { ...owner, action: "attach" },
          },
          {
            id: "change",
            method: "nativePlugin/directoryChanged",
            params: { workspace },
          },
          {
            id: "directory",
            method: "nativePlugin/gui",
            params: { ...owner, operation: { kind: "listContributions", workspace: target } },
          },
          { id: "stop", method: "session/stop", params: session },
          {
            id: "mutate",
            method: "plugins/setEnabled",
            params: { workspace, pluginId: "plugin", enabled: false },
          },
          {
            id: "open",
            method: "nativePlugin/gui",
            params: {
              ...owner,
              operation: {
                kind: "openSurface",
                workspace: target,
                pluginId: "plugin",
                surfaceId: "panel",
              },
            },
          },
          {
            id: "detach",
            method: "nativePlugin/attachment",
            params: { ...connection, action: "detach" },
          },
        ]
          .map((frame) => `${JSON.stringify(frame)}\n`)
          .join(""),
      );
      await flush();
      expect([...entered]).toEqual(["read", "attach", "change", "directory", "detach"]);
      expect(responded).toEqual(["attach", "change", "directory", "detach"]);

      releaseRead.resolve();
      await flush();
      expect(entered).toEqual(["read", "attach", "change", "directory", "detach", "send", "stop"]);
    } finally {
      releaseRead.resolve();
      releaseSend.resolve();
      input.end();
      await transport.waitForClose();
    }
    expect(entered).toEqual([
      "read",
      "attach",
      "change",
      "directory",
      "detach",
      "send",
      "stop",
      "mutate",
      "open",
    ]);
  });

  it("waits for earlier queued and in-flight native plugin writes, not the remaining session FIFO", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const session = Promise.withResolvers<void>();
    const disable = Promise.withResolvers<void>();
    const uninstall = Promise.withResolvers<void>();
    const configure = Promise.withResolvers<void>();
    const backlog = Promise.withResolvers<void>();
    const entered: Array<string | number> = [];
    const responded: Array<string | number> = [];
    output.on("data", (line: Buffer) => responded.push(JSON.parse(line.toString()).id));
    const transport = new ZCodeProtocolNdjsonConnection({
      input,
      output,
      async handleMessage(message) {
        if (!("method" in message) || !("id" in message)) return;
        entered.push(message.id);
        if (message.id === "session") await session.promise;
        if (message.id === "disable") await disable.promise;
        if (message.id === "uninstall") await uninstall.promise;
        if (message.id === "configure") await configure.promise;
        if (message.id === "backlog") await backlog.promise;
        return { id: message.id, result: {} };
      },
    });
    const target = { workspacePath: "/work" };
    const workspace = { ...target, workspaceKey: "/work" };
    const owner = {
      attachmentId: "window",
      connectionGeneration: 1,
      clientKind: "desktop",
      workspace,
    };
    const directory = {
      method: "nativePlugin/gui",
      params: { ...owner, operation: { kind: "listContributions", workspace: target } },
    };
    const send = (...frames: { id: string; method: string; params?: unknown }[]) =>
      input.write(frames.map((frame) => `${JSON.stringify(frame)}\n`).join(""));
    const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
    transport.start();
    try {
      send(
        { id: "session", method: "session/read" },
        {
          id: "disable",
          method: "plugins/setEnabled",
          params: { workspace, pluginId: "plugin", enabled: false },
        },
        {
          id: "uninstall",
          method: "plugins/uninstall",
          params: { workspace, pluginId: "plugin" },
        },
      );
      await flush();
      expect(entered).toEqual(["session"]);

      session.resolve();
      await flush();
      expect(entered).toEqual(["session", "disable"]);
      send(
        { id: "backlog", method: "session/send" },
        {
          id: "attach",
          method: "nativePlugin/attachment",
          params: { ...owner, action: "attach" },
        },
        { id: "change", method: "nativePlugin/directoryChanged", params: { workspace } },
        { id: "directory", ...directory },
        {
          id: "configure",
          method: "nativePlugin/page",
          params: {
            kind: "configureSettingsPage",
            workspace: target,
            connectionAttachmentId: owner.attachmentId,
            connectionGeneration: owner.connectionGeneration,
            instanceId: "settings-page",
            scope: "workspace",
            options: { enabled: true },
          },
        },
        { id: "configured-directory", ...directory },
        {
          id: "install",
          method: "plugins/installLocal",
          params: { workspace, path: "/plugin" },
        },
      );
      await flush();
      expect([...entered]).toEqual(["session", "disable", "attach", "change"]);

      disable.resolve();
      await flush();
      expect([...entered]).toEqual(["session", "disable", "attach", "change", "uninstall"]);

      uninstall.resolve();
      await flush();
      expect(entered).toContain("backlog");
      expect(entered).toContain("configure");
      expect(entered).not.toContain("configured-directory");
      const beforeSave = ["session", "attach", "change", "disable", "uninstall", "directory"];
      expect([...responded]).toEqual(beforeSave);

      configure.resolve();
      await flush();
      expect(responded).toEqual([...beforeSave, "configure", "configured-directory"]);
    } finally {
      session.resolve();
      disable.resolve();
      uninstall.resolve();
      configure.resolve();
      backlog.resolve();
      input.end();
      await transport.waitForClose();
    }
    expect(responded.slice(-2)).toEqual(["backlog", "install"]);
  });

  it("drains short attachment and write-ordered directory responses after EOF", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const responded: Array<string | number> = [];
    output.on("data", (line: Buffer) => responded.push(JSON.parse(line.toString()).id));
    const transport = new ZCodeProtocolNdjsonConnection({
      input,
      output,
      async handleMessage(message) {
        if (!("method" in message) || !("id" in message)) return;
        await new Promise<void>((resolve) => setImmediate(resolve));
        return { id: message.id, result: { status: "ok" } };
      },
    });
    const target = { workspacePath: "/work" };
    const workspace = { ...target, workspaceKey: "/work" };
    const owner = {
      attachmentId: "window",
      clientKind: "desktop",
      connectionGeneration: 1,
      workspace,
    };
    transport.start();
    input.end(
      [
        {
          id: "attach",
          method: "nativePlugin/attachment",
          params: { ...owner, action: "attach" },
        },
        {
          id: "disable",
          method: "plugins/setEnabled",
          params: { workspace, pluginId: "plugin", enabled: false },
        },
        {
          id: "directory",
          method: "nativePlugin/gui",
          params: { ...owner, operation: { kind: "listContributions", workspace: target } },
        },
      ]
        .map((frame) => JSON.stringify(frame))
        .join("\n"),
    );
    await transport.waitForClose();
    expect(responded).toEqual(["attach", "disable", "directory"]);
  });

  it("lets attachment detach and surface unsubscribe through while a gui call is pending", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const detachReceived = Promise.withResolvers<void>();
    const unsubReceived = Promise.withResolvers<void>();
    const order: string[] = [];
    const gui = "nativePlugin/gui";
    const attachment = "nativePlugin/attachment";
    const transport = new ZCodeProtocolNdjsonConnection({
      input,
      output,
      async handleMessage(message) {
        if (!("method" in message) || !("id" in message)) return;
        const kind =
          "params" in message && message.params && typeof message.params === "object"
            ? (message.params as { operation?: { kind?: string } }).operation?.kind
            : undefined;
        const action =
          "params" in message && message.params && typeof message.params === "object"
            ? (message.params as { action?: string }).action
            : undefined;
        order.push([message.method, kind ?? action ?? ""].join(":"));
        if (message.method === gui && kind === "call") {
          entered.resolve();
          await finish.promise;
        }
        if (message.method === attachment && action === "detach") detachReceived.resolve();
        if (message.method === gui && kind === "unsubscribeSurface") unsubReceived.resolve();
        return { id: message.id, result: {} };
      },
    });
    transport.start();
    try {
      input.write(JSON.stringify({ id: 1, method: gui, params: { operation: { kind: "call" } } }) + "\n");
      await entered.promise;
      input.write(
        JSON.stringify({ id: 2, method: attachment, params: { action: "detach" } }) + "\n",
      );
      input.write(JSON.stringify({ id: 3, method: gui, params: { operation: { kind: "unsubscribeSurface" } } }) + "\n");
      await Promise.all([detachReceived.promise, unsubReceived.promise]);
      expect(order).toEqual([
        `${gui}:call`,
        `${attachment}:detach`,
        `${gui}:unsubscribeSurface`,
      ]);
    } finally {
      finish.resolve();
      input.end();
      await transport.waitForClose();
    }
  });

  it("keeps gui openSurface in the ordinary queue", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const order: string[] = [];
    const gui = "nativePlugin/gui";
    const transport = new ZCodeProtocolNdjsonConnection({
      input,
      output,
      async handleMessage(message) {
        if (!("method" in message) || !("id" in message)) return;
        const kind =
          "params" in message && message.params && typeof message.params === "object"
            ? (message.params as { operation?: { kind?: string } }).operation?.kind
            : undefined;
        order.push([message.method, kind ?? ""].join(":"));
        if (message.method === "session/read") {
          started.resolve();
          await finish.promise;
        }
        return { id: message.id, result: {} };
      },
    });
    transport.start();
    try {
      input.write(
        [
          JSON.stringify({ id: 1, method: "session/read" }),
          JSON.stringify({ id: 2, method: gui, params: { operation: { kind: "openSurface" } } }),
          JSON.stringify({ id: 3, method: gui, params: { operation: { kind: "unsubscribeSurface" } } }),
        ].join("\n") + "\n",
      );
      await started.promise;
      expect(order).toEqual(["session/read:"]);
    } finally {
      finish.resolve();
      input.end();
      await transport.waitForClose();
    }
    expect(order).toEqual([`session/read:`, `${gui}:openSurface`, `${gui}:unsubscribeSurface`]);
  });
});

describe("session/subagents NDJSON admission", () => {
  it.each(["ready", "not ready", "legacy"] as const)(
    "preserves the ordinary FIFO with a %s directory lane",
    async (mode) => {
      const input = new PassThrough();
      const output = new PassThrough();
      const release = Promise.withResolvers<void>();
      const entered: Array<string | number> = [];
      const responses: Array<{ id: number; error?: { message: string } }> = [];
      output.on("data", (line: Buffer) => responses.push(JSON.parse(line.toString())));
      const transport = new ZCodeProtocolNdjsonConnection({
        input,
        output,
        ...(mode === "legacy" ? {} : { isPiSubagentDirectoryReady: () => mode === "ready" }),
        async handleMessage(message) {
          if (!("method" in message) || !("id" in message)) return;
          entered.push(message.id);
          if (message.id === 1) await release.promise;
          return { id: message.id, result: {} };
        },
      });
      transport.start();
      try {
        input.write(
          '{"id":1,"method":"session/send"}\n{"id":2,"method":"session/read"}\n{"id":3,"method":"session/subagents","params":{"sessionId":"parent"}}\n',
        );
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(entered).toEqual(mode === "ready" ? [1, 3] : [1]);
        expect(responses.map(({ id }) => id)).toEqual(mode === "legacy" ? [] : [3]);
        if (mode === "not ready") expect(responses[0]?.error?.message).toMatch(/not ready/i);
      } finally {
        release.resolve();
        input.end();
        await transport.waitForClose();
      }
      expect(responses.map(({ id }) => id)).toEqual(mode === "legacy" ? [1, 2, 3] : [3, 1, 2]);
    },
  );

  it("bounds in-flight reads, reuses a released slot and suppresses late writes after abort", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const controller = new AbortController();
    const reads = new Map<string | number, PromiseWithResolvers<void>>();
    const responses: Array<{ id: number; error?: { message: string } }> = [];
    const closed: Error[] = [];
    output.on("data", (line: Buffer) => responses.push(JSON.parse(line.toString())));
    const transport = new ZCodeProtocolNdjsonConnection({
      input,
      output,
      signal: controller.signal,
      isPiSubagentDirectoryReady: () => true,
      onTransportClosed: (error) => closed.push(error),
      async handleMessage(message) {
        if (!("method" in message) || !("id" in message)) return;
        const release = Promise.withResolvers<void>();
        reads.set(message.id, release);
        await release.promise;
        return { id: message.id, result: {} };
      },
    });
    const send = (id: number) =>
      input.write(`${JSON.stringify({ id, method: "session/subagents" })}\n`);
    const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
    transport.start();
    try {
      for (let id = 1; id <= 5; id += 1) send(id);
      await flush();
      expect([...reads.keys()]).toEqual([1, 2, 3, 4]);
      expect(responses).toEqual([
        { id: 5, error: expect.objectContaining({ message: expect.stringMatching(/busy/i) }) },
      ]);
      reads.get(1)?.resolve();
      await flush();
      send(6);
      await flush();
      expect([...reads.keys()]).toEqual([1, 2, 3, 4, 6]);
    } finally {
      controller.abort();
      await transport.waitForClose();
      for (const read of reads.values()) read.resolve();
      input.end();
      await flush();
    }
    expect(closed).toHaveLength(1);
    expect(responses.map(({ id }) => id)).toEqual([5, 1]);
  });
});

describe("NDJSON 字节边界", () => {
  it("中文被切在字节中间时不产生 U+FFFD", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const received = Promise.withResolvers<string>();
    const transport = new ZCodeProtocolNdjsonConnection({
      input,
      output,
      async handleMessage(message) {
        if ("method" in message && typeof message.method === "string") {
          received.resolve(message.method);
        }
        return undefined;
      },
    });
    transport.start();
    try {
      const method = "会话/发送中文";
      const bytes = Buffer.from(`${JSON.stringify({ id: 1, method })}\n`, "utf8");
      // 切点落在「会」字的 UTF-8 序列中间：toString("utf8") 会在这里产出 U+FFFD。
      const cut = bytes.indexOf(Buffer.from("会", "utf8")) + 1;
      expect(cut).toBeGreaterThan(0);
      input.write(bytes.subarray(0, cut));
      input.write(bytes.subarray(cut));
      await expect(received.promise).resolves.toBe(method);
    } finally {
      input.end();
    }
  });

  it("emoji 跨分片完好且不丢行", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const methods: string[] = [];
    const allReceived = Promise.withResolvers<void>();
    const transport = new ZCodeProtocolNdjsonConnection({
      input,
      output,
      async handleMessage(message) {
        if ("method" in message && typeof message.method === "string") {
          methods.push(message.method);
          if (methods.length === 2) allReceived.resolve();
        }
        return undefined;
      },
    });
    transport.start();
    try {
      const payload = Buffer.from(
        `${JSON.stringify({ id: 1, method: "🎉first" })}\n${JSON.stringify({ id: 2, method: "second" })}\n`,
        "utf8",
      );
      // 每 3 字节喂一次，保证 emoji（4 字节）和中文都会被切开。
      for (let offset = 0; offset < payload.length; offset += 3) {
        input.write(payload.subarray(offset, Math.min(offset + 3, payload.length)));
      }
      await allReceived.promise;
      expect(methods).toEqual(["🎉first", "second"]);
    } finally {
      input.end();
    }
  });

  it("末尾无换行的残留行在 close 时仍被派发", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const received = Promise.withResolvers<string>();
    const transport = new ZCodeProtocolNdjsonConnection({
      input,
      output,
      async handleMessage(message) {
        if ("method" in message && typeof message.method === "string") {
          received.resolve(message.method);
        }
        return undefined;
      },
    });
    transport.start();
    input.write(JSON.stringify({ id: 1, method: "tail/中文" }));
    input.end();
    await expect(received.promise).resolves.toBe("tail/中文");
  });
});

describe("native plugin page settings admission", () => {
  it("admits subscribe, offer, ack and release while a session command is still running", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const settingsDone = Promise.withResolvers<void>();
    const order: string[] = [];
    const settings = "nativePlugin/pageSettings";
    const transport = new ZCodeProtocolNdjsonConnection({
      input,
      output,
      async handleMessage(message) {
        if (!("method" in message) || !("id" in message)) return;
        const action =
          "params" in message && message.params && typeof message.params === "object"
            ? (message.params as { action?: string }).action
            : undefined;
        order.push([message.method, action ?? ""].join(":"));
        if (message.method === "session/send") {
          started.resolve();
          await finish.promise;
        }
        if (message.method === settings && action === "release") settingsDone.resolve();
        return { id: message.id, result: {} };
      },
    });
    transport.start();
    try {
      // 设置帧由 CLI 实例注册表独占排序：排在模型回合后面会让在途槽位永远放不出来。
      input.write(
        [
          JSON.stringify({ id: 1, method: "session/send" }),
          JSON.stringify({ id: 2, method: settings, params: { action: "subscribe" } }),
          JSON.stringify({ id: 3, method: settings, params: { action: "offer" } }),
          JSON.stringify({ id: 4, method: settings, params: { action: "ack" } }),
          JSON.stringify({ id: 5, method: settings, params: { action: "release" } }),
          JSON.stringify({ id: 6, method: "session/read" }),
        ].join("\n") + "\n",
      );
      await started.promise;
      await settingsDone.promise;
      expect(order).toEqual([
        "session/send:",
        `${settings}:subscribe`,
        `${settings}:offer`,
        `${settings}:ack`,
        `${settings}:release`,
      ]);
    } finally {
      finish.resolve();
      input.end();
      await transport.waitForClose();
    }
    expect(order).toEqual([
      "session/send:",
      `${settings}:subscribe`,
      `${settings}:offer`,
      `${settings}:ack`,
      `${settings}:release`,
      "session/read:",
    ]);
  });
});

describe("native plugin panel observation admission", () => {
  it("does not let a parked pollEvents hold detach or session close", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const detachReceived = Promise.withResolvers<void>();
    const closeReceived = Promise.withResolvers<void>();
    const order: string[] = [];
    const gui = "nativePlugin/gui";
    const attachment = "nativePlugin/attachment";
    const transport = new ZCodeProtocolNdjsonConnection({
      input,
      output,
      async handleMessage(message) {
        if (!("method" in message) || !("id" in message)) return;
        const params =
          "params" in message && message.params && typeof message.params === "object"
            ? (message.params as { operation?: { kind?: string }; action?: string })
            : undefined;
        order.push([message.method, params?.operation?.kind ?? params?.action ?? ""].join(":"));
        if (message.method === gui && params?.operation?.kind === "pollEvents") {
          entered.resolve();
          await finish.promise;
        }
        if (message.method === attachment && params?.action === "detach") detachReceived.resolve();
        if (message.method === "session/close") closeReceived.resolve();
        return { id: message.id, result: { status: "events", sequence: 0, events: [] } };
      },
    });
    transport.start();
    try {
      input.write(
        JSON.stringify({ id: 1, method: gui, params: { operation: { kind: "pollEvents" } } }) + "\n",
      );
      await entered.promise;
      input.write(
        JSON.stringify({ id: 2, method: attachment, params: { action: "detach" } }) + "\n",
      );
      input.write(JSON.stringify({ id: 3, method: "session/close" }) + "\n");
      await Promise.all([detachReceived.promise, closeReceived.promise]);
      expect(order).toEqual([`${gui}:pollEvents`, `${attachment}:detach`, "session/close:"]);
      input.end();
      await transport.waitForClose();
    } finally {
      finish.resolve();
      input.end();
    }
  });
});
