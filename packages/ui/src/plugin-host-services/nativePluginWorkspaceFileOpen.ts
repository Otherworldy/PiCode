import type {
  PluginPlatformOpenHostResult,
  PluginPlatformOpenWorkspaceFileRequest,
  PluginScopedPlatformIntentResult,
} from "@picode/shared";
import { createPluginScopedPlatformPort } from "./pluginScopedPlatformPort.js";
import type { PluginScopedPlatformPlatformPort } from "./scopedPlatformIntent.js";

interface NativePluginWorkspaceFileOpenInput {
  request: PluginPlatformOpenWorkspaceFileRequest;
  platform: PluginScopedPlatformPlatformPort;
  clientKind: "desktop" | "mobile" | "web";
  resolve?: ((request: PluginPlatformOpenWorkspaceFileRequest) => Promise<PluginPlatformOpenHostResult>) | undefined;
  trusted: boolean;
  isCurrent: () => boolean;
}

const intent = "open-workspace-file";
const denied = { intent, status: "rejected", reason: "reference-scope-mismatch" } as const;
const failed = { intent, status: "failed", reason: "open-failed" } as const;

export async function executeNativePluginWorkspaceFileOpen({
  request,
  platform,
  clientKind,
  resolve,
  trusted,
  isCurrent,
}: NativePluginWorkspaceFileOpenInput): Promise<PluginScopedPlatformIntentResult> {
  if (!trusted) return { intent, status: "rejected", reason: "gesture-missing" };
  if (!isCurrent()) return denied;

  const port = createPluginScopedPlatformPort({ clientKind, platform });
  const availability = port.availability().find((item) => item.intent === intent);
  if (availability && !availability.available) {
    return { intent, status: "unavailable", reason: availability.reason };
  }
  if (!resolve) return { intent, status: "unavailable", reason: "open-workspace-file-unavailable" };

  try {
    const resolved = await resolve(request);
    if (!isCurrent()) return denied;
    if (resolved.status === "unavailable") return { intent, ...resolved };
    if (resolved.status === "rejected") {
      if (resolved.reason === "reference-unknown" || resolved.reason === "reference-expired") {
        return { intent, status: "rejected", reason: resolved.reason };
      }
      return denied;
    }
    if (
      resolved.reference.referenceId !== request.referenceId ||
      resolved.reference.source !== "workspace"
    ) {
      return denied;
    }
    let consumed = false;
    const result = await port.run({
      intent,
      target: { kind: "workspace-file", path: resolved.path, workspaceRoot: resolved.workspaceRoot },
      consumeUserGesture: () => {
        if (consumed || !isCurrent()) return false;
        consumed = true;
        return true;
      },
    });
    // 平台诊断可能携带路径；这里只投影确定的公共回执。
    if (result.status === "completed") return { intent, status: "completed" };
    return result.status === "failed" ? failed : denied;
  } catch {
    return failed;
  }
}
