import type { ZCodeNativePluginGuiResult, ZCodeNativePluginGuiTarget } from "@picode/shared";
import type { PluginGuiHostWorkspace } from "../contract.js";

/** 只协商目录读取。旧 Host 严格校验请求，需去掉新增字段后再读原公开目录。 */
export async function readPluginDirectory(
  service: { request(q: ZCodeNativePluginGuiTarget): Promise<ZCodeNativePluginGuiResult> },
  workspace: PluginGuiHostWorkspace,
  sessionId?: string,
) {
  const target = { workspace, ...(sessionId ? { sessionId } : {}) };
  const query = { ...target, kind: "listPublicContributions" } as const;
  const popup = await service.request({ ...query, includeModelPopup: true }).catch(() => undefined);
  if (popup?.status === "contributions") return popup;
  const modern = await service.request(query).catch(() => undefined);
  return modern?.status === "contributions"
    ? modern
    : service.request({ ...target, kind: "listContributions" });
}
