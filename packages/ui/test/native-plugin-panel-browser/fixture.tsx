import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ServiceProvider } from "@/hooks/useServices.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { getActiveSidePaneTab, type WorkspaceSidePaneState } from "@/lib/workspaceSidePane.js";
import {
  buildNativePluginCapsuleEntryId,
  NativePluginCapsuleBody,
  NativePluginCapsuleEntryItems,
  NativePluginComposerToolbarItems,
  NativePluginPanelLauncherItems,
  NativePluginPanelPane,
  NativePluginPanelProvider,
  openNativePluginPanelSidePane,
  resolveNativePluginCapsuleBodyRef,
} from "@/native-plugin-panel/index.js";
import type {
  NativePluginCapsuleRef,
  NativePluginPanelSidePaneTab,
  OpenNativePluginPanelSideTabRequest,
} from "@/native-plugin-panel/contract.js";
import { TabStoreProvider } from "@/store/TabStoreProvider.js";

/**
 * 原生插件会话面板的浏览器回归夹具。
 *
 * 渲染真实的 NativePluginPanelProvider / LauncherItems / Pane，跑在真实的
 * ServiceProvider + TabStoreProvider 上；只把 Agent 服务换成受控桩：
 * 每次 `requestNativePluginSessionPanel` 都挂起，由回归脚本显式交付或丢弃，
 * 并按服务端口实例（generation）区分身份，用来验证迟到回执不会显示。
 *
 * 面板帧按协议形状记录（`list` / `open` / `invoke` / `close`），因此能断言一次手势
 * 只产生一条 `invoke`、命令 ID 不复用、句柄换代后先 `close` 再重新打开。
 * 本夹具不模拟真实配对手机，也不模拟 ZIP 安装与 Host 侧授权。
 */

const params = new URLSearchParams(location.search);
const layout = params.get("layout") === "narrow" ? "narrow" : "desktop";
const locale = params.get("locale") === "zh-CN" ? "zh-CN" : "en-US";
// 胶囊场景只挂载状态胶囊的两处扩展点（入口 + 正文），不叠加侧栏面板入口：
// 同一会话因此只有一个 `list` 请求，回执不会被两个挂载点抢走。
const capsuleMode = params.get("capsule") === "1";
const composerMode = params.get("composer") === "1";
localStorage.setItem("zcode-locale-preference", locale);

const WORKSPACE_PATH = "/work/native-plugin-panel";
// 与 AnimatedSidePanePanel 里"打开标签页"入口同一套按钮样式；外层沿用生产的列表容器类名。
// 夹具不加载 Tailwind 样式表，所以窄屏只验证可操作性与类契约，不断言像素截断。
const OPEN_TAB_LAUNCHER_BUTTON_CLASS =
  "side-pane-open-tab-button flex h-12 min-w-0 items-center gap-3 rounded-xl bg-surface px-3 text-ui-base font-medium text-foreground transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

interface PanelRef {
  pluginId: string;
  contributionId: string;
  title: string;
  /** 胶囊入口指向的正文贡献 ID：只由 Host 列举回执给出。 */
  bodyContributionId?: string;
  slot?: string;
}

interface RunnerHandle {
  instanceId: string;
  enabledActionIds: readonly string[];
}

type PanelOperation =
  | { kind: "list"; slot?: string }
  | { kind: "open"; pluginId: string; contributionId: string; slot?: string; displayOnly?: true }
  | {
      kind: "invoke";
      instanceId: string;
      commandId: string;
      actionId: string;
      input?: Record<string, string | number | boolean>;
    }
  | { kind: "close"; instanceId: string }
  | { kind: "observe"; pluginId: string; contributionId: string; slot?: string }
  | { kind: "await"; pluginId: string; contributionId: string; slot?: string; watermark: string }
  | { kind: "release"; watermark: string };

interface PanelTarget {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  sessionId: string;
  operation: PanelOperation;
}

interface PanelCall {
  index: number;
  gen: number;
  kind: PanelOperation["kind"];
  sessionId: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  /** 列举与打开显式声明的扩展点；`invoke`/`close` 不带该字段。 */
  slot?: string;
  pluginId?: string;
  contributionId?: string;
  instanceId?: string;
  commandId?: string;
  actionId?: string;
  input?: Record<string, string | number | boolean>;
  watermark?: string;
  displayOnly?: true;
  state: "pending" | "resolved";
}

interface PanelSnapshotPayload {
  view: unknown;
  actionIds?: readonly string[];
  runner?: RunnerHandle;
}

interface InvokeReply {
  outcome: "error" | "ok" | "rejected";
  code?: string;
}

interface Scenario {
  readonly layout: string;
  calls(): PanelCall[];
  resolveList(gen: number, sessionId: string, panels: PanelRef[]): boolean;
  resolveOpen(
    gen: number,
    sessionId: string,
    ref: PanelRef,
    payload: PanelSnapshotPayload,
  ): boolean;
  resolveInvoke(gen: number, commandId: string, reply: InvokeReply): boolean;
  /** 让挂起的停等回答失效：客户端应关闭旧句柄并重新 observe + open。 */
  invalidateParkedWait(gen: number, sessionId: string, contributionId: string): boolean;
  setComposerViewRevoked(revoked: boolean): void;
  resumeComposerObservation(): void;
  setSession(sessionId: string | null): void;
  /** 换一代服务端口实例（重连），旧端口的在途回执必须丢弃。 */
  reconnect(): void;
  /** Agent runtime 换代事件：同一端口也要重新列举/重读。 */
  restartRuntime(): void;
  /** 关闭本端侧栏标签：面板卸载时必须交还 runner 实例。 */
  closePane(): void;
}

declare global {
  interface Window {
    nativePluginPanelScenario?: Scenario;
  }
}

const calls: PanelCall[] = [];
const deferreds = new Map<number, { resolve: (value: unknown) => void }>();
const runtimeListeners = new Map<number, Set<(event: { workspaceKey: string }) => void>>();
const serviceAccessors = new Map<number, unknown>();

/**
 * 观察模式：`?observe=1` 的夹具代表一个支持失效观察的 Host。
 * 默认夹具代表旧 Host：`observe` 按无效帧拒绝，面板退回只 `open` 一次的既有读取。
 */
const observationMode = params.get("observe") === "1";
let resumeComposerObservation = () => {};
let composerViewRevoked = false;

function recordPending(target: PanelTarget, gen: number): Promise<unknown> {
  const operation = target.operation;
  const call: PanelCall = {
    index: calls.length,
    gen,
    kind: operation.kind,
    sessionId: target.sessionId,
    workspacePath: target.workspacePath,
    state: "pending",
    ...(target.workspaceIdentity ? { workspaceIdentity: target.workspaceIdentity } : {}),
    ...(target.remoteSessionId ? { remoteSessionId: target.remoteSessionId } : {}),
    ...(operation.kind === "open" || operation.kind === "observe" || operation.kind === "await"
      ? { contributionId: operation.contributionId, pluginId: operation.pluginId }
      : {}),
    ...((operation.kind === "list" ||
      operation.kind === "open" ||
      operation.kind === "observe" ||
      operation.kind === "await") &&
    operation.slot
      ? { slot: operation.slot }
      : {}),
    ...(operation.kind === "invoke"
      ? {
          actionId: operation.actionId,
          commandId: operation.commandId,
          instanceId: operation.instanceId,
          ...(operation.input ? { input: operation.input } : {}),
        }
      : {}),
    ...(operation.kind === "open" && operation.displayOnly ? { displayOnly: true } : {}),
    ...(operation.kind === "close" ? { instanceId: operation.instanceId } : {}),
    ...(operation.kind === "await" || operation.kind === "release"
      ? { watermark: operation.watermark }
      : {}),
  };
  calls.push(call);
  const pending = new Promise((resolve) => {
    deferreds.set(call.index, { resolve });
  });
  const settle = (value: unknown) => {
    call.state = "resolved";
    deferreds.get(call.index)?.resolve(value);
  };
  if (call.kind === "open" && call.slot === "session.composer.toolbar" && composerViewRevoked) {
    settle({ status: "unavailable" });
  }
  if (call.kind === "release") settle({ status: "closed" });
  if (!observationMode && (call.kind === "observe" || call.kind === "await")) {
    // 旧 Host：观察不成立，面板按单次 `open` 读取。
    settle({ status: "closed" });
  } else if (call.kind === "observe") {
    const reply = () =>
      settle(
        composerMode && composerViewRevoked
          ? { status: "unavailable" }
          : { status: "observed", watermark: `npw-${call.index}` },
      );
    if (composerMode && calls.some(({ kind }) => kind === "await")) {
      // 重新观察挂起时旧按钮仍在 DOM 中，复现到达失效回执后的交互窗口。
      resumeComposerObservation = reply;
    } else {
      reply();
    }
  }
  return pending;
}

/** 每代服务端口是独立对象：`readNativePluginPanelPortId` 因此给出不同身份。 */
function servicesFor(gen: number): any {
  const existing = serviceAccessors.get(gen);
  if (existing) return existing;
  const listeners = new Set<(event: { workspaceKey: string }) => void>();
  runtimeListeners.set(gen, listeners);
  const accessor = {
    zcodeAgentService: {
      onAgentRuntimeRestarted: (listener: (event: { workspaceKey: string }) => void) => {
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
      },
      requestNativePluginSessionPanel: (target: PanelTarget) => recordPending(target, gen),
    },
  };
  serviceAccessors.set(gen, accessor);
  return accessor;
}

function findPendingCall(
  kind: PanelCall["kind"],
  gen: number,
  sessionId: string,
  ref?: Pick<PanelRef, "pluginId" | "contributionId">,
  commandId?: string,
): PanelCall | undefined {
  return calls.find(
    (call) =>
      call.state === "pending" &&
      call.gen === gen &&
      call.kind === kind &&
      call.sessionId === sessionId &&
      (ref === undefined ||
        (call.pluginId === ref.pluginId && call.contributionId === ref.contributionId)) &&
      (commandId === undefined || call.commandId === commandId),
  );
}

const scenario: Scenario = {
  layout,
  calls: () => calls.map((call) => ({ ...call })),
  resolveList: (gen, sessionId, panels) => {
    const call = findPendingCall("list", gen, sessionId);
    const deferred = call ? deferreds.get(call.index) : undefined;
    if (!call || !deferred) return false;
    call.state = "resolved";
    deferred.resolve({ panels, status: "listed" });
    return true;
  },
  resolveOpen: (gen, sessionId, ref, payload) => {
    const call = findPendingCall("open", gen, sessionId, ref);
    const deferred = call ? deferreds.get(call.index) : undefined;
    if (!call || !deferred) return false;
    call.state = "resolved";
    deferred.resolve({
      panel: {
        actionIds: payload.actionIds ?? [],
        contributionId: ref.contributionId,
        pluginId: ref.pluginId,
        ...(payload.runner ? { runner: payload.runner } : {}),
        ...(ref.slot ? { slot: ref.slot } : {}),
        title: ref.title,
        viewJson: JSON.stringify(payload.view),
      },
      status: "opened",
    });
    return true;
  },
  resolveInvoke: (gen, commandId, reply) => {
    const call = calls.find(
      (entry) =>
        entry.state === "pending" &&
        entry.gen === gen &&
        entry.kind === "invoke" &&
        entry.commandId === commandId,
    );
    const deferred = call ? deferreds.get(call.index) : undefined;
    if (!call || !deferred) return false;
    call.state = "resolved";
    deferred.resolve({
      ...(reply.code === undefined ? {} : { code: reply.code }),
      commandId,
      outcome: reply.outcome,
      status: "invoked",
    });
    return true;
  },
  invalidateParkedWait: (gen, sessionId, contributionId) => {
    const call = calls.find(
      (entry) =>
        entry.state === "pending" &&
        entry.gen === gen &&
        entry.kind === "await" &&
        entry.sessionId === sessionId &&
        entry.contributionId === contributionId,
    );
    const deferred = call ? deferreds.get(call.index) : undefined;
    if (!call || !deferred) return false;
    call.state = "resolved";
    deferred.resolve({ status: "invalidated" });
    return true;
  },
  setComposerViewRevoked: (revoked) => {
    composerViewRevoked = revoked;
  },
  resumeComposerObservation: () => resumeComposerObservation(),
  setSession: () => {},
  reconnect: () => {},
  restartRuntime: () => {},
  closePane: () => {},
};
window.nativePluginPanelScenario = scenario;

function Harness() {
  const [generation, setGeneration] = useState(1);
  const [sessionId, setSessionId] = useState<string | null>("session-a");
  const [sidePane, setSidePane] = useState<WorkspaceSidePaneState | null>(null);
  const activeTab = getActiveSidePaneTab(sidePane);
  const nativeTab: NativePluginPanelSidePaneTab | null =
    activeTab?.type === "native-plugin-panel" ? activeTab : null;

  scenario.setSession = setSessionId;
  scenario.reconnect = () => setGeneration((current) => current + 1);
  scenario.restartRuntime = () => {
    for (const listener of runtimeListeners.get(generation) ?? []) {
      listener({ workspaceKey: WORKSPACE_PATH });
    }
  };
  scenario.closePane = () => setSidePane(null);

  // Shell 边界：只把请求换成客户端侧栏 tab（真实生产函数），不触碰任何授权或代次。
  const openSidePane = (request: OpenNativePluginPanelSideTabRequest) => {
    const workspaceKey = request.workspaceIdentity?.trim() || request.workspacePath;
    setSidePane((current) => openNativePluginPanelSidePane(current, { ...request, workspaceKey }));
  };

  return (
    <ServiceProvider services={servicesFor(generation)}>
      <NativePluginPanelProvider onOpenSidePane={openSidePane}>
        <div data-generation={generation} data-layout={layout} data-testid="fixture">
          <output data-testid="active-session">{sessionId ?? "draft"}</output>
          <output data-testid="active-tab">
            {nativeTab
              ? `${nativeTab.parentSessionId}|${nativeTab.pluginId}/${nativeTab.contributionId}|${nativeTab.title}`
              : "none"}
          </output>
          <output data-testid="tab-count">{sidePane?.tabs.length ?? 0}</output>
          <div className="side-pane-open-tab-content flex w-full max-w-[20rem] flex-col gap-5">
            {composerMode ? (
              <ComposerFixture sessionId={sessionId} />
            ) : capsuleMode ? (
              <CapsuleFixture sessionId={sessionId} />
            ) : (
              <>
                <div className="side-pane-open-tab-list flex w-full flex-col gap-2">
                  <NativePluginPanelLauncherItems
                    itemClassName={OPEN_TAB_LAUNCHER_BUTTON_CLASS}
                    sessionId={sessionId}
                    workspacePath={WORKSPACE_PATH}
                  />
                </div>
                {nativeTab ? <NativePluginPanelPane tab={nativeTab} /> : null}
              </>
            )}
          </div>
        </div>
      </NativePluginPanelProvider>
    </ServiceProvider>
  );
}

/**
 * 状态胶囊夹具：入口与正文都用真实组件，展开哪条正文由本端持有（与状态面板的所有者边界一致）。
 * 正文目标只取自入口列举回执里的 `bodyContributionId`，夹具不替客户端猜贡献 ID。
 */
function CapsuleFixture({ sessionId }: { sessionId: string | null }) {
  const [selected, setSelected] = useState<NativePluginCapsuleRef | null>(null);
  const bodyRef = resolveNativePluginCapsuleBodyRef(selected);
  return (
    <div
      className="side-pane-open-tab-list flex w-full flex-col gap-2"
      data-testid="capsule-fixture"
    >
      <NativePluginCapsuleEntryItems
        onSelect={setSelected}
        selectedId={selected ? buildNativePluginCapsuleEntryId(selected) : undefined}
        sessionId={sessionId}
        workspacePath={WORKSPACE_PATH}
      />
      {bodyRef ? (
        <NativePluginCapsuleBody
          contributionId={bodyRef.contributionId}
          enabled
          pluginId={bodyRef.pluginId}
          sessionId={sessionId}
          workspacePath={WORKSPACE_PATH}
        />
      ) : null}
    </div>
  );
}

function ComposerFixture({ sessionId }: { sessionId: string | null }) {
  const [draft, setDraft] = useState<string[]>([]);
  return (
    <>
      <output data-testid="composer-context-draft">{draft.join(" | ")}</output>
      <NativePluginComposerToolbarItems
        onAddComposerContext={({ text }) => {
          setDraft((current) => [...current, text]);
          return true;
        }}
        sessionId={sessionId}
        workspacePath={WORKSPACE_PATH}
      />
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <TabStoreProvider>
    <ZCodeIntlProvider initialLocale={locale}>
      <Harness />
    </ZCodeIntlProvider>
  </TabStoreProvider>,
);
