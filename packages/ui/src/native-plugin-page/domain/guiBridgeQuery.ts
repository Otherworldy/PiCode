import { zcodeNativePluginApiQuerySchema, type ZCodeNativePluginApiAvailability, type ZCodeNativePluginApiQuery } from "@picode/shared";

export type PageApiInspector = (query: ZCodeNativePluginApiQuery) => Promise<ZCodeNativePluginApiAvailability>;

/** Invokes only the Host-selected instance inspector, never the plugin's action/runner. */
export function dispatchPageApiQuery(
  data: Record<string, unknown>, inspect: PageApiInspector | undefined,
  post: (frame: Record<string, unknown>) => void,
): boolean {
  if (data.type !== "guiQueryApi") return false;
  const { requestId } = data;
  if (typeof requestId !== "string" || !requestId || requestId.length > 256) return true;
  const done = (result: ZCodeNativePluginApiAvailability) => post({ type: "guiQueryApiResult", requestId, result });
  const query = zcodeNativePluginApiQuerySchema.safeParse(data.query);
  if (!query.success) done({ status: "unknown" });
  else if (!inspect) done({ status: "unsupported_host" });
  else void inspect(query.data).then(done, () => done({ status: "unknown" }));
  return true;
}
