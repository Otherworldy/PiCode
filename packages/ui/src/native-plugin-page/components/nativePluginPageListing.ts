import type { IServiceAccessor } from "@picode/services";
import type { ZCodeNativePluginPageTarget } from "@picode/shared";

type PageControl = Pick<NonNullable<IServiceAccessor["nativePluginPageService"]>, "control">;

export async function listNativePluginPages(
  service: PageControl,
  workspace: ZCodeNativePluginPageTarget["workspace"],
  isCurrent: () => boolean,
) {
  if (!isCurrent()) return undefined;
  try {
    const result = await service.control({ kind: "list", workspace });
    return isCurrent() && result.status === "listed" ? result : undefined;
  } catch {
    return undefined;
  }
}
