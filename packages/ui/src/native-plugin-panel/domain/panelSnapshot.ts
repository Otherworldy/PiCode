import type { ZCodeNativePluginPanelResult } from "@picode/shared";
import type {
  NativePluginPanelSnapshot,
  NativePluginPanelSnapshotState,
} from "../contract.js";
import {
  collectNativePluginPanelInputRoutes,
  type NativePluginPanelInputRoute,
} from "./panelInput.js";
import { selectNativePluginPanelAllowedActions } from "./panelRunner.js";
import { parseNativePluginPanelView } from "./panelView.js";

/**
 * 把一次打开回执投影成可渲染的快照。
 *
 * 打开回执是宿主唯一的事实来源：贡献对不上本次目标、视树没通过 SDK 节点校验都按无权限处理，
 * 不渲染任何节点。动作集合只取「声明过且本次授权」的子集，输入路由也只从同一份校验后的视树
 * 收集，因此渲染器拿不到回执之外的任何权限。
 */

/** 一次已通过校验的快照连同它的动作与输入路由。 */
export interface NativePluginPanelOpenedSnapshot {
  allowedActionIds: ReadonlySet<string>;
  routes: ReadonlyMap<string, NativePluginPanelInputRoute>;
  snapshot: NativePluginPanelSnapshot;
}

export type NativePluginPanelSnapshotReadResult =
  | { status: "ready"; value: NativePluginPanelOpenedSnapshot }
  /** 回执不是本次目标（换会话、换贡献或宿主拒绝）。 */
  | { status: "unavailable" }
  /** 视树没通过 SDK 校验：按无权限处理。 */
  | { status: "invalid-view" };

export function readNativePluginPanelOpenedSnapshot(input: {
  contributionId: string;
  pluginId: string;
  result: ZCodeNativePluginPanelResult;
}): NativePluginPanelSnapshotReadResult {
  const { contributionId, pluginId, result } = input;
  if (
    result.status !== "opened" ||
    result.panel.pluginId !== pluginId ||
    result.panel.contributionId !== contributionId
  ) {
    return { status: "unavailable" };
  }
  const view = parseNativePluginPanelView({
    actionIds: result.panel.actionIds,
    viewJson: result.panel.viewJson,
  });
  if (!view) return { status: "invalid-view" };
  const runner = result.panel.runner;
  return {
    status: "ready",
    value: {
      allowedActionIds: new Set(
        selectNativePluginPanelAllowedActions({
          actionIds: result.panel.actionIds,
          runner: runner ?? null,
        }),
      ),
      routes: collectNativePluginPanelInputRoutes(view),
      snapshot: {
        actionIds: result.panel.actionIds,
        panel: result.panel,
        view,
        ...(result.panel.coldHistoryAvailable ? { coldHistoryAvailable: true as const } : {}),
        runner: runner
          ? { enabledActionIds: runner.enabledActionIds, instanceId: runner.instanceId }
          : null,
      },
    },
  };
}

/** 读取结果的终态：加载失败与不可用共用一个稳定状态，避免客户端猜原因。 */
export function snapshotStateForRead(
  read: NativePluginPanelSnapshotReadResult,
): NativePluginPanelSnapshotState {
  if (read.status === "ready") {
    return { loading: false, snapshot: read.value.snapshot, status: "ready" };
  }
  return { loading: false, snapshot: null, status: read.status };
}