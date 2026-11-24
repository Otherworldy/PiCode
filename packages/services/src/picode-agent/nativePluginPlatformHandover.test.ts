import { encodePluginPlatformHandoverBytes } from "@picode/shared";
import { describe, expect, it, vi } from "vitest";
import {
  createPluginFileReferenceOwner,
  type PluginFileReferenceScope,
  type PluginFileReferenceStoragePort,
  type PluginFileReferenceWorkspaceFilePort,
} from "./nativePluginFileReferences.js";
import {
  createPluginPlatformHandover,
  type PluginPlatformSelectionAttachmentBinding,
  type PluginPlatformSelectionConnection,
  type PluginPlatformSelectionInstance,
} from "./nativePluginPlatformHandover.js";
import { createPluginPlatformSelectionOwner } from "./nativePluginPlatformSelection.js";

const encoder = new TextEncoder();

const DESKTOP_SCOPE: PluginFileReferenceScope = {
  hostId: "host-a",
  attachmentId: "attachment-desktop",
  connectionGeneration: 1,
  clientKind: "desktop",
  workspaceKey: "/work/app",
};

const MOBILE_SCOPE: PluginFileReferenceScope = {
  hostId: "host-a",
  attachmentId: "attachment-mobile",
  connectionGeneration: 1,
  clientKind: "mobile",
  workspaceKey: "/work/app",
};

const DESKTOP_CONNECTION: PluginPlatformSelectionConnection = {
  attachmentId: "attachment-desktop",
  connectionGeneration: 1,
  clientKind: "desktop",
};

const MOBILE_CONNECTION: PluginPlatformSelectionConnection = {
  attachmentId: "attachment-mobile",
  connectionGeneration: 1,
  clientKind: "mobile",
};

const INSTANCE: PluginPlatformSelectionInstance = {
  pluginId: "plugin-a",
  instanceId: "instance-a",
  surface: "page",
  bindingId: "binding-a",
  bindingGeneration: 1,
};

function fixture(
  options: {
    bindings?: Map<string, PluginPlatformSelectionAttachmentBinding | null>;
    workspaceRead?: PluginFileReferenceWorkspaceFilePort["read"];
    verify?: (input: { instance: PluginPlatformSelectionInstance }) => boolean;
    authorizeReference?: () => boolean;
  } = {},
) {
  const blobs = new Map<string, Uint8Array>();
  const storage: PluginFileReferenceStoragePort = {
    async put({ bytes }) {
      const blobId = `blob-${blobs.size + 1}`;
      blobs.set(blobId, bytes);
      return { blobId };
    },
    async read(blobId) {
      return blobs.get(blobId) ?? null;
    },
    async remove(blobId) {
      blobs.delete(blobId);
    },
  };
  const reads: Array<{ workspaceRoot: string; path: string; maxBytes: number }> = [];
  const workspaceFiles: PluginFileReferenceWorkspaceFilePort = {
    read:
      options.workspaceRead ??
      (async (input) => {
        reads.push(input);
        return {
          bytes: encoder.encode("export const value = 1;\n"),
          displayName: "index.ts",
          status: "read",
        };
      }),
  };
  const bindings =
    options.bindings ??
    new Map<string, PluginPlatformSelectionAttachmentBinding | null>([
      [DESKTOP_CONNECTION.attachmentId, { scope: DESKTOP_SCOPE, workspaceRoot: "/work/app" }],
      [MOBILE_CONNECTION.attachmentId, { scope: MOBILE_SCOPE }],
    ]);
  const references = createPluginFileReferenceOwner({
    storage,
    workspaceFiles,
    authorize: async () => options.authorizeReference?.() ?? true,
  });
  let at = 1_000;
  const selections = createPluginPlatformSelectionOwner({
    verify: async (input) => options.verify?.(input) ?? true,
    now: () => at,
  });
  const handover = createPluginPlatformHandover({
    selections,
    references,
    resolveAttachment: (connection) => bindings.get(connection.attachmentId) ?? null,
  });

  return {
    handover,
    references,
    selections,
    reads,
    blobs,
    advance: (ms: number) => {
      at += ms;
    },
    async issueDesktop() {
      const issued = await selections.issue({
        scope: DESKTOP_SCOPE,
        instance: INSTANCE,
        source: "workspace",
      });
      if (issued.status !== "issued") throw new Error("expected issued");
      return issued.ticket.ticketId;
    },
    async issueMobile() {
      const issued = await selections.issue({
        scope: MOBILE_SCOPE,
        instance: INSTANCE,
        source: "client-device",
      });
      if (issued.status !== "issued") throw new Error("expected issued");
      return issued.ticket.ticketId;
    },
  };
}

describe("桌面工作区来源", () => {
  it("绝对路径只交给 Host 读取端口，引用来源是 workspace", async () => {
    const { handover, reads, issueDesktop } = fixture();
    const ticketId = await issueDesktop();
    const result = await handover.handover({
      connection: DESKTOP_CONNECTION,
      request: {
        ticketId,
        selection: { source: "workspace", path: "/work/app/src/index.ts" },
      },
    });
    expect(result.status).toBe("handed-over");
    if (result.status !== "handed-over") return;
    expect(result.reference.source).toBe("workspace");
    expect(result.reference.displayName).toBe("index.ts");
    expect(reads).toEqual([
      { workspaceRoot: "/work/app", path: "/work/app/src/index.ts", maxBytes: expect.any(Number) },
    ]);
    expect(JSON.stringify(result.reference)).not.toContain("/work/app");
  });

  it("远端工作区没有本地根：在读取之前就拒绝", async () => {
    const remoteScope: PluginFileReferenceScope = {
      ...DESKTOP_SCOPE,
      workspaceKey: "remote:/repo",
    };
    const { handover, reads, selections } = fixture({
      bindings: new Map([[DESKTOP_CONNECTION.attachmentId, { scope: remoteScope }]]),
    });
    const issued = await selections.issue({
      scope: remoteScope,
      instance: INSTANCE,
      source: "workspace",
    });
    if (issued.status !== "issued") throw new Error("expected issued");
    const result = await handover.handover({
      connection: DESKTOP_CONNECTION,
      request: {
        ticketId: issued.ticket.ticketId,
        selection: { source: "workspace", path: "/work/app/secret.txt" },
      },
    });
    expect(result).toEqual({ status: "rejected", reason: "target-outside-workspace" });
    expect(reads).toHaveLength(0);
  });

  it("工作区越界、非普通文件与超限原样上抛", async () => {
    for (const reason of [
      "target-outside-workspace",
      "target-not-regular-file",
      "target-too-large",
    ] as const) {
      const { handover, issueDesktop } = fixture({
        workspaceRead: async () => ({ status: "rejected", reason }),
      });
      const ticketId = await issueDesktop();
      expect(
        await handover.handover({
          connection: DESKTOP_CONNECTION,
          request: { ticketId, selection: { source: "workspace", path: "/work/app/big.bin" } },
        }),
      ).toEqual({ status: "rejected", reason });
    }
  });
});

describe("手机本机来源", () => {
  it("字节与清洗后的展示名进入引用", async () => {
    const { handover, issueMobile, blobs } = fixture();
    const ticketId = await issueMobile();
    const bytes = encoder.encode("phone bytes");
    const result = await handover.handover({
      connection: MOBILE_CONNECTION,
      request: {
        ticketId,
        selection: {
          base64: encodePluginPlatformHandoverBytes(bytes),
          contentLength: bytes.byteLength,
          displayName: "../../etc/passwd\u0000.png",
          source: "client-device",
        },
      },
    });
    expect(result.status).toBe("handed-over");
    if (result.status !== "handed-over") return;
    expect(result.reference.source).toBe("client-device");
    expect(result.reference.displayName).toBe("passwd.png");
    expect(Array.from(blobs.values())).toEqual([bytes]);
  });

  it("来源与票据不一致按 source-mismatch 拒绝且不产生引用", async () => {
    const { handover, issueDesktop, blobs } = fixture();
    const ticketId = await issueDesktop();
    const result = await handover.handover({
      connection: DESKTOP_CONNECTION,
      request: {
        ticketId,
        selection: { base64: "", contentLength: 0, displayName: "a.png", source: "client-device" },
      },
    });
    expect(result).toEqual({ status: "rejected", reason: "source-mismatch" });
    expect(blobs.size).toBe(0);
  });
});

describe("连接与票据绑定", () => {
  it("未认证连接按 attachment-not-attested 拒绝，票据不被消耗", async () => {
    const thrower = fixture();
    const ticketId = await thrower.issueDesktop();
    expect(
      await thrower.handover.handover({
        connection: { ...DESKTOP_CONNECTION, attachmentId: "attachment-unknown" },
        request: { ticketId, selection: { source: "workspace", path: "/work/app/a.ts" } },
      }),
    ).toEqual({ status: "rejected", reason: "attachment-not-attested" });
    expect(
      await thrower.handover.handover({
        connection: DESKTOP_CONNECTION,
        request: { ticketId, selection: { source: "workspace", path: "/work/app/a.ts" } },
      }),
    ).toMatchObject({ status: "handed-over" });
  });

  it("申报的连接代次不算数：scope 由 Host 从绑定重新推导", async () => {
    const { handover, issueDesktop } = fixture({
      bindings: new Map([
        [DESKTOP_CONNECTION.attachmentId, { scope: DESKTOP_SCOPE, workspaceRoot: "/work/app" }],
      ]),
    });
    const ticketId = await issueDesktop();
    const result = await handover.handover({
      connection: { ...DESKTOP_CONNECTION, connectionGeneration: 2 },
      request: { ticketId, selection: { source: "workspace", path: "/work/app/a.ts" } },
    });
    // 代次只影响引用作用域：绑定里仍是第 1 代，票据与绑定一致，因此可以交接。
    expect(result).toMatchObject({ status: "handed-over" });
  });

  it("未知、已用与过期票据都按票据原因上抛", async () => {
    const { handover, issueDesktop, advance } = fixture();

    expect(
      await handover.handover({
        connection: DESKTOP_CONNECTION,
        request: {
          ticketId: "U".repeat(43),
          selection: { source: "workspace", path: "/work/app/a.ts" },
        },
      }),
    ).toEqual({ status: "rejected", reason: "ticket-unknown" });

    const used = await issueDesktop();
    const frame = {
      ticketId: used,
      selection: { source: "workspace", path: "/work/app/a.ts" } as const,
    };
    expect(
      await handover.handover({ connection: DESKTOP_CONNECTION, request: frame }),
    ).toMatchObject({ status: "handed-over" });
    expect(await handover.handover({ connection: DESKTOP_CONNECTION, request: frame })).toEqual({
      status: "rejected",
      reason: "ticket-used",
    });

    const expiring = await issueDesktop();
    advance(120_000);
    expect(
      await handover.handover({
        connection: DESKTOP_CONNECTION,
        request: {
          ticketId: expiring,
          selection: { source: "workspace", path: "/work/app/a.ts" },
        },
      }),
    ).toEqual({ status: "rejected", reason: "ticket-expired" });
  });

  it("实例在签发后失效：交接按 instance-not-authorized 拒绝", async () => {
    let live = true;
    const { handover, issueDesktop } = fixture({ verify: () => live });
    const ticketId = await issueDesktop();
    live = false;
    expect(
      await handover.handover({
        connection: DESKTOP_CONNECTION,
        request: { ticketId, selection: { source: "workspace", path: "/work/app/a.ts" } },
      }),
    ).toEqual({ status: "rejected", reason: "instance-not-authorized" });
  });

  it("绑定 scope 与票据不一致按 attachment-mismatch 拒绝", async () => {
    const { handover, selections, references } = fixture({
      bindings: new Map([
        [
          DESKTOP_CONNECTION.attachmentId,
          // 同一附件但工作区 key 不同：票据必须与真实绑定逐字段相等才能兑换。
          {
            scope: { ...DESKTOP_SCOPE, workspaceKey: "/work/other" },
            workspaceRoot: "/work/other",
          },
        ],
      ]),
    });
    const issued = await selections.issue({
      scope: DESKTOP_SCOPE,
      instance: INSTANCE,
      source: "workspace",
    });
    if (issued.status !== "issued") throw new Error("expected issued");
    void references;
    expect(
      await handover.handover({
        connection: DESKTOP_CONNECTION,
        request: {
          ticketId: issued.ticket.ticketId,
          selection: { source: "workspace", path: "/work/other/a.ts" },
        },
      }),
    ).toEqual({ status: "rejected", reason: "attachment-mismatch" });
  });
});

describe("拒绝顺序与不泄露", () => {
  it("形状不合格的帧不消耗票据", async () => {
    const { handover, issueDesktop, reads } = fixture();
    const ticketId = await issueDesktop();
    for (const request of [
      { ticketId, selection: { source: "workspace", path: "/work/app/a.ts" }, workspaceKey: "/x" },
      { ticketId, selection: { source: "workspace", path: "/work/app/a.ts", pluginId: "evil" } },
      { ticketId, selection: { source: "workspace" } },
      { ticketId: "short", selection: { source: "workspace", path: "/work/app/a.ts" } },
    ]) {
      expect(await handover.handover({ connection: DESKTOP_CONNECTION, request })).toEqual({
        status: "rejected",
        reason: "invalid-request",
      });
    }
    expect(reads).toHaveLength(0);
    expect(
      await handover.handover({
        connection: DESKTOP_CONNECTION,
        request: { ticketId, selection: { source: "workspace", path: "/work/app/a.ts" } },
      }),
    ).toMatchObject({ status: "handed-over" });
  });

  it("引用所有者的授权失败与失稳原样上抛", async () => {
    const unauthorized = fixture({ authorizeReference: () => false });
    const ticketId = await unauthorized.issueDesktop();
    expect(
      await unauthorized.handover.handover({
        connection: DESKTOP_CONNECTION,
        request: { ticketId, selection: { source: "workspace", path: "/work/app/a.ts" } },
      }),
    ).toEqual({ status: "rejected", reason: "attachment-not-authorized" });

    const failedRead = fixture({
      workspaceRead: async () => {
        throw new Error("disk offline");
      },
    });
    const failedTicket = await failedRead.issueDesktop();
    expect(
      await failedRead.handover.handover({
        connection: DESKTOP_CONNECTION,
        request: {
          ticketId: failedTicket,
          selection: { source: "workspace", path: "/work/app/a.ts" },
        },
      }),
    ).toEqual({ status: "failed", reason: "source-read-failed" });
  });

  it("resolveAttachment 抛错按 attachment-not-attested 拒绝", async () => {
    const references = createPluginFileReferenceOwner({
      storage: {
        async put() {
          return { blobId: "blob-1" };
        },
        async read() {
          return null;
        },
        async remove() {},
      },
      workspaceFiles: { read: vi.fn() },
      authorize: async () => true,
    });
    const selections = createPluginPlatformSelectionOwner({ verify: async () => true });
    const handover = createPluginPlatformHandover({
      references,
      selections,
      resolveAttachment: () => {
        throw new Error("registry offline");
      },
    });
    expect(
      await handover.handover({
        connection: DESKTOP_CONNECTION,
        request: { ticketId: "A".repeat(43), selection: { source: "workspace", path: "/a" } },
      }),
    ).toEqual({ status: "rejected", reason: "attachment-not-attested" });
  });

  it("交接成功后字节可从引用所有者读回，且回执不含路径", async () => {
    const { handover, references, issueDesktop } = fixture();
    const ticketId = await issueDesktop();
    const result = await handover.handover({
      connection: DESKTOP_CONNECTION,
      request: { ticketId, selection: { source: "workspace", path: "/work/app/src/index.ts" } },
    });
    if (result.status !== "handed-over") throw new Error("expected handed-over");
    const read = await references.read({
      scope: DESKTOP_SCOPE,
      referenceId: result.reference.referenceId,
    });
    expect(read.status).toBe("read");
    if (read.status !== "read") return;
    expect(new TextDecoder().decode(read.bytes)).toContain("export const value");
  });
});
