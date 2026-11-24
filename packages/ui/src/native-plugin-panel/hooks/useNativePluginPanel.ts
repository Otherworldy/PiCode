import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ZCodeNativePluginHistoryRequest } from "@picode/shared";
import { logger } from "@/logger.js";
import type { NativePluginUiInvokeHandler } from "@/native-plugin-ui/index.js";
import type {
  NativePluginPanelListState,
  NativePluginPanelSnapshot,
  NativePluginPanelSnapshotState,
  NativePluginPanelState,
  NativePluginPanelTargetInput,
} from "../contract.js";
import {
  buildNativePluginPanelScopeKey,
  buildNativePluginPanelTarget,
  createNativePluginPanelRequestTracker,
  readNativePluginPanelPortId,
} from "../domain/panelRequest.js";
import {
  closeNativePluginPanelRunner,
  invokeNativePluginPanelRunner,
  NATIVE_PLUGIN_PANEL_STALE_INVOKE,
  type NativePluginPanelRunnerInstance,
} from "../domain/panelRunner.js";
import { startNativePluginPanelSnapshotLoop } from "../domain/panelObservation.js";
import {
  readNativePluginPanelOpenedSnapshot,
  snapshotStateForRead,
} from "../domain/panelSnapshot.js";
import { submitNativePluginPanelInput, type NativePluginPanelInputRoute } from "../domain/panelInput.js";
import { useNativePluginComposerContext } from "./useNativePluginComposerContext.js";
import { useNativePluginPanelConnection } from "./useNativePluginPanelConnection.js";

const EMPTY_LIST_STATE: NativePluginPanelListState = { loading: false, panels: [] };
const UNAVAILABLE_LIST_STATE: NativePluginPanelListState = { ...EMPTY_LIST_STATE, unavailable: true };
const IDLE_SNAPSHOT_STATE: NativePluginPanelSnapshotState = {
  loading: false,
  snapshot: null,
  status: "idle",
};
const LOADING_SNAPSHOT_STATE: NativePluginPanelSnapshotState = {
  loading: true,
  snapshot: null,
  status: "loading",
};

interface ScopedState<T> {
  scope: string | null;
  value: T;
}

/** 快照声明的会话输入路由：与 runner 句柄同生共死，句柄注销时同时清空。 */
interface AttachedPanelInput {
  allowedActionIds: ReadonlySet<string>;
  routes: ReadonlyMap<string, NativePluginPanelInputRoute>;
}

const EMPTY_INPUT: AttachedPanelInput = {
  allowedActionIds: new Set<string>(),
  routes: new Map<string, NativePluginPanelInputRoute>(),
};

/** 静态面板贡献列表：会话级读取，重连与 runtime 换代后重新列举。 */
export function useNativePluginPanelList(
  input: NativePluginPanelTargetInput,
): NativePluginPanelListState {
  const connection = useNativePluginPanelConnection(input);
  const [scopedState, setScopedState] = useState<ScopedState<NativePluginPanelListState>>({
    scope: null,
    value: EMPTY_LIST_STATE,
  });
  const trackerRef = useRef(createNativePluginPanelRequestTracker());
  const { runtimeRevision, services, workspaceKey } = connection;
  const { remoteSessionId, slot, workspaceIdentity, workspacePath } = input;
  const sessionId = input.sessionId;
  const enabled = input.enabled && Boolean(sessionId) && connection.rpcReady;
  const portId = readNativePluginPanelPortId(services);
  // 请求身份由端口实例与会话决定：会话切换、端口换代或 runtime 重启都切到新身份，
  // 因此新身份生效的那一帧就不会再渲染上一身份的列表。
  const requestScope = useMemo(
    () =>
      buildNativePluginPanelScopeKey({
        portId,
        remoteSessionId: remoteSessionId ?? null,
        runtimeRevision,
        sessionId: sessionId ?? "",
        workspaceKey,
      }),
    [portId, remoteSessionId, runtimeRevision, sessionId, workspaceKey],
  );

  useEffect(() => {
    if (!enabled || !sessionId) return;
    const tracker = trackerRef.current;
    const token = tracker.begin();
    setScopedState({ scope: requestScope, value: { loading: true, panels: [] } });
    services.zcodeAgentService
      .requestNativePluginSessionPanel(
        buildNativePluginPanelTarget(
          { remoteSessionId, workspaceIdentity, workspacePath },
          sessionId,
          { kind: "list" },
          slot,
        ),
      )
      .then((result) => {
        if (!tracker.isCurrent(token)) return;
        setScopedState({
          scope: requestScope,
          value: result.status === "listed" ? { loading: false, panels: result.panels } : UNAVAILABLE_LIST_STATE,
        });
      })
      .catch((error: unknown) => {
        // 读取失败独立于成功空列表，避免客户端显示缺少贡献。
        if (!tracker.isCurrent(token)) return;
        logger.warn("[native-plugin-panel] 列举会话面板失败", {
          error: error instanceof Error ? error.message : String(error),
        });
        setScopedState({ scope: requestScope, value: UNAVAILABLE_LIST_STATE });
      });
    return () => tracker.invalidate();
  }, [
    enabled,
    remoteSessionId,
    requestScope,
    services,
    sessionId,
    slot,
    workspaceIdentity,
    workspacePath,
  ]);

  if (!enabled) return input.enabled && sessionId ? UNAVAILABLE_LIST_STATE : EMPTY_LIST_STATE;
  if (scopedState.scope !== requestScope) return { loading: true, panels: [] };
  return scopedState.value;
}

/**
 * 单面板快照：挂载/重连后先建立失效基线（`observe`）再读取整份快照，并循环停等同一水位。
 *
 * 快照失效后先独立关闭旧句柄（不等待、不复用且不重放），再由观察循环重新 `observe` + `open`
 * 换一份重新授权的快照；宿主不支持观察时退回只读一次的既有行为。声明 `runner` 的面板由宿主
 * 在打开时签发实例句柄：本 hook 只持有句柄本身，目标、端口或 runtime 换代就关闭它。
 */
export function useNativePluginPanelSnapshot(
  input: NativePluginPanelTargetInput & { contributionId: string; pluginId: string },
): NativePluginPanelState {
  const connection = useNativePluginPanelConnection(input);
  const [scopedState, setScopedState] = useState<ScopedState<NativePluginPanelSnapshotState>>({
    scope: null,
    value: IDLE_SNAPSHOT_STATE,
  });
  const trackerRef = useRef(createNativePluginPanelRequestTracker());
  const activeSnapshotRef = useRef<NativePluginPanelSnapshot | null>(null);
  const activeRunnerRef = useRef<NativePluginPanelRunnerInstance | null>(null);
  const attachedInputRef = useRef<AttachedPanelInput>(EMPTY_INPUT);
  const { runtimeRevision, services, workspaceKey } = connection;
  const {
    contributionId,
    displayOnly,
    messageId,
    pluginId,
    remoteSessionId,
    slot,
    toolCallId,
    workspaceIdentity,
    workspacePath,
  } = input;
  const sessionId = input.sessionId;
  const enabled = input.enabled && Boolean(sessionId) && connection.rpcReady;
  const portId = readNativePluginPanelPortId(services);
  const requestScope = useMemo(
    () =>
      buildNativePluginPanelScopeKey({
        portId,
        remoteSessionId: remoteSessionId ?? null,
        runtimeRevision,
        sessionId: sessionId ?? "",
        workspaceKey,
      }),
    [portId, remoteSessionId, runtimeRevision, sessionId, workspaceKey],
  );

  // 选中目标属于快照身份：换一条消息或一次工具调用必须换一份快照，不能沿用上一个选择器。
  const snapshotScope = JSON.stringify([
    requestScope,
    pluginId,
    contributionId,
    displayOnly,
    messageId,
    slot,
    toolCallId,
  ]);

  // 目标切换或卸载在提交时撤销本地交付资格，不等被动 effect 的 IO 清理。
  useLayoutEffect(
    () => () => {
      activeSnapshotRef.current = null;
    },
    [enabled, services, snapshotScope, workspaceIdentity, workspacePath],
  );

  /** 同步撤销快照，再交还当前 runner 句柄，不等待回执。 */
  const releaseSnapshot = useCallback((): void => {
    activeSnapshotRef.current = null;
    const active = activeRunnerRef.current;
    activeRunnerRef.current = null;
    attachedInputRef.current = EMPTY_INPUT;
    if (active) closeNativePluginPanelRunner(active);
  }, []);

  useEffect(() => {
    if (!enabled || !sessionId) return;
    const tracker = trackerRef.current;
    const token = tracker.begin();
    const active = () => tracker.isCurrent(token);
    const loop = startNativePluginPanelSnapshotLoop({
      // 句柄只在打开它的目标上有效：续帧（invoke/close）沿用同一目标，不重算作用域。
      buildTarget: (operation) =>
        buildNativePluginPanelTarget(
          { remoteSessionId, workspaceIdentity, workspacePath },
          sessionId,
          operation,
          slot,
        ),
      isActive: active,
      onError: (phase, error) => {
        if (!active()) return;
        logger.warn("[native-plugin-panel] 面板快照失效观察未建立", {
          contributionId,
          error: error instanceof Error ? error.message : String(error),
          phase,
          pluginId,
        });
      },
      onInvalidated: () => {
        // 重新 observe 期间旧按钮仍可能可见，必须在任何重读或渲染前同步撤销。
        if (active()) releaseSnapshot();
      },
      onLoading: () => {
        if (!active()) return;
        setScopedState({ scope: snapshotScope, value: LOADING_SNAPSHOT_STATE });
      },
      onSnapshot: (result, target) => {
        // 迟到回执：句柄属于旧作用域，不能写进当前视图，也不能让它被泄漏。
        if (!active()) return;
        const runner = result.status === "opened" ? result.panel.runner : undefined;
        const instance: NativePluginPanelRunnerInstance | null = runner
          ? { instanceId: runner.instanceId, port: services, target }
          : null;
        const read = readNativePluginPanelOpenedSnapshot({ contributionId, pluginId, result });
        activeSnapshotRef.current = read.status === "ready" ? read.value.snapshot : null;
        if (read.status === "ready" && instance) {
          activeRunnerRef.current = instance;
          attachedInputRef.current = {
            allowedActionIds: read.value.allowedActionIds,
            routes: read.value.routes,
          };
        }
        setScopedState({
          scope: snapshotScope,
          value: snapshotStateForRead(read),
        });
      },
      onUnavailable: () => {
        if (!active()) return;
        setScopedState({
          scope: snapshotScope,
          value: { loading: false, snapshot: null, status: "unavailable" },
        });
      },
      port: services,
      selection: {
        contributionId,
        ...(displayOnly ? { displayOnly: true as const } : {}),
        ...(messageId ? { messageId } : {}),
        ...(toolCallId ? { toolCallId } : {}),
        pluginId,
      },
    });
    return () => {
      tracker.invalidate();
      // 卸载、换会话、换端口或 runtime 换代：先停循环（归还自己的水位），再交还句柄。
      loop.dispose();
      releaseSnapshot();
    };
  }, [
    contributionId,
    displayOnly,
    enabled,
    messageId,
    pluginId,
    releaseSnapshot,
    remoteSessionId,
    services,
    snapshotScope,
    sessionId,
    slot,
    toolCallId,
    workspaceIdentity,
    workspacePath,
  ]);

  // 真实手势将会话输入交给 Host 接纳，其他动作使用当前 runner 句柄。
  const invoke = useCallback<NativePluginUiInvokeHandler>(async (invocation) => {
    const instance = activeRunnerRef.current;
    const attached = attachedInputRef.current;
    const inputResult = await submitNativePluginPanelInput({
      actionId: invocation.actionId,
      allowedActionIds: attached.allowedActionIds,
      routes: attached.routes,
      ...(invocation.input === undefined ? {} : { input: invocation.input }),
      instance,
      isCurrent: (instanceId) => activeRunnerRef.current?.instanceId === instanceId,
    });
    if (inputResult) {
      if (inputResult.status !== "ok") {
        logger.warn("[native-plugin-panel] 面板输入未接纳", {
          actionId: invocation.actionId,
          code: inputResult.code,
          status: inputResult.status,
        });
      }
      return inputResult;
    }
    if (!instance) {
      // 实例已随卸载/换代关闭：不发请求，也不排队等一个新句柄。
      logger.warn("[native-plugin-panel] 面板实例已失效，拒绝本次调用", {
        actionId: invocation.actionId,
      });
      return NATIVE_PLUGIN_PANEL_STALE_INVOKE;
    }
    const result = await invokeNativePluginPanelRunner({
      actionId: invocation.actionId,
      instance,
      isCurrent: (instanceId) => activeRunnerRef.current?.instanceId === instanceId,
      ...(invocation.input === undefined ? {} : { input: invocation.input }),
    });
    if (result.status !== "ok") {
      logger.warn("[native-plugin-panel] 面板动作未成功", {
        actionId: invocation.actionId,
        code: result.code,
        status: result.status,
      });
    }
    return result;
  }, []);

  const state = !enabled
    ? IDLE_SNAPSHOT_STATE
    : scopedState.scope === snapshotScope
      ? scopedState.value
      : LOADING_SNAPSHOT_STATE;
  const coldHistoryAvailable = state.snapshot?.coldHistoryAvailable === true;
  const readHistory = useCallback(
    async (query: ZCodeNativePluginHistoryRequest) => {
      if (!coldHistoryAvailable || !sessionId) throw new Error("Cold session history unavailable");
      const response = await services.zcodeAgentService.requestNativePluginSessionPanel(
        buildNativePluginPanelTarget(
          { remoteSessionId, workspaceIdentity, workspacePath },
          sessionId,
          { kind: "readHistory", contributionId, pluginId, query },
        ),
      );
      if (response.status !== "history") throw new Error("Cold session history unavailable");
      return response.history;
    },
    [
      coldHistoryAvailable,
      contributionId,
      pluginId,
      remoteSessionId,
      services,
      sessionId,
      workspaceIdentity,
      workspacePath,
    ],
  );
  const addComposerContext = useNativePluginComposerContext(input, services, activeSnapshotRef);
  return useMemo(
    () => ({
      ...state,
      addComposerContext,
      invoke,
      readHistory: coldHistoryAvailable ? readHistory : undefined,
    }),
    [addComposerContext, coldHistoryAvailable, invoke, readHistory, state],
  );
}
