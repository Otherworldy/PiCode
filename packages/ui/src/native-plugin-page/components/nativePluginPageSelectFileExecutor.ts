import type { IPlatformService, ZCodeNativePluginPageControlResult } from "@picode/shared";
import type { IServiceAccessor } from "@picode/services";
import { executeNativePluginFileSelection } from "@/plugin-host-services/nativePluginFileSelection.js";
import type { NativePluginPageSelectFileExecutor } from "../contract.js";
import { pickNativePluginPageFile } from "../domain/filePicker.js";
import {
  nativePluginPageScopeKey,
  type NativePluginPageWorkspace,
} from "../domain/launchTarget.js";

/** `open` 回执里的页面实例句柄；投影字段由 CLI 给出，客户端不拼造。 */
export type NativePluginPageOpenedHandle = Extract<
  ZCodeNativePluginPageControlResult,
  { status: "opened" }
>["instance"];

/**
 * 把 `open` 投影宣告的 `select-file` 接到 Main 的可复用选择器/票据交接适配器。
 *
 * 客户端类别只按平台的真实能力判断：能交给系统文件选择框并得到本地路径的桌面才是 `desktop`，
 * 其余（配对手机 Web）是 `mobile`。该能力由 `open` 投影单独宣告，未宣告（或缺少选择服务）时
 * 根本不注入执行器，页面请求因此只能得到 `unavailable` / `file-selection-unavailable`。
 */
export function buildNativePluginPageSelectFileExecutor(input: {
  instance: NativePluginPageOpenedHandle;
  platform: IPlatformService | null;
  selectionService: IServiceAccessor["nativePluginPlatformSelectionService"];
  workspace: NativePluginPageWorkspace;
}): NativePluginPageSelectFileExecutor | undefined {
  const { instance, platform, selectionService, workspace } = input;
  if (!instance.scopedPlatformIntents?.includes("select-file")) return undefined;
  if (!platform || !selectionService) return undefined;
  const clientKind = platform.canSelectFilePath === true ? "desktop" : "mobile";
  const selectionWorkspace = { ...workspace, workspaceKey: nativePluginPageScopeKey(workspace) };
  return ({ isCurrent, trusted }) =>
    executeNativePluginFileSelection({
      clientKind,
      instance: { instanceId: instance.instanceId, pluginId: instance.pluginId, surface: "page" },
      isCurrent,
      selectClientFile: () => pickNativePluginPageFile(),
      selectWorkspaceFile: clientKind === "desktop" ? () => platform.selectFile() : undefined,
      service: selectionService,
      trusted,
      workspace: selectionWorkspace,
    });
}
