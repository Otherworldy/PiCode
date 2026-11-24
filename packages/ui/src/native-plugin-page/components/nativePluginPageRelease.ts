import type { IServiceAccessor } from "@picode/services";
import { logger } from "@/logger.js";
import type { NativePluginPageWorkspace } from "../domain/launchTarget.js";

/** 释放句柄：捕获打开它的端口与工作区，恰好提交一次 `close`，不重试。 */
export function createNativePluginPageRelease(input: {
  service: NonNullable<IServiceAccessor["nativePluginPageService"]>;
  workspace: NativePluginPageWorkspace;
  instanceId: string;
}): () => void {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    input.service
      .control({ instanceId: input.instanceId, kind: "close", workspace: input.workspace })
      .catch((error: unknown) => {
        logger.warn("[native-plugin-page] 释放页面实例失败", {
          error: error instanceof Error ? error.message : String(error),
          instanceId: input.instanceId,
        });
      });
  };
}
