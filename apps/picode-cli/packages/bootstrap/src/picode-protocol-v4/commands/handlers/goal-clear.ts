import type {
  CommandEnvelope,
  CommandPayloadMap,
  CommandResult,
} from "@picode/shared/picode-protocol-v4";
import { requireRecord } from "../record-access.js";
import type { V4CommandCoreHost } from "../types.js";

async function clearGoal(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const record = requireRecord(host, envelope.sessionId);
  if (!record.hosted)
    throw Object.assign(new Error("Goal clearing requires the Pi Host Goal owner"), {
      reasonCode: "fault.command.capabilityUnsupported",
    });
  // 关闭必须到达目标唯一所有者；只清 Composer 选择会被 paused Goal 的投影重新选中。
  await record.hosted.goal.clear(envelope.payload as CommandPayloadMap["clearGoal"]);
  return undefined;
}

export const goalClearHandlers = { clearGoal };
