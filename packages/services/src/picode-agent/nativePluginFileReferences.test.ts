import { pluginScopedPlatformFileReferenceSchema } from "@picode/shared";
import { describe, expect, it, vi } from "vitest";
import {
  createPluginFileReferenceOwner,
  PLUGIN_FILE_REFERENCE_LIMITS,
  type CreatePluginFileReferenceOwnerOptions,
  type PluginFileReferenceInstance,
  type PluginFileReferenceLimits,
  type PluginFileReferenceScope,
  type PluginFileReferenceStoragePort,
  type PluginFileReferenceWorkspaceFilePort,
} from "./nativePluginFileReferences.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const DESKTOP_SCOPE: PluginFileReferenceScope = {
  hostId: "host-a",
  attachmentId: "attachment-a",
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

/** CLI 在签发时解析出的实例身份；客户端只能给句柄，给不了绑定与代次。 */
const DESKTOP_INSTANCE: PluginFileReferenceInstance = {
  pluginId: "plugin-a",
  instanceId: "page-a",
  surface: "page",
  bindingId: "binding-a",
  bindingGeneration: 3,
};

const HANDLE = {
  pluginId: DESKTOP_INSTANCE.pluginId,
  instanceId: DESKTOP_INSTANCE.instanceId,
  surface: DESKTOP_INSTANCE.surface,
} as const;

const IDENTITY = { dev: 7, ino: 11 } as const;
const OPEN_ROOT = "/work/app";
const OPEN_RELATIVE_PATH = "src/notes.txt";

function fixture(
  options: {
    limits?: Partial<PluginFileReferenceLimits>;
    storage?: PluginFileReferenceStoragePort;
    workspaceRead?: PluginFileReferenceWorkspaceFilePort["read"];
    resolveForOpen?: PluginFileReferenceWorkspaceFilePort["resolveForOpen"];
    authorize?: CreatePluginFileReferenceOwnerOptions["authorize"];
    authorizeOpen?: CreatePluginFileReferenceOwnerOptions["authorizeOpen"];
    createReferenceId?: () => string;
  } = {},
) {
  let at = 1_000;
  let referenceSequence = 0;
  let blobSequence = 0;
  const blobs = new Map<string, Uint8Array>();
  const storage: PluginFileReferenceStoragePort = options.storage ?? {
    async put({ bytes }) {
      const blobId = `blob-${++blobSequence}`;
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
  const workspaceFiles: PluginFileReferenceWorkspaceFilePort = {
    read:
      options.workspaceRead ??
      vi.fn(async () => ({
        status: "read" as const,
        bytes: encoder.encode("hello"),
        displayName: "notes.txt",
        openTarget: {
          identity: IDENTITY,
          relativePath: OPEN_RELATIVE_PATH,
          workspaceRoot: OPEN_ROOT,
        },
      })),
    resolveForOpen:
      options.resolveForOpen ??
      vi.fn(async () => ({
        status: "resolved" as const,
        identity: IDENTITY,
        path: `/work/app/${OPEN_RELATIVE_PATH}`,
        workspaceRoot: OPEN_ROOT,
      })),
  };
  const authorize =
    options.authorize ??
    vi.fn<CreatePluginFileReferenceOwnerOptions["authorize"]>(async () => true);
  const owner = createPluginFileReferenceOwner({
    storage,
    workspaceFiles,
    authorize,
    ...(options.authorizeOpen === undefined ? {} : { authorizeOpen: options.authorizeOpen }),
    limits: options.limits,
    now: () => at,
    createReferenceId:
      options.createReferenceId ?? (() => `ref${String(++referenceSequence).padStart(13, "0")}`),
  });
  return {
    owner,
    storage,
    blobs,
    workspaceFiles,
    authorize,
    setNow: (value: number) => {
      at = value;
    },
  };
}

async function issueDesktop(
  owner: ReturnType<typeof fixture>["owner"],
  overrides: Partial<PluginFileReferenceScope> = {},
) {
  return owner.issueWorkspaceFile({
    scope: { ...DESKTOP_SCOPE, ...overrides },
    workspaceRoot: "/work/app",
    path: "/work/app/src/notes.txt",
    instance: DESKTOP_INSTANCE,
  });
}

async function issueMobile(
  owner: ReturnType<typeof fixture>["owner"],
  bytes = encoder.encode("mobile bytes"),
  overrides: Partial<PluginFileReferenceScope> = {},
) {
  return owner.issueClientFile({
    scope: { ...MOBILE_SCOPE, ...overrides },
    displayName: "C:\\Users\\me\\secret.txt",
    bytes,
  });
}

describe("plugin file references", () => {
  it("issues a workspace reference without returning the absolute path", async () => {
    const { owner, authorize, workspaceFiles } = fixture();
    const outcome = await issueDesktop(owner);

    expect(outcome.status).toBe("issued");
    if (outcome.status !== "issued") return;
    expect(outcome.reference).toEqual({
      referenceId: expect.stringMatching(/^[A-Za-z0-9_-]{16,128}$/u),
      source: "workspace",
      displayName: "notes.txt",
    });
    expect(pluginScopedPlatformFileReferenceSchema.safeParse(outcome.reference).success).toBe(true);
    expect(workspaceFiles.read).toHaveBeenCalledWith({
      workspaceRoot: "/work/app",
      path: "/work/app/src/notes.txt",
      maxBytes: PLUGIN_FILE_REFERENCE_LIMITS.maxBytes,
    });
    expect(authorize).toHaveBeenCalledTimes(2);
    expect(authorize).toHaveBeenNthCalledWith(1, DESKTOP_SCOPE);
    expect(authorize).toHaveBeenNthCalledWith(2, DESKTOP_SCOPE);
    expect(JSON.stringify(outcome)).not.toContain("/work/app");
    expect(outcome.reference).not.toHaveProperty("path");

    const read = await owner.read({
      scope: DESKTOP_SCOPE,
      referenceId: outcome.reference.referenceId,
    });
    expect(read.status).toBe("read");
    if (read.status === "read") {
      expect(decoder.decode(read.bytes)).toBe("hello");
    }
    expect(JSON.stringify(read)).not.toContain("/work/app");
  });

  it("issues a client-device reference and only keeps a safe display name", async () => {
    const { owner } = fixture();
    const outcome = await issueMobile(owner);

    expect(outcome.status).toBe("issued");
    if (outcome.status !== "issued") return;
    expect(outcome.reference.source).toBe("client-device");
    expect(outcome.reference.displayName).toBe("secret.txt");
    expect(JSON.stringify(outcome)).not.toContain("C:");
    expect(JSON.stringify(outcome)).not.toContain("Users");
    expect(pluginScopedPlatformFileReferenceSchema.safeParse(outcome.reference).success).toBe(true);

    const read = await owner.read({
      scope: { ...MOBILE_SCOPE },
      referenceId: outcome.reference.referenceId,
    });
    expect(read.status).toBe("read");
    if (read.status !== "read") return;
    expect(decoder.decode(read.bytes)).toBe("mobile bytes");
    expect(read.sizeBytes).toBe(encoder.encode("mobile bytes").byteLength);
  });

  it("sanitizes display names with separators, control characters and overlong text", async () => {
    const { owner } = fixture();
    const cases: Array<[string, string]> = [
      ["..\\..\\evil\n.txt", "evil.txt"],
      ["/", "selected-file"],
      ["a".repeat(300), "a".repeat(256)],
      ["C:\\Users\\me\\report.txt", "report.txt"],
    ];
    for (const [displayName, expected] of cases) {
      const outcome = await owner.issueClientFile({
        scope: MOBILE_SCOPE,
        displayName,
        bytes: encoder.encode("x"),
      });
      expect(outcome.status).toBe("issued");
      if (outcome.status !== "issued") continue;
      expect(outcome.reference.displayName).toBe(expected);
      expect(pluginScopedPlatformFileReferenceSchema.safeParse(outcome.reference).success).toBe(
        true,
      );
    }
  });

  it("rejects client kinds that do not match the selection source", async () => {
    const { owner, workspaceFiles, authorize } = fixture();
    await expect(
      owner.issueWorkspaceFile({
        scope: MOBILE_SCOPE,
        workspaceRoot: "/work/app",
        path: "/work/app/src/notes.txt",
        instance: DESKTOP_INSTANCE,
      }),
    ).resolves.toEqual({ status: "rejected", reason: "source-mismatch" });
    await expect(
      owner.issueClientFile({
        scope: DESKTOP_SCOPE,
        displayName: "a.txt",
        bytes: encoder.encode("x"),
      }),
    ).resolves.toEqual({ status: "rejected", reason: "source-mismatch" });
    await expect(issueDesktop(owner, { clientKind: "web" })).resolves.toEqual({
      status: "rejected",
      reason: "source-mismatch",
    });
    expect(workspaceFiles.read).not.toHaveBeenCalled();
    expect(authorize).not.toHaveBeenCalled();
  });

  it("rejects an invalid scope before reading the selected item", async () => {
    const { owner, workspaceFiles, authorize } = fixture();
    await expect(issueDesktop(owner, { workspaceKey: "   " })).resolves.toEqual({
      status: "rejected",
      reason: "invalid-scope",
    });
    await expect(issueDesktop(owner, { connectionGeneration: 0 })).resolves.toEqual({
      status: "rejected",
      reason: "invalid-scope",
    });
    expect(workspaceFiles.read).not.toHaveBeenCalled();
    expect(authorize).not.toHaveBeenCalled();
  });

  it("does not read the selection when authorization fails", async () => {
    const { owner, workspaceFiles } = fixture({ authorize: async () => false });
    await expect(issueDesktop(owner)).resolves.toEqual({
      status: "rejected",
      reason: "attachment-not-authorized",
    });
    expect(workspaceFiles.read).not.toHaveBeenCalled();
  });

  it("reclaims stored bytes when authorization fails after the write", async () => {
    const authorize = vi
      .fn<CreatePluginFileReferenceOwnerOptions["authorize"]>()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const { owner, blobs } = fixture({ authorize });
    await expect(issueDesktop(owner)).resolves.toEqual({
      status: "rejected",
      reason: "attachment-not-authorized",
    });
    expect(blobs.size).toBe(0);
  });

  it("maps workspace reader rejections and failures to stable codes", async () => {
    const rejections = [
      ["target-outside-workspace", "target-outside-workspace"],
      ["target-not-regular-file", "target-not-regular-file"],
      ["target-too-large", "target-too-large"],
      ["target-unreadable", "target-unreadable"],
    ] as const;
    for (const [readerReason, expected] of rejections) {
      const { owner } = fixture({
        workspaceRead: async () => ({ status: "rejected", reason: readerReason }),
      });
      await expect(issueDesktop(owner)).resolves.toEqual({
        status: "rejected",
        reason: expected,
      });
    }
    const failed = fixture({ workspaceRead: async () => ({ status: "failed" }) });
    await expect(issueDesktop(failed.owner)).resolves.toEqual({
      status: "failed",
      reason: "source-read-failed",
    });
    const thrown = fixture({
      workspaceRead: async () => {
        throw new Error("boom");
      },
    });
    await expect(issueDesktop(thrown.owner)).resolves.toEqual({
      status: "failed",
      reason: "source-read-failed",
    });
  });

  it("bounds the selected bytes", async () => {
    const workspace = fixture({ limits: { maxBytes: 4 } });
    await expect(issueDesktop(workspace.owner)).resolves.toEqual({
      status: "rejected",
      reason: "target-too-large",
    });
    const client = fixture({ limits: { maxBytes: 4 } });
    await expect(issueMobile(client.owner, encoder.encode("12345"))).resolves.toEqual({
      status: "rejected",
      reason: "file-too-large",
    });
    expect(client.blobs.size).toBe(0);
  });

  it("rejects at the reference and total-byte capacity instead of evicting live references", async () => {
    const single = fixture({ limits: { maxReferences: 1 } });
    const first = await issueMobile(single.owner);
    expect(first.status).toBe("issued");
    await expect(issueMobile(single.owner)).resolves.toEqual({
      status: "rejected",
      reason: "reference-capacity",
    });
    if (first.status === "issued") {
      await single.owner.retireAttachment({
        attachmentId: MOBILE_SCOPE.attachmentId,
        connectionGeneration: MOBILE_SCOPE.connectionGeneration,
      });
    }
    await expect(
      issueMobile(single.owner, encoder.encode("next"), { connectionGeneration: 2 }),
    ).resolves.toMatchObject({ status: "issued" });

    const bytes = fixture({ limits: { maxTotalBytes: 4 } });
    await expect(issueMobile(bytes.owner, encoder.encode("12345"))).resolves.toEqual({
      status: "rejected",
      reason: "reference-capacity",
    });
  });

  it("expires references and their stored bytes", async () => {
    const { owner, blobs, setNow } = fixture({ limits: { ttlMs: 500 } });
    const issued = await issueMobile(owner);
    expect(issued.status).toBe("issued");
    if (issued.status !== "issued") return;

    setNow(1_499);
    await expect(
      owner.read({ scope: MOBILE_SCOPE, referenceId: issued.reference.referenceId }),
    ).resolves.toMatchObject({ status: "read" });

    setNow(1_500);
    await expect(
      owner.read({ scope: MOBILE_SCOPE, referenceId: issued.reference.referenceId }),
    ).resolves.toEqual({ status: "missing", reason: "expired" });
    expect(blobs.size).toBe(0);
    await expect(owner.sweepExpired()).resolves.toBe(0);
  });

  it("binds references to the attachment, generation, workspace and client kind", async () => {
    const { owner } = fixture();
    const issued = await issueMobile(owner);
    if (issued.status !== "issued") throw new Error("expected issued");

    const wrongAttachment = await owner.read({
      scope: { ...MOBILE_SCOPE, attachmentId: "other" },
      referenceId: issued.reference.referenceId,
    });
    expect(wrongAttachment.status).toBe("missing");
    if (wrongAttachment.status === "missing") {
      expect(wrongAttachment.reason).toBe("scope-mismatch");
    }

    const wrongWorkspace = await owner.read({
      scope: { ...MOBILE_SCOPE, workspaceKey: "/work/other" },
      referenceId: issued.reference.referenceId,
    });
    expect(wrongWorkspace.status).toBe("missing");
    if (wrongWorkspace.status === "missing") {
      expect(wrongWorkspace.reason).toBe("scope-mismatch");
    }

    const wrongGeneration = await owner.read({
      scope: { ...MOBILE_SCOPE, connectionGeneration: 2 },
      referenceId: issued.reference.referenceId,
    });
    expect(wrongGeneration.status).toBe("missing");
    if (wrongGeneration.status === "missing") {
      expect(wrongGeneration.reason).toBe("generation-stale");
    }

    for (const scope of [
      { ...MOBILE_SCOPE, hostId: "host-b" },
      { ...MOBILE_SCOPE, clientKind: "desktop" as const },
    ]) {
      const mismatch = await owner.read({ scope, referenceId: issued.reference.referenceId });
      expect(mismatch.status).toBe("missing");
      if (mismatch.status === "missing") expect(mismatch.reason).toBe("scope-mismatch");
    }
  });

  it("retires older generations on the next issue and rejects stale issuance", async () => {
    const { owner, blobs } = fixture();
    const first = await issueMobile(owner, encoder.encode("first"), { connectionGeneration: 1 });
    if (first.status !== "issued") throw new Error("expected issued");
    expect(blobs.size).toBe(1);

    const second = await issueMobile(owner, encoder.encode("second"), { connectionGeneration: 2 });
    expect(second.status).toBe("issued");
    expect(blobs.size).toBe(1);
    await expect(
      owner.read({
        scope: { ...MOBILE_SCOPE, connectionGeneration: 1 },
        referenceId: first.reference.referenceId,
      }),
    ).resolves.toEqual({ status: "missing", reason: "unknown" });
    await expect(
      issueMobile(owner, encoder.encode("stale"), { connectionGeneration: 1 }),
    ).resolves.toEqual({ status: "rejected", reason: "attachment-generation-stale" });
  });

  it("retires an attachment without letting a stale close revoke a newer generation", async () => {
    const { owner, blobs } = fixture();
    const issued = await issueMobile(owner, encoder.encode("live"), { connectionGeneration: 2 });
    if (issued.status !== "issued") throw new Error("expected issued");
    await expect(
      owner.retireAttachment({
        attachmentId: MOBILE_SCOPE.attachmentId,
        connectionGeneration: 1,
      }),
    ).resolves.toBe(0);
    await expect(
      owner.read({
        scope: { ...MOBILE_SCOPE, connectionGeneration: 2 },
        referenceId: issued.reference.referenceId,
      }),
    ).resolves.toMatchObject({ status: "read" });
    await expect(
      owner.retireAttachment({
        attachmentId: MOBILE_SCOPE.attachmentId,
        connectionGeneration: 2,
      }),
    ).resolves.toBe(1);
    expect(blobs.size).toBe(0);
    await expect(
      owner.read({
        scope: { ...MOBILE_SCOPE, connectionGeneration: 2 },
        referenceId: issued.reference.referenceId,
      }),
    ).resolves.toEqual({ status: "missing", reason: "unknown" });
    await expect(
      issueMobile(owner, encoder.encode("late"), { connectionGeneration: 2 }),
    ).resolves.toEqual({ status: "rejected", reason: "attachment-generation-stale" });
  });

  it("records a future close without revoking the current connection", async () => {
    const { owner } = fixture();
    const issued = await issueMobile(owner, encoder.encode("live"), { connectionGeneration: 2 });
    if (issued.status !== "issued") throw new Error("expected issued");

    await expect(
      owner.retireAttachment({
        attachmentId: MOBILE_SCOPE.attachmentId,
        connectionGeneration: 3,
      }),
    ).resolves.toBe(0);
    await expect(
      owner.read({
        scope: { ...MOBILE_SCOPE, connectionGeneration: 2 },
        referenceId: issued.reference.referenceId,
      }),
    ).resolves.toMatchObject({ status: "read" });
    await expect(
      issueMobile(owner, encoder.encode("closed"), { connectionGeneration: 3 }),
    ).resolves.toEqual({ status: "rejected", reason: "attachment-generation-stale" });
    await expect(
      issueMobile(owner, encoder.encode("next"), { connectionGeneration: 4 }),
    ).resolves.toMatchObject({ status: "issued" });
  });

  it("retires every reference without a generation and blocks late issuance on that generation", async () => {
    const { owner, blobs } = fixture();
    const issued = await issueMobile(owner, encoder.encode("live"), { connectionGeneration: 2 });
    if (issued.status !== "issued") throw new Error("expected issued");

    await expect(owner.retireAttachment({ attachmentId: MOBILE_SCOPE.attachmentId })).resolves.toBe(
      1,
    );
    expect(blobs.size).toBe(0);
    await expect(
      issueMobile(owner, encoder.encode("late"), { connectionGeneration: 2 }),
    ).resolves.toEqual({ status: "rejected", reason: "attachment-generation-stale" });
    await expect(
      issueMobile(owner, encoder.encode("next"), { connectionGeneration: 3 }),
    ).resolves.toMatchObject({ status: "issued" });
  });

  it("reports storage failures without leaking the reference", async () => {
    const putFailure = fixture({
      storage: {
        async put() {
          throw new Error("disk full");
        },
        async read() {
          return null;
        },
        async remove() {},
      },
    });
    await expect(issueMobile(putFailure.owner)).resolves.toEqual({
      status: "failed",
      reason: "storage-write-failed",
    });

    let put = true;
    const readFailure = fixture({
      storage: {
        async put() {
          return { blobId: "blob-a" };
        },
        async read() {
          if (put) return encoder.encode("ok");
          throw new Error("io");
        },
        async remove() {},
      },
    });
    const issued = await issueMobile(readFailure.owner);
    if (issued.status !== "issued") throw new Error("expected issued");
    put = false;
    await expect(
      readFailure.owner.read({
        scope: MOBILE_SCOPE,
        referenceId: issued.reference.referenceId,
      }),
    ).resolves.toEqual({ status: "failed", reason: "storage-read-failed" });

    const shortRead = fixture({
      storage: {
        async put() {
          return { blobId: "blob-b" };
        },
        async read() {
          return encoder.encode("x");
        },
        async remove() {},
      },
    });
    const shortIssued = await issueMobile(shortRead.owner);
    if (shortIssued.status !== "issued") throw new Error("expected issued");
    await expect(
      shortRead.owner.read({
        scope: MOBILE_SCOPE,
        referenceId: shortIssued.reference.referenceId,
      }),
    ).resolves.toEqual({ status: "failed", reason: "storage-read-failed" });
  });

  it("fails closed when no valid reference id can be generated", async () => {
    const { owner, blobs } = fixture({ createReferenceId: () => "short" });
    await expect(issueMobile(owner)).resolves.toEqual({
      status: "failed",
      reason: "reference-id-unavailable",
    });
    expect(blobs.size).toBe(0);
  });

  it("reauthorizes reads and disposes all stored bytes", async () => {
    const authorize = vi
      .fn<CreatePluginFileReferenceOwnerOptions["authorize"]>()
      .mockResolvedValue(true);
    const { owner, blobs } = fixture({ authorize });
    const issued = await issueMobile(owner);
    if (issued.status !== "issued") throw new Error("expected issued");
    authorize.mockResolvedValue(false);
    await expect(
      owner.read({ scope: MOBILE_SCOPE, referenceId: issued.reference.referenceId }),
    ).resolves.toEqual({ status: "rejected", reason: "attachment-not-authorized" });

    authorize.mockResolvedValue(true);
    await owner.dispose();
    expect(blobs.size).toBe(0);
    await expect(
      owner.read({ scope: MOBILE_SCOPE, referenceId: issued.reference.referenceId }),
    ).resolves.toEqual({ status: "missing", reason: "unknown" });
    await expect(
      owner.issueClientFile({
        scope: MOBILE_SCOPE,
        displayName: "a.txt",
        bytes: encoder.encode("x"),
      }),
    ).resolves.toEqual({ status: "rejected", reason: "invalid-scope" });
  });
});

describe("plugin file reference opening", () => {
  it("opens a workspace reference under its canonical root after the separate open authorization", async () => {
    const order: string[] = [];
    const authorizeOpen = vi.fn<NonNullable<CreatePluginFileReferenceOwnerOptions["authorizeOpen"]>>(
      async () => {
        order.push("authorize");
        return true;
      },
    );
    const resolveForOpen = vi.fn<NonNullable<PluginFileReferenceWorkspaceFilePort["resolveForOpen"]>>(
      async (input) => {
        order.push("resolve");
        return {
          status: "resolved",
          identity: IDENTITY,
          path: `${input.workspaceRoot}/${input.relativePath}`,
          workspaceRoot: input.workspaceRoot,
        };
      },
    );
    const { owner } = fixture({ authorizeOpen, resolveForOpen });
    const issued = await issueDesktop(owner);
    if (issued.status !== "issued") throw new Error("expected issued");
    // 打开授权不在签发时消耗：选择与打开是两份独立授权。
    expect(authorizeOpen).not.toHaveBeenCalled();

    const opened = await owner.openWorkspaceFile({
      scope: DESKTOP_SCOPE,
      referenceId: issued.reference.referenceId,
      instance: HANDLE,
    });
    expect(opened).toEqual({
      status: "opened",
      reference: issued.reference,
      workspaceRoot: OPEN_ROOT,
      path: `/work/app/${OPEN_RELATIVE_PATH}`,
      expiresAt: expect.any(Number),
    });
    expect(order).toEqual(["authorize", "resolve"]);
    expect(authorizeOpen).toHaveBeenCalledOnce();
    expect(authorizeOpen).toHaveBeenCalledWith({
      scope: DESKTOP_SCOPE,
      instance: DESKTOP_INSTANCE,
      referenceId: issued.reference.referenceId,
    });
    expect(resolveForOpen).toHaveBeenCalledOnce();
    expect(resolveForOpen).toHaveBeenCalledWith({
      workspaceRoot: OPEN_ROOT,
      relativePath: OPEN_RELATIVE_PATH,
    });
    // 引用本体仍只有共享字段：根与相对路径是 Host 私有元数据，展示名只是 basename。
    expect(issued.reference.displayName).toBe("notes.txt");
    expect(JSON.stringify(issued.reference)).not.toContain("/work/app");
    expect(JSON.stringify(issued.reference)).not.toContain("src/");
  });

  it("fails closed without the separate open authorization", async () => {
    const withoutPort = fixture();
    const issued = await issueDesktop(withoutPort.owner);
    if (issued.status !== "issued") throw new Error("expected issued");
    await expect(
      withoutPort.owner.openWorkspaceFile({
        scope: DESKTOP_SCOPE,
        referenceId: issued.reference.referenceId,
        instance: HANDLE,
      }),
    ).resolves.toEqual({ status: "rejected", reason: "open-not-authorized" });
    expect(withoutPort.workspaceFiles.resolveForOpen).not.toHaveBeenCalled();

    for (const authorizeOpen of [
      async () => false,
      async () => {
        throw new Error("authority unavailable");
      },
    ]) {
      const denied = fixture({ authorizeOpen });
      const deniedIssue = await issueDesktop(denied.owner);
      if (deniedIssue.status !== "issued") throw new Error("expected issued");
      await expect(
        denied.owner.openWorkspaceFile({
          scope: DESKTOP_SCOPE,
          referenceId: deniedIssue.reference.referenceId,
          instance: HANDLE,
        }),
      ).resolves.toEqual({ status: "rejected", reason: "open-not-authorized" });
      expect(denied.workspaceFiles.resolveForOpen).not.toHaveBeenCalled();
    }
  });

  it("binds the open to the instance that issued the reference", async () => {
    const { owner, workspaceFiles } = fixture({ authorizeOpen: async () => true });
    const issued = await issueDesktop(owner);
    if (issued.status !== "issued") throw new Error("expected issued");

    for (const handle of [
      { ...HANDLE, pluginId: "plugin-b" },
      { ...HANDLE, instanceId: "page-b" },
      { ...HANDLE, surface: "panel" as const },
    ]) {
      await expect(
        owner.openWorkspaceFile({
          scope: DESKTOP_SCOPE,
          referenceId: issued.reference.referenceId,
          instance: handle,
        }),
      ).resolves.toEqual({ status: "rejected", reason: "open-not-authorized" });
    }
    expect(workspaceFiles.resolveForOpen).not.toHaveBeenCalled();
  });

  it("refuses references that were not issued for opening", async () => {
    // 客户端设备来源永远不能在桌面宿主上打开。
    const mobile = fixture({ authorizeOpen: async () => true });
    const clientFile = await mobile.owner.issueClientFile({
      scope: MOBILE_SCOPE,
      displayName: "a.txt",
      bytes: encoder.encode("x"),
    });
    if (clientFile.status !== "issued") throw new Error("expected issued");
    await expect(
      mobile.owner.openWorkspaceFile({
        scope: MOBILE_SCOPE,
        referenceId: clientFile.reference.referenceId,
        instance: HANDLE,
      }),
    ).resolves.toEqual({ status: "rejected", reason: "reference-not-openable" });

    // 适配器不回报锚定根/相对路径：这条引用不能参与打开。
    const noTarget = fixture({
      authorizeOpen: async () => true,
      workspaceRead: async () => ({
        status: "read",
        bytes: encoder.encode("hello"),
        displayName: "notes.txt",
      }),
    });
    const plain = await issueDesktop(noTarget.owner);
    if (plain.status !== "issued") throw new Error("expected issued");
    await expect(
      noTarget.owner.openWorkspaceFile({
        scope: DESKTOP_SCOPE,
        referenceId: plain.reference.referenceId,
        instance: HANDLE,
      }),
    ).resolves.toEqual({ status: "rejected", reason: "reference-not-openable" });

    // 文件系统没有 inode：无法证明“还是同一份文件”，同样不打开。
    const noIdentity = fixture({
      authorizeOpen: async () => true,
      workspaceRead: async () => ({
        status: "read",
        bytes: encoder.encode("hello"),
        displayName: "notes.txt",
        openTarget: { identity: null, relativePath: OPEN_RELATIVE_PATH, workspaceRoot: OPEN_ROOT },
      }),
    });
    const unverifiable = await issueDesktop(noIdentity.owner);
    if (unverifiable.status !== "issued") throw new Error("expected issued");
    await expect(
      noIdentity.owner.openWorkspaceFile({
        scope: DESKTOP_SCOPE,
        referenceId: unverifiable.reference.referenceId,
        instance: HANDLE,
      }),
    ).resolves.toEqual({ status: "rejected", reason: "reference-not-openable" });

    // 端口没有执行期解析入口：同样不打开。
    const withoutResolve = createPluginFileReferenceOwner({
      storage: {
        async put() {
          return { blobId: "blob-a" };
        },
        async read() {
          return encoder.encode("hello");
        },
        async remove() {},
      },
      workspaceFiles: {
        read: async () => ({
          status: "read",
          bytes: encoder.encode("hello"),
          displayName: "notes.txt",
          openTarget: {
            identity: IDENTITY,
            relativePath: OPEN_RELATIVE_PATH,
            workspaceRoot: OPEN_ROOT,
          },
        }),
      },
      authorize: async () => true,
      authorizeOpen: async () => true,
      now: () => 1_000,
      createReferenceId: () => "ref0000000000001",
    });
    const issued = await issueDesktop(withoutResolve);
    if (issued.status !== "issued") throw new Error("expected issued");
    await expect(
      withoutResolve.openWorkspaceFile({
        scope: DESKTOP_SCOPE,
        referenceId: issued.reference.referenceId,
        instance: HANDLE,
      }),
    ).resolves.toEqual({ status: "rejected", reason: "reference-not-openable" });
  });

  it("fails closed when the canonical root or the file identity changed", async () => {
    const resolvedTargets = [
      {
        status: "resolved" as const,
        identity: IDENTITY,
        path: "/work/app-other/src/notes.txt",
        workspaceRoot: "/work/app-other",
      },
      {
        status: "resolved" as const,
        identity: { dev: 7, ino: 12 },
        path: `/work/app/${OPEN_RELATIVE_PATH}`,
        workspaceRoot: OPEN_ROOT,
      },
    ];
    for (const resolved of resolvedTargets) {
      const { owner } = fixture({
        authorizeOpen: async () => true,
        resolveForOpen: async () => resolved,
      });
      const issued = await issueDesktop(owner);
      if (issued.status !== "issued") throw new Error("expected issued");
      await expect(
        owner.openWorkspaceFile({
          scope: DESKTOP_SCOPE,
          referenceId: issued.reference.referenceId,
          instance: HANDLE,
        }),
      ).resolves.toEqual({ status: "rejected", reason: "target-path-replaced" });
    }
  });

  it("maps execution-time resolution failures to stable codes", async () => {
    for (const reason of [
      "target-outside-workspace",
      "target-not-regular-file",
      "target-unreadable",
    ] as const) {
      const { owner } = fixture({
        authorizeOpen: async () => true,
        resolveForOpen: async () => ({ status: "rejected", reason }),
      });
      const issued = await issueDesktop(owner);
      if (issued.status !== "issued") throw new Error("expected issued");
      await expect(
        owner.openWorkspaceFile({
          scope: DESKTOP_SCOPE,
          referenceId: issued.reference.referenceId,
          instance: HANDLE,
        }),
      ).resolves.toEqual({ status: "rejected", reason });
    }

    const thrown = fixture({
      authorizeOpen: async () => true,
      resolveForOpen: async () => {
        throw new Error("io");
      },
    });
    const issued = await issueDesktop(thrown.owner);
    if (issued.status !== "issued") throw new Error("expected issued");
    await expect(
      thrown.owner.openWorkspaceFile({
        scope: DESKTOP_SCOPE,
        referenceId: issued.reference.referenceId,
        instance: HANDLE,
      }),
    ).resolves.toEqual({ status: "rejected", reason: "target-unreadable" });
  });

  it.each(["expired", "retired", "reissued"] as const)("does not return a late open target when the reference is %s", async (scenario) => {
    const { promise: started, resolve: start } = Promise.withResolvers<void>();
    const { promise: resume, resolve: finish } = Promise.withResolvers<void>();
    const { owner, setNow } = fixture({
      authorizeOpen: async () => true,
      createReferenceId: () => "ref0000000000001",
      limits: { ttlMs: 500 },
      resolveForOpen: async () => {
        start();
        await resume;
        return { status: "resolved", identity: IDENTITY, path: OPEN_ROOT + "/" + OPEN_RELATIVE_PATH, workspaceRoot: OPEN_ROOT };
      },
    });
    const issued = await issueDesktop(owner);
    if (issued.status !== "issued") throw new Error("expected issued");
    const opening = owner.openWorkspaceFile({ scope: DESKTOP_SCOPE, referenceId: issued.reference.referenceId, instance: DESKTOP_INSTANCE });
    await started;
    if (scenario === "retired") {
      await owner.retireAttachment({ attachmentId: DESKTOP_SCOPE.attachmentId });
    } else {
      setNow(1_500);
      if (scenario === "reissued") {
        await expect(owner.sweepExpired()).resolves.toBe(1);
        const replacement = await issueDesktop(owner);
        expect(replacement).toMatchObject({ status: "issued", reference: { referenceId: issued.reference.referenceId } });
      }
    }
    finish();
    await expect(opening).resolves.toEqual({ status: "missing", reason: scenario === "expired" ? "expired" : "unknown" });
  });

  it("expires, retires and rebinds opened references like reads", async () => {
    const expired = fixture({ authorizeOpen: async () => true, limits: { ttlMs: 500 } });
    const issued = await issueDesktop(expired.owner);
    if (issued.status !== "issued") throw new Error("expected issued");
    expired.setNow(1_500);
    await expect(
      expired.owner.openWorkspaceFile({
        scope: DESKTOP_SCOPE,
        referenceId: issued.reference.referenceId,
        instance: HANDLE,
      }),
    ).resolves.toEqual({ status: "missing", reason: "expired" });
    expect(expired.workspaceFiles.resolveForOpen).not.toHaveBeenCalled();
    expect(expired.blobs.size).toBe(0);

    const generation = fixture({ authorizeOpen: async () => true });
    const live = await issueDesktop(generation.owner);
    if (live.status !== "issued") throw new Error("expected issued");
    await expect(
      generation.owner.openWorkspaceFile({
        scope: { ...DESKTOP_SCOPE, connectionGeneration: 2 },
        referenceId: live.reference.referenceId,
        instance: HANDLE,
      }),
    ).resolves.toEqual({ status: "missing", reason: "generation-stale" });
    await expect(
      generation.owner.openWorkspaceFile({
        scope: { ...DESKTOP_SCOPE, attachmentId: "attachment-other" },
        referenceId: live.reference.referenceId,
        instance: HANDLE,
      }),
    ).resolves.toEqual({ status: "missing", reason: "scope-mismatch" });

    const retired = fixture({ authorizeOpen: async () => true });
    const gone = await issueDesktop(retired.owner);
    if (gone.status !== "issued") throw new Error("expected issued");
    await retired.owner.retireAttachment({ attachmentId: DESKTOP_SCOPE.attachmentId });
    await expect(
      retired.owner.openWorkspaceFile({
        scope: DESKTOP_SCOPE,
        referenceId: gone.reference.referenceId,
        instance: HANDLE,
      }),
    ).resolves.toEqual({ status: "missing", reason: "unknown" });
  });

  it("keeps the canonical root and relative path out of storage", async () => {
    const puts: Array<{ referenceId: string; bytes: Uint8Array }> = [];
    const { owner } = fixture({
      authorizeOpen: async () => true,
      storage: {
        async put(input) {
          puts.push(input);
          return { blobId: "blob-a" };
        },
        async read() {
          return encoder.encode("hello");
        },
        async remove() {},
      },
    });
    const issued = await issueDesktop(owner);
    if (issued.status !== "issued") throw new Error("expected issued");
    const opened = await owner.openWorkspaceFile({
      scope: DESKTOP_SCOPE,
      referenceId: issued.reference.referenceId,
      instance: HANDLE,
    });
    expect(opened.status).toBe("opened");
    expect(puts).toHaveLength(1);
    expect(Object.keys(puts[0] ?? {})).toEqual(["referenceId", "bytes"]);
    expect(JSON.stringify(puts.map((put) => put.referenceId))).not.toContain("work");
  });
});
