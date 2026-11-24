import {
  zcodeNativePluginProjectsPageParamsSchema,
  zcodeNativePluginProjectsResultSchema,
  zcodeNativePluginProjectsSnapshotParamsSchema,
  zcodeProtocolMethods,
  type ZCodeNativePluginProjectsPageRequest,
  type ZCodeNativePluginProjectsPageResult,
  type ZCodeNativePluginProjectsView,
} from "@picode/shared";
import type { ZCodeProtocolAgentServerContext } from "./server-types.js";

/**
 * 私有 stdio 读路径的显式超时：Host 未接入或迟迟不回时按「不可用」结算。
 * 不重试是规格的一部分——重试会把「读一次」变成隐含的重放。
 */
export const NATIVE_PLUGIN_PROJECTS_TIMEOUT_MS = 5_000;

/**
 * 窗口 Host 项目目录的只读客户端（OpenSpec 3.1 的插件项目目录读面）。
 *
 * 请求帧严格为空：不带工作区、附件、成员 id 或任何路径，目标只由 Host 从当前受信附件推导。
 * 调用方只拿得到有界、无路径的投影或一次失败；没有窗口目录、远端 Host、请求失败、取消与超时
 * 都不交付值，也不退化成空目录。失败原因由调用方统一折叠成「不可用」，不向插件透传。
 */
export function createNativePluginProjectsReader(
  client: Pick<ZCodeProtocolAgentServerContext, "requestClient">,
): (signal: AbortSignal) => Promise<ZCodeNativePluginProjectsView> {
  return async (signal) => {
    const result = await client.requestClient(
      zcodeProtocolMethods.nativePluginReadProjects,
      zcodeNativePluginProjectsSnapshotParamsSchema.parse(
        // 整份快照分支只能是空选择器：显式分页选择器不在这一条读面上。
        {},
      ),
      zcodeNativePluginProjectsResultSchema,
      { signal, timeoutMs: NATIVE_PLUGIN_PROJECTS_TIMEOUT_MS },
    );
    // 交付边界自己再校验一次：传输层与 Host 实现都不决定插件能看到什么。
    const response = zcodeNativePluginProjectsResultSchema.parse(result);
    if (response.status !== "available") {
      // 未初始化、未接入与读取失败对插件是同一件事：不给原因、不给空目录。
      throw new Error("Host project directory is unavailable");
    }
    return response.view;
  };
}

/**
 * 项目目录的显式分页读客户端（`projects.list`）：一页、稳定失败码或不可用。
 *
 * 选择器在这里先按帧契约校验（只允许修订号、页位置与页大小），伪造字段在发帧之前就被拒绝。
 * 分页路径不交付整份快照：Host 回了 `available` 也只当不可用，不把未分页的形状漏给插件。
 * 一次调用最多一帧，不重试——修订号冲突由插件自己重读目录后继续。
 */
export function createNativePluginProjectsPageReader(
  client: Pick<ZCodeProtocolAgentServerContext, "requestClient">,
): (
  page: ZCodeNativePluginProjectsPageRequest,
  signal: AbortSignal,
) => Promise<ZCodeNativePluginProjectsPageResult> {
  return async (page, signal) => {
    const result = await client.requestClient(
      zcodeProtocolMethods.nativePluginReadProjects,
      zcodeNativePluginProjectsPageParamsSchema.parse({ page }),
      zcodeNativePluginProjectsResultSchema,
      { signal, timeoutMs: NATIVE_PLUGIN_PROJECTS_TIMEOUT_MS },
    );
    const response = zcodeNativePluginProjectsResultSchema.parse(result);
    return response.status === "page" || response.status === "failed"
      ? response
      : { status: "unavailable" };
  };
}