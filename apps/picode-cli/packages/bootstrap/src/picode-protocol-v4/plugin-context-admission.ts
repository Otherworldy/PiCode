import type { CommandEnvelope, CommandPayloadMap } from "@picode/shared/picode-protocol-v4";
import type { PluginContextReference } from "@picode/shared";
const accepted = Symbol("verified-plugin-context");
export type VerifyPluginContexts = (
  envelope: CommandEnvelope,
  receipts: readonly string[],
) => Promise<PluginContextReference[]>;
export function admittedPluginContexts(
  envelope: CommandEnvelope,
): PluginContextReference[] | undefined {
  return (envelope as CommandEnvelope & { [accepted]?: PluginContextReference[] })[accepted];
}
export async function preparePluginContexts(
  envelope: CommandEnvelope,
  verify: VerifyPluginContexts | undefined,
) {
  const input =
    envelope.type === "sendText"
      ? (envelope.payload as CommandPayloadMap["sendText"])
      : envelope.type === "createSession"
        ? (envelope.payload as CommandPayloadMap["createSession"]).firstInput
        : undefined;
  if (!input?.pluginContextReceipts) return;
  if (!verify || /^\s*\//u.test(input.text))
    throw Object.assign(new Error("Select the context again and send it as an ordinary prompt."), {
      reasonCode: "guard.pluginContextUnavailable",
    });
  const snapshots = await verify(envelope, input.pluginContextReceipts);
  // 私有 Symbol 只由本次准入写入。执行器复制信封时保留，RPC/历史与新命令不能伪造或继承。
  Object.assign(envelope, { [accepted]: snapshots });
}
