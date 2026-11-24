import type { IServiceAccessor } from "@picode/services";
import type { ZCodeNativePluginPageTarget } from "@picode/shared";

type PageControl = Pick<NonNullable<IServiceAccessor["nativePluginPageService"]>, "control">;

export async function listNativePluginPages(
  service: PageControl,
  workspace: ZCodeNativePluginPageTarget["workspace"],
  isCurrent: () => boolean,
) {
  try {
    const result = await service.control({ kind: "listWithNavigation", workspace });
    if (result.status === "listedWithNavigation") return isCurrent() ? result : undefined;
  } catch {
    // 旧 Host 会拒绝新操作；仅在本次只读列表仍有效时向同一端口回退。
  }
  if (!isCurrent()) return undefined;
  try {
    const result = await service.control({ kind: "list", workspace });
    return isCurrent() && result.status === "listed" ? result : undefined;
  } catch {
    return undefined;
  }
}
