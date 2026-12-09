import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { readPiInputIdentity } from "./pi-input-identity.js";

/** Project into the model request only. Never change the admitted user text or append another user message. */
export function projectPluginReferences(messages: AgentMessage[]): AgentMessage[] {
  return messages.map((message) => {
    if (message.role !== "user" || !("picodeInput" in message)) return message;
    const identity = readPiInputIdentity(message.picodeInput);
    const refs = identity?.conversationInputIntent?.pluginReferences ?? identity?.pluginReferences;
    if (!refs?.length) return message;
    const original =
      typeof message.content === "string"
        ? [{ type: "text" as const, text: message.content }]
        : message.content;
    return {
      ...message,
      content: [
        ...original,
        ...refs.map((ref) => ({
          type: "text" as const,
          text: JSON.stringify({
            type: "plugin_reference",
            plugin: ref.pluginId,
            source: ref.contributionId,
            id: ref.preview.id,
            label: ref.preview.label,
            version: ref.preview.version,
            content: ref.preview.content,
          }),
        })),
      ],
    };
  });
}
