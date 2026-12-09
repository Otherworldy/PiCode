import type { INativePluginGuiService } from "@picode/services";
import type { ZCodeNativePluginGuiTarget } from "@picode/shared";
import {
  pluginContextWireTextSchema,
  type CommandEnvelope,
} from "@picode/shared/picode-protocol-v4";

/** The V4 client ID is not an attachment credential. Freeze the exact command on the selected GUI attachment. */
export function authorizeComposerContextInput(
  envelope: CommandEnvelope,
  workspace: ZCodeNativePluginGuiTarget["workspace"],
  service: INativePluginGuiService | undefined,
) {
  if (envelope.type !== "sendText" && envelope.type !== "createSession") return;
  const p = envelope.payload as { text?: unknown; firstInput?: { text?: unknown } };
  const text = envelope.type === "sendText" ? p.text : p.firstInput?.text;
  if (text === undefined || typeof text === "string") return;
  const wire = pluginContextWireTextSchema.safeParse(text);
  if (!wire.success || !service) throw new Error("guard.pluginContextReselect");
  return service
    .request({
      kind: "authorizeContextInput",
      workspace,
      type: envelope.type,
      sessionId: envelope.sessionId,
      commandId: envelope.commandId,
      clientId: envelope.clientId,
      ...{ text: wire.data.text, receipts: wire.data.receipts },
    })
    .catch(() => null)
    .then((result) => {
      if (result?.status !== "contextInputAuthorized" || !result.authorized)
        throw new Error("guard.pluginContextReselect");
    });
}
