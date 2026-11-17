import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import {
  buildRemoteWorkspaceIdentity,
  type GitChangeSourceId,
  type IPlatformService,
} from "@picode/shared";
import { useTaskSidePaneMemoryBridge } from "../../src/app-shell/useTaskSidePaneMemoryBridge.js";
import { readTaskSidePaneMemoryState } from "../../src/lib/taskSidePaneMemory.js";
import { useAppPanels } from "../../src/hooks/useAppPanels.js";
import {
  getVisibleSidePaneTabs,
  type BrowserUseSidePaneTab,
} from "../../src/lib/workspaceSidePane.js";

type Platform = NonNullable<Parameters<typeof useAppPanels>[0]["platform"]>;
type EventName =
  | "onBrowserViewReady"
  | "onBrowserViewVisibility"
  | "onBrowserViewCloseTab"
  | "onBrowserViewSuspend"
  | "onBrowserViewRestore";
type Payload<K extends EventName> = Parameters<Parameters<NonNullable<IPlatformService[K]>>[0]>[0];

function channel<T>() {
  const listeners = new Set<(payload: T) => void>();
  return {
    subscribe(handler: (payload: T) => void) {
      listeners.add(handler);
      return () => listeners.delete(handler);
    },
    emit(payload: T) {
      for (const listener of listeners) listener(payload);
    },
    size: () => listeners.size,
  };
}

const events = {
  ready: channel<Payload<"onBrowserViewReady">>(),
  visibility: channel<Payload<"onBrowserViewVisibility">>(),
  close: channel<Payload<"onBrowserViewCloseTab">>(),
  suspend: channel<Payload<"onBrowserViewSuspend">>(),
  restore: channel<Payload<"onBrowserViewRestore">>(),
};
type CloseRequest = Parameters<NonNullable<IPlatformService["browserViewCloseTab"]>>[0];
const closeCalls: CloseRequest[] = [];
const pendingCloses: Array<() => void> = [];
let deferCloses = false;
const platform: Platform = {
  onOpenBrowserUrl: () => () => {},
  onBrowserViewOperation: () => () => {},
  onBrowserViewReady: events.ready.subscribe,
  onBrowserViewVisibility: events.visibility.subscribe,
  onBrowserViewCloseTab: events.close.subscribe,
  onBrowserViewSuspend: events.suspend.subscribe,
  onBrowserViewRestore: events.restore.subscribe,
  browserViewCloseTab: async (request) => {
    closeCalls.push(request);
    if (deferCloses) await new Promise<void>((resolve) => pendingCloses.push(resolve));
    events.close.emit(request);
  },
  browserViewEnsureResident: async () => {},
};

const scopes = {
  a: { workspacePath: "/fixture/a", workspaceIdentity: "workspace-A", sessionId: "session-A" },
  sibling: {
    workspacePath: "/fixture/a",
    workspaceIdentity: "workspace-A",
    sessionId: "session-sibling",
  },
  b: { workspacePath: "/fixture/b", workspaceIdentity: "workspace-B", sessionId: "session-B" },
  remoteA: {
    workspacePath: "/fixture/shared",
    workspaceIdentity: buildRemoteWorkspaceIdentity("/fixture/shared", {
      kind: "ssh",
      host: "host-a.invalid",
      username: "fixture",
    }),
    remoteSessionId: "attachment-A",
    sessionId: "same-session",
  },
  remoteB: {
    workspacePath: "/fixture/shared",
    workspaceIdentity: buildRemoteWorkspaceIdentity("/fixture/shared", {
      kind: "ssh",
      host: "host-b.invalid",
      username: "fixture",
    }),
    remoteSessionId: "attachment-B",
    sessionId: "same-session",
  },
} satisfies Record<
  string,
  { workspacePath: string; workspaceIdentity: string; remoteSessionId?: string; sessionId: string }
>;
type ScopeName = keyof typeof scopes;
const counts: Record<string, { mounts: number; unmounts: number }> = {};

// 只观察真实 hook 返回的 shells；fixture 不缓存、不合并、也不恢复任何侧栏状态。
function BrowserShell({ tab, visible }: { tab: BrowserUseSidePaneTab; visible: boolean }) {
  const [mount, setMount] = useState(0);
  useEffect(() => {
    const counter = (counts[tab.tabId] ??= { mounts: 0, unmounts: 0 });
    setMount(++counter.mounts);
    return () => {
      counter.unmounts += 1;
    };
  }, [tab.tabId]);
  return (
    <section
      hidden={!visible}
      data-testid={`shell-${tab.tabId}`}
      data-residency={tab.residency ?? "live"}
    >
      {tab.tabId}: mount <output>{mount}</output>
    </section>
  );
}

async function commit(action: () => void) {
  flushSync(action);
  // 等待 React effect 提交及浏览器绘制，不用 sleep 掩盖生命周期顺序。
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
}

function Scenario() {
  const [scopeName, setScopeName] = useState<ScopeName>("b");
  const scope: {
    workspacePath: string;
    workspaceIdentity: string;
    remoteSessionId?: string;
    sessionId: string;
  } = scopes[scopeName];
  const [gitSelectedSourceId, setGitSelectedSourceId] = useState<GitChangeSourceId>("unstaged");
  const memory = useTaskSidePaneMemoryBridge({
    activeTaskId: scope.sessionId,
    gitSelectedSourceId,
    setGitSelectedSourceId,
    workspaceAbsPath: scope.workspacePath,
    workspaceIdentity: scope.workspaceIdentity,
  });
  const panels = useAppPanels({
    workspaceAbsPath: scope.workspacePath,
    workspaceIdentity: scope.workspaceIdentity,
    workspaceRemoteSessionId: scope.remoteSessionId,
    activeTaskId: scope.sessionId,
    sidePaneOwnerId: scope.sessionId,
    isDesktop: true,
    supportsEmbeddedBrowser: true,
    defaultWhiteboardNamePrefix: "Board",
    platform,
  });
  const tabs = (panels.sidePaneState?.tabs ?? []).filter(
    (tab): tab is BrowserUseSidePaneTab => tab.type === "browser-use",
  );
  const visibleTabs = getVisibleSidePaneTabs(tabs, {
    workspaceKey: scope.workspaceIdentity.trim() || scope.workspacePath,
    ownerTaskId: scope.sessionId,
  });
  const visibleIds = new Set(visibleTabs.map((tab) => tab.id));
  window.backgroundBrowserScenario = {
    scopes,
    switchTo: (name: ScopeName) => commit(() => setScopeName(name)),
    emit: (batch: Array<{ type: keyof typeof events; payload: unknown }>) =>
      commit(() => {
        for (const { type, payload } of batch) {
          // runner 负责构造各平台事件的 wire payload，不绕过 hook 的订阅入口。
          (events[type].emit as (value: unknown) => void)(payload);
        }
      }),
    openGit: () => commit(() => panels.handleOpenGit()),
    openHuman: () => commit(() => panels.handleOpenBrowserTab()),
    close: (mode, tabId) =>
      commit(() => {
        if (mode === "all") panels.handleCloseAllSidePaneTabs();
        else panels.handleCloseOtherSidePaneTabs(tabId!);
      }),
    deferCloses: () => {
      deferCloses = true;
    },
    releaseCloses: () =>
      commit(() => {
        deferCloses = false;
        for (const resolve of pendingCloses.splice(0)) resolve();
      }),
    navigate: (tabId, url, workspaceKey) =>
      commit(() => memory.handleBrowserUrlChange(tabId, url, workspaceKey)),
    snapshot: () => ({
      scope: scopeName,
      allTabIds: panels.sidePaneState?.tabs.map((tab) => tab.id) ?? [],
      recentClosedIds: panels.recentClosedSidePaneTabs.map((item) => item.tab.id),
      closeCalls,
      restoreUrls: memory.browserRestoreUrls,
      memoryUrls: Object.fromEntries(
        Object.entries(scopes).map(([name, value]) => [
          name,
          readTaskSidePaneMemoryState(value.workspaceIdentity).browserUrls,
        ]),
      ),
      tabs,
      visible: visibleTabs.map((tab) => tab.tabId),
      active: panels.sidePaneState?.activeTabId ?? "",
      collapsed: panels.isSidePaneCollapsed,
      counts,
      subscriptions: Object.fromEntries(
        Object.entries(events).map(([name, event]) => [name, event.size()]),
      ),
    }),
  };
  return (
    <>
      <output data-testid="scope">{scopeName}</output>
      <input aria-label="Draft" defaultValue="keep focus" />
      <button onClick={panels.handleToggleSidePaneCollapse}>Toggle panel</button>
      <nav aria-label="Browser tabs">
        {visibleTabs.map((tab) => (
          <button
            key={tab.id}
            role="tab"
            aria-selected={panels.sidePaneState?.activeTabId === tab.id}
          >
            {tab.tabId}
          </button>
        ))}
      </nav>
      {tabs.map((tab) => (
        <BrowserShell key={tab.id} tab={tab} visible={visibleIds.has(tab.id)} />
      ))}
    </>
  );
}

declare global {
  interface Window {
    backgroundBrowserScenario: {
      scopes: typeof scopes;
      switchTo: (name: ScopeName) => Promise<void>;
      emit: (batch: Array<{ type: keyof typeof events; payload: unknown }>) => Promise<void>;
      openGit: () => Promise<void>;
      openHuman: () => Promise<void>;
      close: (mode: "all" | "others", tabId?: string) => Promise<void>;
      deferCloses: () => void;
      releaseCloses: () => Promise<void>;
      navigate: (tabId: string, url: string, workspaceKey: string) => Promise<void>;
      snapshot: () => {
        scope: ScopeName;
        allTabIds: string[];
        recentClosedIds: string[];
        closeCalls: CloseRequest[];
        restoreUrls: Record<string, string>;
        memoryUrls: Record<string, Record<string, string>>;
        tabs: BrowserUseSidePaneTab[];
        visible: string[];
        active: string;
        collapsed: boolean;
        counts: typeof counts;
        subscriptions: Record<string, number>;
      };
    };
  }
}

createRoot(document.getElementById("root")!).render(<Scenario />);
