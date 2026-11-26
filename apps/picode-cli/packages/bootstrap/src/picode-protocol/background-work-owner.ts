import type { SessionId, SessionInfo } from "@picode/contracts";
import type { BackgroundBashOutputResult } from "@picode/shared";
import type { ZCodeProtocolAgentServerContext } from "./server-types.js";

/** 只查询现存执行器，绝不为查看输出恢复 runtime。 */
export async function readBackgroundBashOutputFromOwner(
  context: ZCodeProtocolAgentServerContext,
  sessionId: string,
  workId: string,
): Promise<BackgroundBashOutputResult> {
  const visited = new Set<string>();
  let current: string | undefined = sessionId;
  while (current && !visited.has(current)) {
    visited.add(current);
    const live = context.sessions.get(current);
    if (live) {
      const result = live.app
        ? await live.app.readBackgroundBashOutput(workId, sessionId)
        : ({ kind: "unavailable", workId } as const);
      if (result.kind !== "unavailable") return result;
    }
    const stored: SessionInfo | null | undefined = await context.deps.sessionStore?.getSession(
      current as SessionId,
    );
    current = stored?.parentID ? String(stored.parentID) : undefined;
  }
  return { kind: "unavailable", workId };
}
