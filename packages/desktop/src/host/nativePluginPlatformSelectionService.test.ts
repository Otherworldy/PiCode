import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  PluginScopedPlatformClientKind,
  ZCodeNativePluginOpenWorkspaceFileResult,
  ZCodeNativePluginSelectionHandoverResult,
  ZCodeNativePluginSelectionTicketResult,
  ZCodeWorkspaceRef,
} from "@picode/shared";
import type {
  NativePluginAttachmentOutcome,
  PluginFileReferenceStoragePort,
} from "@picode/services";
import {
  createNativePluginPlatformSelectionForAttachment,
  type NativePluginPlatformSelectionAttachmentPort,
} from "./nativePluginPlatformSelection.js";
import { createNativePluginPlatformSelectionService } from "./nativePluginPlatformSelectionService.js";

const workspaces: string[] = [];

afterEach(async () => {
  await Promise.all(workspaces.splice(0).map((path) => rm(path, { force: true, recursive: true })));
});

async function tempWorkspace() {
  const root = await mkdtemp(join(tmpdir(), "picode-platform-selection-service-"));
  workspaces.push(root);
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(join(root, "src", "index.ts"), "export const value = 1;\n");
  return root;
}

const HANDLE = {
  pluginId: "plugin-a",
  instanceId: "page-instance-a",
  surface: "page",
} as const;

const ATTESTED_INSTANCE = { ...HANDLE, bindingId: "binding-a", bindingGeneration: 4 } as const;

const ATTACHMENT = {
  attachmentId: "attachment-desktop",
  connectionGeneration: 7,
  clientKind: "desktop" as const,
};

type TicketFrame = Parameters<
  NativePluginPlatformSelectionAttachmentPort["attestSelectionTicket"]
>[1];
type HandoverFrame = Parameters<
  NativePluginPlatformSelectionAttachmentPort["attestSelectionHandover"]
>[1];
type OpenFrame = Parameters<
  NativePluginPlatformSelectionAttachmentPort["attestOpenWorkspaceFile"]
>[1];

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

/** 端口 facade 的替身：attach 回执带本 Host 标识，三条复核帧都是无状态转发。 */
function attachmentPort(
  options: {
    outcome?: NativePluginAttachmentOutcome;
    clientKind?: PluginScopedPlatformClientKind;
    openRejected?: boolean;
  } = {},
) {
  const clientKind = options.clientKind ?? ATTACHMENT.clientKind;
  const attachWorkspace = vi.fn(
    async (_workspace: ZCodeWorkspaceRef) =>
      options.outcome ?? ({ status: "attached", hostId: "host-from-receipt" } as const),
  );
  const attestSelectionTicket = vi.fn(
    async (_workspace: ZCodeWorkspaceRef, _frame: TicketFrame) =>
      ({ status: "attested", instance: ATTESTED_INSTANCE }) satisfies ZCodeNativePluginSelectionTicketResult,
  );
  const attestSelectionHandover = vi.fn(
    async (_workspace: ZCodeWorkspaceRef, _frame: HandoverFrame) =>
      ({ status: "attested" }) satisfies ZCodeNativePluginSelectionHandoverResult,
  );
  const attestOpenWorkspaceFile = vi.fn(
    async (_workspace: ZCodeWorkspaceRef, _frame: OpenFrame) =>
      (options.openRejected
        ? { status: "rejected", reason: "instance-not-attested" }
        : { status: "authorized" }) satisfies ZCodeNativePluginOpenWorkspaceFileResult,
  );
  return {
    attachWorkspace,
    attestOpenWorkspaceFile,
    attestSelectionHandover,
    attestSelectionTicket,
    port: {
      attachmentId: ATTACHMENT.attachmentId,
      clientKind,
      connectionGeneration: ATTACHMENT.connectionGeneration,
      attachWorkspace,
      attestOpenWorkspaceFile,
      attestSelectionHandover,
      attestSelectionTicket,
    } satisfies NativePluginPlatformSelectionAttachmentPort,
  };
}

function serviceFor(
  options: {
    root: string;
    attachment?: ReturnType<typeof attachmentPort>;
    identity?: Partial<Omit<typeof ATTACHMENT, "clientKind"> & {
      clientKind: PluginScopedPlatformClientKind;
    }>;
    remoteSessionId?: string;
    storage?: PluginFileReferenceStoragePort;
  },
) {
  const attachment = options.attachment ?? attachmentPort();
  const composition = createNativePluginPlatformSelectionForAttachment({
    attachment: attachment.port,
    ...(options.storage === undefined ? {} : { storage: options.storage }),
  });
  const service = createNativePluginPlatformSelectionService({
    attachment: { ...ATTACHMENT, ...options.identity },
    selection: composition,
  });
  const workspace: ZCodeWorkspaceRef = {
    workspacePath: options.root,
    workspaceKey: options.root,
    ...(options.remoteSessionId === undefined ? {} : { remoteSessionId: options.remoteSessionId }),
  };
  return { attachment, composition, service, workspace };
}

describe("原生插件平台选择服务：票据", () => {
  it("桌面按设备表签发工作区票据，来源与 Host 标识都不由调用方给", async () => {
    const root = await tempWorkspace();
    const { attachment, service, workspace } = serviceFor({ root });

    const outcome = await service.ticket({ instance: HANDLE, workspace });

    expect(outcome.status).toBe("issued");
    if (outcome.status !== "issued") throw new Error("expected issued");
    expect(Object.keys(outcome.ticket).sort()).toEqual(["expiresAt", "source", "ticketId"]);
    expect(outcome.ticket.source).toBe("workspace");
    expect(attachment.attestSelectionTicket).toHaveBeenCalledExactlyOnceWith(workspace, {
      hostId: "host-from-receipt",
      instance: HANDLE,
      source: "workspace",
    });
    await service.dispose();
  });

  it("配对手机按设备表签发客户端设备票据", async () => {
    const root = await tempWorkspace();
    const { service, workspace } = serviceFor({
      attachment: attachmentPort({ clientKind: "mobile" }),
      identity: { clientKind: "mobile" },
      root,
    });

    const outcome = await service.ticket({ instance: HANDLE, workspace });

    expect(outcome).toMatchObject({ status: "issued", ticket: { source: "client-device" } });
    await service.dispose();
  });

  it("Web 客户端与远端 workspace 在签发之前就被拒绝", async () => {
    const root = await tempWorkspace();
    const web = serviceFor({
      attachment: attachmentPort({ clientKind: "web" }),
      identity: { clientKind: "web" },
      root,
    });
    expect(await web.service.ticket({ instance: HANDLE, workspace: web.workspace })).toEqual({
      status: "rejected",
      reason: "invalid-request",
    });
    expect(web.attachment.attachWorkspace).not.toHaveBeenCalled();
    await web.service.dispose();

    const remote = serviceFor({ remoteSessionId: "remote-1", root });
    expect(await remote.service.ticket({ instance: HANDLE, workspace: remote.workspace })).toEqual({
      status: "rejected",
      reason: "invalid-request",
    });
    expect(remote.attachment.attachWorkspace).not.toHaveBeenCalled();
    await remote.service.dispose();
  });

  it("多写身份字段的帧按 invalid-request 拒绝，不发复核帧", async () => {
    const root = await tempWorkspace();
    const { attachment, service, workspace } = serviceFor({ root });

    for (const forged of [
      { instance: HANDLE, workspace, hostId: "other-host" },
      { instance: HANDLE, workspace, source: "client-device" },
      { instance: { ...HANDLE, bindingId: "forged" }, workspace },
      { instance: HANDLE, workspace: { ...workspace, workspaceKey: "" } },
      { instance: HANDLE },
    ]) {
      expect(await service.ticket(forged)).toEqual({
        status: "rejected",
        reason: "invalid-request",
      });
    }
    expect(attachment.attachWorkspace).not.toHaveBeenCalled();
    expect(attachment.attestSelectionTicket).not.toHaveBeenCalled();
    await service.dispose();
  });

  it("该工作区没有 attach 回执时按 not-authorized 拒绝签发", async () => {
    const root = await tempWorkspace();
    const { service, workspace } = serviceFor({
      attachment: attachmentPort({ outcome: { status: "error", code: "unsupported-scope" } }),
      root,
    });

    expect(await service.ticket({ instance: HANDLE, workspace })).toEqual({
      status: "rejected",
      reason: "not-authorized",
    });
    await service.dispose();
  });
});

describe("原生插件平台选择服务：交接", () => {
  it("工作区选中项换成受管引用，回执不含路径或工作区 key", async () => {
    const root = await tempWorkspace();
    const storage = memoryStorage();
    const { service, workspace } = serviceFor({ root, storage: storage.port });
    const issued = await service.ticket({ instance: HANDLE, workspace });
    if (issued.status !== "issued") throw new Error("expected issued");

    const receipt = await service.handover({
      request: {
        selection: { path: join(root, "src", "index.ts"), source: "workspace" },
        ticketId: issued.ticket.ticketId,
      },
      workspace,
    });

    expect(receipt).toMatchObject({
      intent: "select-file",
      status: "selected",
      reference: { displayName: "index.ts", source: "workspace" },
    });
    const serialized = JSON.stringify(receipt);
    expect(serialized).not.toContain(root);
    expect(serialized).not.toContain(issued.ticket.ticketId);
    expect(storage.blobs.size).toBe(1);
    await service.dispose();
  });

  it("交接帧形状不合格与远端 workspace 都回共享拒绝码，不消费票据", async () => {
    const root = await tempWorkspace();
    const { service, workspace } = serviceFor({ root });
    const issued = await service.ticket({ instance: HANDLE, workspace });
    if (issued.status !== "issued") throw new Error("expected issued");

    const selection = { path: join(root, "src", "index.ts"), source: "workspace" as const };
    for (const forged of [
      { request: { selection, ticketId: issued.ticket.ticketId }, workspace, hostId: "forged" },
      {
        request: { selection: { ...selection, workspaceKey: root }, ticketId: issued.ticket.ticketId },
        workspace,
      },
      { request: { selection, ticketId: "not-a-ticket" }, workspace },
      { request: { selection, ticketId: issued.ticket.ticketId }, workspace: { ...workspace, workspaceKey: "" } },
    ]) {
      expect(await service.handover(forged)).toEqual({
        intent: "select-file",
        reason: "target-kind-mismatch",
        status: "rejected",
      });
    }

    const remote = await service.handover({
      request: { selection, ticketId: issued.ticket.ticketId },
      workspace: { ...workspace, remoteSessionId: "remote-1" },
    });
    expect(remote).toEqual({
      intent: "select-file",
      reason: "target-kind-mismatch",
      status: "rejected",
    });

    // 票据仍未消费：形状不合格的帧不会烧掉当前连接的选择。
    expect(
      await service.handover({
        request: { selection, ticketId: issued.ticket.ticketId },
        workspace,
      }),
    ).toMatchObject({ status: "selected" });
    await service.dispose();
  });

  it("连接代次过期的端口按 client-not-paired 拒绝，不吃掉票据", async () => {
    const root = await tempWorkspace();
    const { service, workspace } = serviceFor({ identity: { connectionGeneration: 6 }, root });
    const issued = await service.ticket({ instance: HANDLE, workspace });
    if (issued.status !== "issued") throw new Error("expected issued");

    expect(
      await service.handover({
        request: {
          selection: { path: join(root, "src", "index.ts"), source: "workspace" },
          ticketId: issued.ticket.ticketId,
        },
        workspace,
      }),
    ).toEqual({ intent: "select-file", reason: "client-not-paired", status: "rejected" });
    await service.dispose();
  });

  it("另一个工作区的票据不能被这个工作区兑换", async () => {
    const root = await tempWorkspace();
    const other = await tempWorkspace();
    const { service, workspace } = serviceFor({ root });
    const issued = await service.ticket({ instance: HANDLE, workspace });
    if (issued.status !== "issued") throw new Error("expected issued");

    expect(
      await service.handover({
        request: {
          selection: { path: join(other, "src", "index.ts"), source: "workspace" },
          ticketId: issued.ticket.ticketId,
        },
        workspace: { workspacePath: other, workspaceKey: other },
      }),
    ).toEqual({ intent: "select-file", reason: "reference-unknown", status: "rejected" });
    await service.dispose();
  });
});

describe("原生插件平台选择服务：受控打开", () => {
  async function selected(
    service: ReturnType<typeof serviceFor>["service"],
    workspace: ZCodeWorkspaceRef,
    path: string,
  ) {
    const issued = await service.ticket({ instance: HANDLE, workspace });
    if (issued.status !== "issued") throw new Error("expected issued");
    const receipt = await service.handover({
      request: { selection: { path, source: "workspace" }, ticketId: issued.ticket.ticketId },
      workspace,
    });
    if (receipt.status !== "selected") throw new Error("expected selected");
    return receipt.reference.referenceId;
  }

  it("桌面把锚定根与解析后的路径交给当前客户端，插件帧仍只有引用", async () => {
    const root = await tempWorkspace();
    const { attachment, service, workspace } = serviceFor({ root });
    const referenceId = await selected(service, workspace, join(root, "src", "index.ts"));

    const opened = await service.open({ instance: HANDLE, referenceId, workspace });
    expect(opened).toMatchObject({
      status: "resolved",
      reference: { displayName: "index.ts", referenceId, source: "workspace" },
    });
    if (opened.status !== "resolved") return;
    expect(opened.workspaceRoot).toBe(await realpath(root));
    expect(opened.path).toBe(join(await realpath(root), "src", "index.ts"));
    // 打开授权只发到本端口的 CLI 复核帧，载荷里没有引用与路径。
    expect(attachment.attestOpenWorkspaceFile.mock.calls.at(-1)?.[1]).toEqual({
      hostId: "host-from-receipt",
      instance: ATTESTED_INSTANCE,
    });
    await service.dispose();
  });

  it("CLI 打开授权拒绝时不打开任何文件", async () => {
    const root = await tempWorkspace();
    const attachment = attachmentPort({ openRejected: true });
    const { service, workspace } = serviceFor({ attachment, root });
    const referenceId = await selected(service, workspace, join(root, "src", "index.ts"));

    expect(await service.open({ instance: HANDLE, referenceId, workspace })).toEqual({
      status: "rejected",
      reason: "open-not-authorized",
    });
    expect(attachment.attestOpenWorkspaceFile).toHaveBeenCalledOnce();
    await service.dispose();
  });

  it("配对手机与 Web 按共享可用性原因拒绝，不触达引用所有者", async () => {
    const root = await tempWorkspace();
    for (const clientKind of ["mobile", "web"] as const) {
      const { attachment, service, workspace } = serviceFor({
        attachment: attachmentPort({ clientKind }),
        identity: { clientKind },
        root,
      });
      expect(
        await service.open({
          instance: HANDLE,
          referenceId: "A".repeat(43),
          workspace,
        }),
      ).toEqual({ status: "unavailable", reason: "workspace-host-requires-desktop-client" });
      // 连工作区附件都没被 attach：手机不会拿到桌面工作区的任何东西。
      expect(attachment.attachWorkspace).not.toHaveBeenCalled();
      await service.dispose();
    }
  });

  it("帧里多写路径或身份字段、未知引用都按稳定码拒绝", async () => {
    const root = await tempWorkspace();
    const { service, workspace } = serviceFor({ root });
    const referenceId = await selected(service, workspace, join(root, "src", "index.ts"));

    for (const forged of [
      { instance: HANDLE, referenceId, workspace, path: "/etc/passwd" },
      { instance: { ...HANDLE, bindingId: "forged" }, referenceId, workspace },
      { instance: HANDLE, referenceId, workspace, workspaceKey: root },
      { instance: HANDLE, referenceId: "../escape", workspace },
    ]) {
      expect(await service.open(forged)).toEqual({ status: "rejected", reason: "invalid-request" });
    }

    expect(
      await service.open({ instance: HANDLE, referenceId: "A".repeat(43), workspace }),
    ).toEqual({ status: "rejected", reason: "reference-unknown" });

    // 别的实例打开同一引用同样被拒：实例身份只来自签发时的 CLI 复核。
    expect(
      await service.open({
        instance: { ...HANDLE, instanceId: "page-other" },
        referenceId,
        workspace,
      }),
    ).toEqual({ status: "rejected", reason: "open-not-authorized" });
    await service.dispose();
  });
});

describe("原生插件平台选择服务：退休", () => {
  it("dispose 后两个命令都拒绝，且组合器一起回收", async () => {
    const root = await tempWorkspace();
    const { composition, service, workspace } = serviceFor({ root });

    await service.dispose();
    await service.dispose();

    expect(await service.ticket({ instance: HANDLE, workspace })).toEqual({
      status: "rejected",
      reason: "disposed",
    });
    expect(
      await service.handover({
        request: {
          selection: { path: join(root, "src", "index.ts"), source: "workspace" },
          ticketId: "A".repeat(43),
        },
        workspace,
      }),
    ).toEqual({ intent: "select-file", reason: "client-not-paired", status: "rejected" });
    expect(await composition.forWorkspace(workspace)).toBeUndefined();
  });
});
