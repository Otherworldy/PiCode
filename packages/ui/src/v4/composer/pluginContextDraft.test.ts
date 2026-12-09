import { afterEach, describe, expect, it, vi } from "vitest";
import { persistV4ComposerDraft, readV4ComposerDraft } from "./composerDraftStore.js";
import { settleSubmittedPluginContexts } from "./pluginContextDraft.js";
import { authorizeComposerContextInput } from "./authorizeContextInput.js";
import type { PluginContextChoice } from "@picode/shared";
import type { INativePluginGuiService } from "@picode/services";
import type { CommandEnvelope } from "@picode/shared/picode-protocol-v4";
const ref = (receipt: string): PluginContextChoice => ({
  receipt,
  reference: {
    format: 1,
    pluginId: "demo",
    contributionId: "tickets",
    viewId: "v1",
    target: { scope: "workspace", workspaceKey: "A" },
    preview: { id: "ticket", version: "1", content: "read-only", label: "Test" },
  },
});
const first = ref("08c6819c-2186-4018-80d5-448d635a5ac7"),
  next = ref("ad49e5e8-0aff-4ecc-b31a-e099cdffd266");
afterEach(() => vi.unstubAllGlobals());
describe("per-composer structured selections", () => {
  it("failed sends leave the same draft on return; positive ACK settles only the original revision and selection", () => {
    const map = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => map.get(k) ?? null,
        setItem: (k: string, v: string) => map.set(k, v),
        removeItem: (k: string) => map.delete(k),
      },
    });
    const draft = { text: "my text", textRevision: 3, updatedAt: 1, pluginContexts: [first] };
    persistV4ComposerDraft("/repo", "A", "draft", draft);
    persistV4ComposerDraft("/repo", "B", "draft", { text: "other" });
    expect(readV4ComposerDraft("/repo", "B", "draft")?.pluginContexts).toBeUndefined();
    const restored = readV4ComposerDraft("/repo", "A", "draft")!;
    expect(restored.pluginContexts).toEqual([first]);
    expect(restored.text).toBe("my text");
    const sent = { text: draft.text, revision: 3 };
    expect(
      settleSubmittedPluginContexts(
        { ...restored, pluginContexts: [first, next] },
        [first.receipt],
        sent,
      ),
    ).toMatchObject({ text: "", pluginContexts: [next] });
    expect(
      settleSubmittedPluginContexts({ ...restored, textRevision: 5 }, [first.receipt], sent),
    ).toMatchObject({ text: "my text", textRevision: 5 });
    expect(settleSubmittedPluginContexts(restored, [next.receipt], sent)).toBe(restored);
  });
  it("only the frozen structured input requests handoff; an old Host cannot send without it", async () => {
    const workspace = { workspacePath: "/repo", workspaceIdentity: "A" },
      cmd = {
        type: "sendText",
        sessionId: "s",
        clientId: "c",
        commandId: "id",
        issuedAt: 1,
        payload: { text: "legacy" },
      } as CommandEnvelope;
    const request = vi
      .fn()
      .mockResolvedValue({ status: "contextInputAuthorized", authorized: true });
    const service = { request } as unknown as INativePluginGuiService;
    expect(authorizeComposerContextInput(cmd, workspace, service)).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
    const payload = {
      text: { format: "plugin-context-v1", text: "untouched", receipts: [first.receipt] },
    };
    await authorizeComposerContextInput({ ...cmd, payload }, workspace, service);
    expect(request).toHaveBeenCalledExactlyOnceWith({
      kind: "authorizeContextInput",
      type: "sendText",
      workspace,
      sessionId: "s",
      clientId: "c",
      commandId: "id",
      text: "untouched",
      receipts: [first.receipt],
    });
    request.mockRejectedValueOnce(new Error("unknown operation"));
    await expect(
      authorizeComposerContextInput({ ...cmd, payload }, workspace, service),
    ).rejects.toThrow("guard.pluginContextReselect");
  });
});
