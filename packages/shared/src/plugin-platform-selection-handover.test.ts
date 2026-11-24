import { describe, expect, it } from "vitest";
import { parsePluginScopedPlatformIntentResult } from "./plugin-scoped-platform-intents.js";
import {
  decodePluginPlatformHandoverBytes,
  encodePluginPlatformHandoverBytes,
  parsePluginPlatformHandoverRequest,
  parsePluginPlatformSelectionTicket,
  pluginPlatformHandoverByteLength,
  pluginPlatformHandoverReceipt,
  pluginPlatformSelectionSourceMatchesClient,
  PLUGIN_PLATFORM_SELECTION_LIMITS,
  PLUGIN_PLATFORM_SELECTION_MAX_BASE64_CHARS,
  PLUGIN_PLATFORM_SELECTION_MAX_BYTES,
  type PluginPlatformHandoverHostResult,
} from "./plugin-platform-selection-handover.js";

const TICKET = "A".repeat(43);
const encoder = new TextEncoder();

function workspaceFrame(path = "/work/app/src/index.ts") {
  return { ticketId: TICKET, selection: { source: "workspace", path } };
}

function clientFrame(bytes: Uint8Array, displayName = "photo.png") {
  return {
    ticketId: TICKET,
    selection: {
      source: "client-device",
      displayName,
      contentLength: bytes.byteLength,
      base64: encodePluginPlatformHandoverBytes(bytes),
    },
  };
}

describe("票据形状", () => {
  it("只接受 43 字符 base64url 票据 ID", () => {
    expect(
      parsePluginPlatformSelectionTicket({ ticketId: TICKET, source: "workspace", expiresAt: 1 }),
    ).toEqual({ ticketId: TICKET, source: "workspace", expiresAt: 1 });
    for (const ticketId of ["A".repeat(42), "A".repeat(44), `${"A".repeat(42)}/`, "..", ""]) {
      expect(
        parsePluginPlatformSelectionTicket({ ticketId, source: "workspace", expiresAt: 1 }),
      ).toBeNull();
    }
  });

  it("签发回执无法携带 scope、实例、工作区或路径", () => {
    expect(
      parsePluginPlatformSelectionTicket({
        ticketId: TICKET,
        source: "workspace",
        expiresAt: 1,
        workspaceKey: "/work/app",
      }),
    ).toBeNull();
    expect(
      parsePluginPlatformSelectionTicket({ ticketId: TICKET, source: "web", expiresAt: 1 }),
    ).toBeNull();
  });

  it("票据寿命是两分钟的有界窗口", () => {
    expect(PLUGIN_PLATFORM_SELECTION_LIMITS.ttlMs).toBe(120_000);
    expect(PLUGIN_PLATFORM_SELECTION_LIMITS.maxTickets).toBe(32);
  });
});

describe("交接帧解析", () => {
  it("接受桌面工作区路径与手机有界字节", () => {
    const workspace = parsePluginPlatformHandoverRequest(workspaceFrame());
    expect(workspace).toEqual({
      ok: true,
      request: workspaceFrame(),
    });

    const bytes = encoder.encode("hello");
    const client = parsePluginPlatformHandoverRequest(clientFrame(bytes));
    expect(client.ok).toBe(true);
    if (!client.ok) return;
    if (client.request.selection.source !== "client-device") throw new Error("expected client");
    expect(decodePluginPlatformHandoverBytes(client.request.selection.base64)).toEqual(bytes);
  });

  it("插件自报的工作区、客户端类别、实例或连接按 unexpected-field 拒绝", () => {
    const frame = workspaceFrame();
    for (const extra of [
      { workspaceKey: "/work/other" },
      { clientKind: "mobile" },
      { pluginId: "evil" },
      { instanceId: "instance-a" },
      { connectionAttachmentId: "attachment-a" },
      { selection: { ...frame.selection, workspaceKey: "/work/other" } },
    ]) {
      const parsed = parsePluginPlatformHandoverRequest({ ...frame, ...extra });
      expect(parsed).toEqual({ ok: false, reason: "unexpected-field" });
    }
  });

  it("坏票据、坏载荷与非对象帧分别归类", () => {
    expect(parsePluginPlatformHandoverRequest(null)).toEqual({
      ok: false,
      reason: "invalid-request",
    });
    expect(parsePluginPlatformHandoverRequest({ ...workspaceFrame(), ticketId: "short" })).toEqual({
      ok: false,
      reason: "malformed-ticket",
    });
    expect(parsePluginPlatformHandoverRequest({ ...workspaceFrame(), selection: {} })).toEqual({
      ok: false,
      reason: "invalid-selection",
    });
    expect(
      parsePluginPlatformHandoverRequest({
        ...workspaceFrame(),
        selection: { source: "workspace", path: "" },
      }),
    ).toEqual({ ok: false, reason: "invalid-selection" });
    expect(
      parsePluginPlatformHandoverRequest({
        ...clientFrame(encoder.encode("x")),
        selection: {
          source: "client-device",
          displayName: "a.png",
          contentLength: 1,
          base64: "!!",
        },
      }),
    ).toEqual({ ok: false, reason: "invalid-selection" });
  });

  it("少报 contentLength 或超过字节上限都拒绝", () => {
    const bytes = encoder.encode("hello");
    const frame = clientFrame(bytes);
    expect(
      parsePluginPlatformHandoverRequest({
        ...frame,
        selection: { ...frame.selection, contentLength: 4 },
      }),
    ).toEqual({ ok: false, reason: "invalid-selection" });

    expect(
      parsePluginPlatformHandoverRequest({
        ...frame,
        selection: {
          ...frame.selection,
          contentLength: PLUGIN_PLATFORM_SELECTION_MAX_BYTES + 1,
        },
      }),
    ).toEqual({ ok: false, reason: "selection-too-large" });
  });

  it("base64 只允许标准字母表并按 4 字符分组", () => {
    expect(encodePluginPlatformHandoverBytes(new Uint8Array())).toBe("");
    expect(pluginPlatformHandoverByteLength("")).toBe(0);
    expect(pluginPlatformHandoverByteLength("aGVsbG8=")).toBe(5);
    expect(pluginPlatformHandoverByteLength("aGVsbG8")).toBeNull();
    expect(pluginPlatformHandoverByteLength("aGVsbG8==")).toBeNull();
    expect(pluginPlatformHandoverByteLength("aGVs-bG8=")).toBeNull();
    expect(PLUGIN_PLATFORM_SELECTION_MAX_BASE64_CHARS).toBe(
      Math.ceil(PLUGIN_PLATFORM_SELECTION_MAX_BYTES / 3) * 4,
    );
  });

  it("编解码往返保持字节内容", () => {
    const bytes = new Uint8Array([0, 1, 2, 253, 254, 255, 65, 66, 67]);
    const encoded = encodePluginPlatformHandoverBytes(bytes);
    expect(decodePluginPlatformHandoverBytes(encoded)).toEqual(bytes);
    expect(decodePluginPlatformHandoverBytes("")).toEqual(new Uint8Array());
  });
});

describe("来源与客户端配对", () => {
  it("桌面只签工作区来源，手机只签客户端来源，Web 一律不签", () => {
    expect(pluginPlatformSelectionSourceMatchesClient("workspace", "desktop")).toBe(true);
    expect(pluginPlatformSelectionSourceMatchesClient("client-device", "desktop")).toBe(false);
    expect(pluginPlatformSelectionSourceMatchesClient("client-device", "mobile")).toBe(true);
    expect(pluginPlatformSelectionSourceMatchesClient("workspace", "mobile")).toBe(false);
    expect(pluginPlatformSelectionSourceMatchesClient("workspace", "web")).toBe(false);
    expect(pluginPlatformSelectionSourceMatchesClient("client-device", "web")).toBe(false);
  });
});

describe("共享回执映射", () => {
  const reference = {
    referenceId: "reference-0123456789",
    source: "workspace",
    displayName: "index.ts",
  } as const;

  // 映射出的每一帧都必须能通过共享回执解析：bridge 可以把结果直接回帧，不需要再加工。
  function receiptFor(result: PluginPlatformHandoverHostResult) {
    const receipt = pluginPlatformHandoverReceipt(result);
    expect(parsePluginScopedPlatformIntentResult(receipt)).toEqual(receipt);
    return receipt;
  }

  it("交接成功只回受管引用", () => {
    expect(receiptFor({ status: "handed-over", reference })).toEqual({
      intent: "select-file",
      status: "selected",
      reference,
    });
  });

  it("票据类结果落到引用稳定码", () => {
    expect(receiptFor({ status: "rejected", reason: "ticket-unknown" })).toEqual({
      intent: "select-file",
      status: "rejected",
      reason: "reference-unknown",
    });
    expect(receiptFor({ status: "rejected", reason: "ticket-used" })).toEqual({
      intent: "select-file",
      status: "rejected",
      reason: "reference-unknown",
    });
    expect(receiptFor({ status: "rejected", reason: "ticket-expired" })).toEqual({
      intent: "select-file",
      status: "rejected",
      reason: "reference-expired",
    });
  });

  it("未配对与实例失效落到 client-not-paired", () => {
    for (const reason of [
      "attachment-not-attested",
      "instance-not-authorized",
      "attachment-not-authorized",
    ] as const) {
      expect(receiptFor({ status: "rejected", reason })).toEqual({
        intent: "select-file",
        status: "rejected",
        reason: "client-not-paired",
      });
    }
  });

  it("作用域与形状不一致落到 scope/target 稳定码", () => {
    for (const reason of [
      "attachment-mismatch",
      "source-mismatch",
      "invalid-scope",
      "attachment-generation-stale",
    ] as const) {
      expect(receiptFor({ status: "rejected", reason })).toEqual({
        intent: "select-file",
        status: "rejected",
        reason: "reference-scope-mismatch",
      });
    }
    for (const reason of [
      "invalid-request",
      "target-outside-workspace",
      "target-not-regular-file",
      "target-unreadable",
    ] as const) {
      expect(receiptFor({ status: "rejected", reason })).toEqual({
        intent: "select-file",
        status: "rejected",
        reason: "target-kind-mismatch",
      });
    }
  });

  it("超限、容量与读写失败落到 file-handover-failed", () => {
    for (const reason of ["target-too-large", "file-too-large", "reference-capacity"] as const) {
      expect(receiptFor({ status: "rejected", reason })).toEqual({
        intent: "select-file",
        status: "failed",
        reason: "file-handover-failed",
      });
    }
    for (const reason of [
      "source-read-failed",
      "storage-write-failed",
      "storage-read-failed",
      "reference-id-unavailable",
    ] as const) {
      expect(receiptFor({ status: "failed", reason })).toEqual({
        intent: "select-file",
        status: "failed",
        reason: "file-handover-failed",
      });
    }
  });

  it("回执序列化后不含票据、路径、工作区 key 或存储键", () => {
    const serialized = JSON.stringify(
      receiptFor({ status: "handed-over", reference }),
    ).toLowerCase();
    for (const forbidden of ["ticket", "workspacekey", "/work/app", "blob", "attachment"]) {
      expect(serialized.includes(forbidden)).toBe(false);
    }
  });
});
