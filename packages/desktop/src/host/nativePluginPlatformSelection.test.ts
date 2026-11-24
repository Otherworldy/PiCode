import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  pluginPlatformSelectionSourceMatchesClient,
  type ZCodeNativePluginOpenWorkspaceFileResult,
  type ZCodeNativePluginSelectionHandoverResult,
  type ZCodeNativePluginSelectionTicketResult,
  type ZCodeWorkspaceRef,
} from "@picode/shared";
import type {
  NativePluginAttachmentOutcome,
  PluginFileReferenceStoragePort,
} from "@picode/services";
import {
  createNativePluginPlatformSelection,
  createNativePluginPlatformSelectionForAttachment,
  type NativePluginPlatformSelectionAttachmentPort,
  type NativePluginPlatformSelectionAttestation,
  type NativePluginPlatformSelectionFacade,
} from "./nativePluginPlatformSelection.js";

const workspaces: string[] = [];

afterEach(async () => {
  await Promise.all(workspaces.splice(0).map((path) => rm(path, { force: true, recursive: true })));
});

async function tempWorkspace() {
  const root = await mkdtemp(join(tmpdir(), "picode-platform-selection-"));
  workspaces.push(root);
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(join(root, "src", "index.ts"), "export const value = 1;\n");
  await writeFile(join(root, "src", "big.bin"), "0123456789");
  return root;
}

/** 插件只给实例句柄：绑定身份必须由 CLI 复核帧解析。 */
const HANDLE = {
  pluginId: "plugin-a",
  instanceId: "page-instance-a",
  surface: "page",
} as const;

const ATTESTED_INSTANCE = { ...HANDLE, bindingId: "binding-a", bindingGeneration: 4 } as const;

const CONNECTION = {
  attachmentId: "attachment-desktop",
  connectionGeneration: 7,
  clientKind: "desktop" as const,
};

type TicketFrame = Parameters<NativePluginPlatformSelectionAttestation["ticket"]>[0];
type HandoverFrame = Parameters<NativePluginPlatformSelectionAttestation["handover"]>[0];
type OpenFrame = Parameters<NativePluginPlatformSelectionAttestation["open"]>[0];

/** 假 CLI：三条帧都无状态，只回答这一次的事实。 */
function attestation(
  options: {
    ticket?: (input: TicketFrame) => ZCodeNativePluginSelectionTicketResult;
    handover?: (input: HandoverFrame) => ZCodeNativePluginSelectionHandoverResult;
    open?: (input: OpenFrame) => ZCodeNativePluginOpenWorkspaceFileResult;
  } = {},
) {
  const tickets: TicketFrame[] = [];
  const handovers: HandoverFrame[] = [];
  const opens: OpenFrame[] = [];
  const port: NativePluginPlatformSelectionAttestation = {
    async ticket(input) {
      tickets.push(input);
      if (options.ticket) return options.ticket(input);
      // 与 CLI 同形：空白 Host 标识与反配来源都不背书。
      if (input.hostId.trim().length === 0)
        return { status: "rejected", reason: "invalid-request" };
      if (!pluginPlatformSelectionSourceMatchesClient(input.source, "desktop")) {
        return { status: "rejected", reason: "source-mismatch" };
      }
      return { status: "attested", instance: ATTESTED_INSTANCE };
    },
    async handover(input) {
      handovers.push(input);
      return options.handover?.(input) ?? { status: "attested" };
    },
    async open(input) {
      opens.push(input);
      return options.open?.(input) ?? { status: "authorized" };
    },
  };
  return { handovers, opens, port, tickets };
}

function facadeFor(
  workspacePath: string,
  overrides: Record<string, unknown> = {},
): NativePluginPlatformSelectionFacade {
  return {
    hostId: "host-a",
    attachmentId: CONNECTION.attachmentId,
    connectionGeneration: CONNECTION.connectionGeneration,
    clientKind: CONNECTION.clientKind,
    workspace: { workspacePath },
    ...overrides,
  } as NativePluginPlatformSelectionFacade;
}

function fixture(
  options: {
    facade?: ReturnType<typeof facadeFor>;
    attest?: ReturnType<typeof attestation>;
    storage?: PluginFileReferenceStoragePort;
  } = {},
) {
  const attest = options.attest ?? attestation();
  const selection = createNativePluginPlatformSelection({
    facade: options.facade ?? facadeFor("/work/app"),
    attest: attest.port,
    ...(options.storage === undefined ? {} : { storage: options.storage }),
  });
  return { attest, selection };
}

function memoryStorage() {
  const blobs = new Map<string, Uint8Array>();
  return {
    blobs,
    port: {
      async put({ bytes }: { bytes: Uint8Array }) {
        const blobId = `blob-${blobs.size + 1}`;
        blobs.set(blobId, bytes);
        return { blobId };
      },
      async read(blobId: string) {
        return blobs.get(blobId) ?? null;
      },
      async remove(blobId: string) {
        blobs.delete(blobId);
      },
    } satisfies PluginFileReferenceStoragePort,
  };
}

describe("作用域来源", () => {
  it("scope 来自 facade 与附件工作区，实例身份来自 CLI 复核", async () => {
    const root = await tempWorkspace();
    const storage = memoryStorage();
    const { attest, selection } = fixture({
      facade: facadeFor(root, {
        workspace: { workspacePath: root, workspaceIdentity: "remote:/repo" },
      }),
      storage: storage.port,
    });
    const issued = await selection.issue({ instance: HANDLE, source: "workspace" });
    expect(issued.status).toBe("issued");
    // 签发只交实例句柄：帧里没有绑定 id 与代次。
    expect(attest.tickets).toEqual([{ hostId: "host-a", instance: HANDLE, source: "workspace" }]);
    // 票据所有者复核用的是 CLI 回执里的同一份身份，不是调用方自报的字段。
    expect(attest.handovers.map((input) => input.instance)).toEqual([ATTESTED_INSTANCE]);

    const handed = await selection.handover({
      connection: CONNECTION,
      request: {
        ticketId: issued.status === "issued" ? issued.ticket.ticketId : "",
        selection: { source: "workspace", path: join(root, "src", "index.ts") },
      },
    });
    expect(handed.status).toBe("handed-over");
    expect(storage.blobs.size).toBe(1);
  });

  it("没有绑定工作区时不签发", async () => {
    const { attest, selection } = fixture({
      facade: facadeFor("/work/app", { workspace: undefined }),
    });
    expect(await selection.issue({ instance: HANDLE, source: "workspace" })).toEqual({
      status: "rejected",
      reason: "invalid-request",
    });
    expect(attest.tickets).toEqual([]);
  });

  it("hostId 缺失时不签发，也不发复核帧", async () => {
    const { attest, selection } = fixture({ facade: facadeFor("/work/app", { hostId: "" }) });
    expect(await selection.issue({ instance: HANDLE, source: "workspace" })).toEqual({
      status: "rejected",
      reason: "invalid-request",
    });
    expect(attest.tickets).toEqual([]);
  });

  it("桌面 facade 不能签客户端设备来源", async () => {
    const { selection } = fixture();
    expect(await selection.issue({ instance: HANDLE, source: "client-device" })).toEqual({
      status: "rejected",
      reason: "source-mismatch",
    });
  });
});

describe("实例与授权", () => {
  it("实例已关闭时交接失败，票据一起作废", async () => {
    const root = await tempWorkspace();
    let live = true;
    const { selection } = fixture({
      facade: facadeFor(root),
      attest: attestation({
        handover: () =>
          live ? { status: "attested" } : { status: "rejected", reason: "instance-not-attested" },
      }),
    });
    const issued = await selection.issue({ instance: HANDLE, source: "workspace" });
    if (issued.status !== "issued") throw new Error("expected issued");
    live = false;
    expect(
      await selection.handover({
        connection: CONNECTION,
        request: {
          ticketId: issued.ticket.ticketId,
          selection: { source: "workspace", path: join(root, "src", "index.ts") },
        },
      }),
    ).toEqual({ status: "rejected", reason: "instance-not-authorized" });
  });

  it("CLI 票据帧拒绝时不签发", async () => {
    const { attest, selection } = fixture({
      attest: attestation({
        ticket: () => ({ status: "rejected", reason: "instance-not-attested" }),
      }),
    });
    expect(await selection.issue({ instance: HANDLE, source: "workspace" })).toEqual({
      status: "rejected",
      reason: "not-authorized",
    });
    expect(attest.handovers).toEqual([]);
  });
});

describe("真实临时工作区", () => {
  it("工作区内文件可读，越界被拒", async () => {
    const root = await tempWorkspace();
    const { selection } = fixture({ facade: facadeFor(root) });
    const issued = await selection.issue({ instance: HANDLE, source: "workspace" });
    if (issued.status !== "issued") throw new Error("expected issued");

    const outside = await selection.handover({
      connection: CONNECTION,
      request: {
        ticketId: issued.ticket.ticketId,
        selection: { source: "workspace", path: join(root, "..", "escape.ts") },
      },
    });
    expect(outside.status).toBe("rejected");

    const second = await selection.issue({ instance: HANDLE, source: "workspace" });
    if (second.status !== "issued") throw new Error("expected issued");
    const inside = await selection.handover({
      connection: CONNECTION,
      request: {
        ticketId: second.ticket.ticketId,
        selection: { source: "workspace", path: join(root, "src", "index.ts") },
      },
    });
    expect(inside).toMatchObject({ status: "handed-over" });
    if (inside.status !== "handed-over") return;
    expect(inside.reference.source).toBe("workspace");
    expect(inside.reference.displayName).toBe("index.ts");
  });

  it("放不下的选择按越界拒绝，且不产生引用", async () => {
    const root = await tempWorkspace();
    const { selection } = fixture({ facade: facadeFor(root) });
    const issued = await selection.issue({ instance: HANDLE, source: "workspace" });
    if (issued.status !== "issued") throw new Error("expected issued");
    const result = await selection.handover({
      connection: CONNECTION,
      request: {
        ticketId: issued.ticket.ticketId,
        selection: { source: "workspace", path: join(root, "src") },
      },
    });
    expect(result).toEqual({ status: "rejected", reason: "target-not-regular-file" });
  });
});

describe("连接与释放", () => {
  it("连接与 facade 不一致按未认证拒绝", async () => {
    const { selection } = fixture();
    const issued = await selection.issue({ instance: HANDLE, source: "workspace" });
    if (issued.status !== "issued") throw new Error("expected issued");
    for (const connection of [
      { attachmentId: "attachment-other", connectionGeneration: 7, clientKind: "desktop" as const },
      {
        attachmentId: "attachment-desktop",
        connectionGeneration: 8,
        clientKind: "desktop" as const,
      },
      {
        attachmentId: "attachment-desktop",
        connectionGeneration: 7,
        clientKind: "mobile" as const,
      },
    ]) {
      expect(
        await selection.handover({
          connection,
          request: {
            ticketId: issued.ticket.ticketId,
            selection: { source: "workspace", path: "/work/app/a.ts" },
          },
        }),
      ).toEqual({ status: "rejected", reason: "attachment-not-attested" });
    }
  });

  it("dispose 后票据与引用都不可用，且幂等", async () => {
    const root = await tempWorkspace();
    const storage = memoryStorage();
    const { selection } = fixture({ facade: facadeFor(root), storage: storage.port });
    const issued = await selection.issue({ instance: HANDLE, source: "workspace" });
    if (issued.status !== "issued") throw new Error("expected issued");
    const handed = await selection.handover({
      connection: CONNECTION,
      request: {
        ticketId: issued.ticket.ticketId,
        selection: { source: "workspace", path: join(root, "src", "index.ts") },
      },
    });
    expect(handed.status).toBe("handed-over");
    expect(storage.blobs.size).toBe(1);

    await selection.dispose();
    expect(storage.blobs.size).toBe(0);
    expect(await selection.issue({ instance: HANDLE, source: "workspace" })).toEqual({
      status: "rejected",
      reason: "disposed",
    });
    await selection.dispose();
  });

  it("retire 同时回收票据与引用", async () => {
    const root = await tempWorkspace();
    const storage = memoryStorage();
    const { selection } = fixture({ facade: facadeFor(root), storage: storage.port });
    const issued = await selection.issue({ instance: HANDLE, source: "workspace" });
    if (issued.status !== "issued") throw new Error("expected issued");
    await selection.handover({
      connection: CONNECTION,
      request: {
        ticketId: issued.ticket.ticketId,
        selection: { source: "workspace", path: join(root, "src", "index.ts") },
      },
    });
    const pending = await selection.issue({ instance: HANDLE, source: "workspace" });
    if (pending.status !== "issued") throw new Error("expected issued");

    await selection.retire();
    expect(storage.blobs.size).toBe(0);
    expect(
      await selection.handover({
        connection: CONNECTION,
        request: {
          ticketId: pending.ticket.ticketId,
          selection: { source: "workspace", path: join(root, "src", "index.ts") },
        },
      }),
    ).toEqual({ status: "rejected", reason: "ticket-unknown" });
  });
});

describe("受控打开", () => {
  async function select(
    selection: ReturnType<typeof fixture>["selection"],
    path: string,
  ): Promise<string> {
    const issued = await selection.issue({ instance: HANDLE, source: "workspace" });
    if (issued.status !== "issued") throw new Error("expected issued");
    const handed = await selection.handover({
      connection: CONNECTION,
      request: {
        ticketId: issued.ticket.ticketId,
        selection: { source: "workspace", path },
      },
    });
    if (handed.status !== "handed-over") throw new Error("expected handed-over");
    return handed.reference.referenceId;
  }

  it("解析出的路径落在锚定根内，且只交给当前客户端", async () => {
    const root = await tempWorkspace();
    const { attest, selection } = fixture({ facade: facadeFor(root) });
    const referenceId = await select(selection, join(root, "src", "index.ts"));

    const opened = await selection.openWorkspaceFile({ instance: HANDLE, referenceId });
    expect(opened.status).toBe("opened");
    if (opened.status !== "opened") return;
    expect(opened.workspaceRoot).toBe(await realpath(root));
    expect(opened.path).toBe(join(await realpath(root), "src", "index.ts"));
    expect(JSON.stringify(opened.reference)).not.toContain(root);
    // 打开授权走的是本端口的 CLI 复核帧：只有 hostId 与实例身份，没有引用与路径。
    expect(attest.opens).toEqual([{ hostId: "host-a", instance: ATTESTED_INSTANCE }]);
  });

  it("CLI 打开授权拒绝时不打开任何文件", async () => {
    const root = await tempWorkspace();
    const { attest, selection } = fixture({
      attest: attestation({
        open: () => ({ status: "rejected", reason: "instance-not-attested" }),
      }),
      facade: facadeFor(root),
    });
    const referenceId = await select(selection, join(root, "src", "index.ts"));

    expect(await selection.openWorkspaceFile({ instance: HANDLE, referenceId })).toEqual({
      status: "rejected",
      reason: "open-not-authorized",
    });
    expect(attest.opens).toHaveLength(1);
  });

  it("打开授权帧抛错时同样不打开", async () => {
    const root = await tempWorkspace();
    const { selection } = fixture({
      attest: attestation({
        open: () => {
          throw new Error("frame-failed");
        },
      }),
      facade: facadeFor(root),
    });
    const referenceId = await select(selection, join(root, "src", "index.ts"));

    expect(await selection.openWorkspaceFile({ instance: HANDLE, referenceId })).toEqual({
      status: "rejected",
      reason: "open-not-authorized",
    });
  });

  it("未知引用与远端工作区都按稳定码拒绝", async () => {
    const root = await tempWorkspace();
    const { selection } = fixture({ facade: facadeFor(root) });
    expect(
      await selection.openWorkspaceFile({ instance: HANDLE, referenceId: "A".repeat(43) }),
    ).toEqual({ status: "missing", reason: "unknown" });

    const remote = fixture({
      facade: facadeFor(root, { workspace: { workspacePath: root, remoteSessionId: "remote-1" } }),
    });
    expect(
      await remote.selection.openWorkspaceFile({ instance: HANDLE, referenceId: "A".repeat(43) }),
    ).toEqual({ status: "rejected", reason: "target-outside-workspace" });
  });
});

/** 端口 facade 的替身：attach 回执里带着本 Host 标识，两条帧都转发到 CLI。 */
function attachmentPort(
  outcome: NativePluginAttachmentOutcome = { status: "attached", hostId: "host-from-receipt" },
) {
  const attachWorkspace = vi.fn(async (_workspace: ZCodeWorkspaceRef) => outcome);
  const attestSelectionTicket = vi.fn(
    async (_workspace: ZCodeWorkspaceRef, _frame: TicketFrame) => {
      return { status: "attested", instance: ATTESTED_INSTANCE } as const;
    },
  );
  const attestSelectionHandover = vi.fn(
    async (_workspace: ZCodeWorkspaceRef, _frame: HandoverFrame) => {
      return { status: "attested" } as const;
    },
  );
  const attestOpenWorkspaceFile = vi.fn(
    async (_workspace: ZCodeWorkspaceRef, _frame: OpenFrame) => {
      return { status: "authorized" } as const;
    },
  );
  return {
    attachWorkspace,
    attestOpenWorkspaceFile,
    attestSelectionHandover,
    attestSelectionTicket,
    port: {
      attachmentId: CONNECTION.attachmentId,
      clientKind: CONNECTION.clientKind,
      connectionGeneration: CONNECTION.connectionGeneration,
      attachWorkspace,
      attestOpenWorkspaceFile,
      attestSelectionHandover,
      attestSelectionTicket,
    } satisfies NativePluginPlatformSelectionAttachmentPort,
  };
}

const workspaceRef: ZCodeWorkspaceRef = { workspacePath: "/work/app", workspaceKey: "/work/app" };

describe("端口组合与退休", () => {
  it("同一工作区只组合一次，hostId 只来自 attach 回执", async () => {
    const attachment = attachmentPort();
    const composed = createNativePluginPlatformSelectionForAttachment({
      attachment: attachment.port,
    });
    const first = await composed.forWorkspace(workspaceRef);
    const second = await composed.forWorkspace(workspaceRef);
    expect(first).toBeDefined();
    expect(second).toBe(first);
    expect(attachment.attachWorkspace).toHaveBeenCalledOnce();
    expect(attachment.attachWorkspace.mock.calls[0]?.[0]).toEqual(workspaceRef);

    const issued = await first?.issue({ instance: HANDLE, source: "workspace" });
    expect(issued?.status).toBe("issued");
    expect(attachment.attestSelectionTicket).toHaveBeenCalledOnce();
    expect(attachment.attestSelectionTicket.mock.calls[0]?.[0]).toEqual(workspaceRef);
    expect(attachment.attestSelectionTicket.mock.calls[0]?.[1]).toEqual({
      hostId: "host-from-receipt",
      instance: HANDLE,
      source: "workspace",
    });
    await composed.dispose();
  });

  it("附件不可用或未交付 Host 标识时不组合", async () => {
    for (const outcome of [
      { status: "attached" as const },
      { status: "error" as const, code: "unsupported-scope" as const },
    ]) {
      const attachment = attachmentPort(outcome);
      const composed = createNativePluginPlatformSelectionForAttachment({
        attachment: attachment.port,
      });
      expect(await composed.forWorkspace(workspaceRef)).toBeUndefined();
      expect(attachment.attestSelectionTicket).not.toHaveBeenCalled();
      await composed.dispose();
    }
  });

  it("端口退休后票据与引用都不可用，且幂等", async () => {
    const storage = memoryStorage();
    const attachment = attachmentPort();
    const composed = createNativePluginPlatformSelectionForAttachment({
      attachment: attachment.port,
      storage: storage.port,
    });
    const selection = await composed.forWorkspace(workspaceRef);
    const issued = await selection?.issue({ instance: HANDLE, source: "workspace" });
    if (issued?.status !== "issued") throw new Error("expected issued");

    await composed.dispose();
    await composed.dispose();
    expect(await composed.forWorkspace(workspaceRef)).toBeUndefined();
    expect(
      await selection?.handover({
        connection: CONNECTION,
        request: {
          ticketId: issued.ticket.ticketId,
          selection: { source: "workspace", path: "/work/app/a.ts" },
        },
      }),
    ).toEqual({ status: "rejected", reason: "attachment-not-attested" });
  });
});
