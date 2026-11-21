import { createRoot } from "react-dom/client";
import { SubagentDirectorySidePane } from "@/app-shell/SubagentDirectorySidePane.js";
import { PlatformProvider } from "@/hooks/usePlatform.js";
import { ServiceProvider } from "@/hooks/useServices.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { TabStoreProvider } from "@/store/TabStoreProvider.js";
import { useRemoteWorkspaceSessionStore } from "@/store/remoteWorkspaceSessionStore.js";
import type { PaneWorkspaceScope } from "@/v4/paneLayoutStore.js";
import type { IPlatformService, ZCodeSessionSubagentsResult } from "@picode/shared";
import type { IServiceAccessor, IZCodeAgentService } from "@picode/services";

type Query = Parameters<IZCodeAgentService["listSessionSubagents"]>[0];
const path = "/same/workspace";
const calls: (Query & { service: string })[] = [];
const replies: ((revision: number, total: number, ids: string[], cursor?: string) => void)[] = [];
const failures: (() => void)[] = [];
const opens: unknown[] = [];
const leases: (PaneWorkspaceScope & { parent: string })[] = [];
const services = (service: string) =>
  ({
    zcodeAgentService: {
      listSessionSubagents(query: Query) {
        calls.push({ ...query, service });
        return new Promise<ZCodeSessionSubagentsResult>((resolve, reject) => {
          replies.push((revision, total, ids, nextCursor) =>
            resolve({
              revision,
              childSessionIds: ids,
              running: [],
              ended: {
                total,
                items: ids.map((id) => ({
                  childSessionId: id,
                  subagentType: "test",
                  status: "success",
                  title: id,
                })),
                nextCursor,
              },
            }),
          );
          failures.push(() => reject(new Error("remote disconnected")));
        });
      },
    },
  }) as IServiceAccessor;

const stores = new Map<string, ReturnType<typeof makeStore>>();
function makeStore() {
  const listeners = new Set<() => void>();
  let state: {
    status: string;
    subscriptionId: string | null;
    snapshot: unknown;
  } = { status: "connecting", subscriptionId: null, snapshot: null };
  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    update(next: typeof state) {
      state = next;
      for (const listener of listeners) listener();
    },
  };
}
function storeFor(endpoint: string, parent: string) {
  const key = `${endpoint}/${parent}`;
  const store = stores.get(key) ?? makeStore();
  stores.set(key, store);
  return store;
}

// 保留实际 provider、resolver、projection hook 与目录组件，只替换传输边界。
export function acquireWorkspaceConnection(scope: PaneWorkspaceScope) {
  return {
    layer: {
      acquire(parent: string) {
        leases.push({ ...scope, parent });
        return {
          sessionId: parent,
          store: storeFor(scope.remoteSessionId ?? "base", parent),
          release() {},
        };
      },
    },
    transport: {},
    activateRemoteService() {},
    release() {},
  };
}

export function mount() {
  const remoteStore = useRemoteWorkspaceSessionStore.getState();
  const baseServices = services("base");
  const platform = {} as IPlatformService;
  remoteStore.registerBaseServices(baseServices);
  for (const endpoint of ["A", "B"]) {
    remoteStore.registerSession({ sessionId: endpoint, services: services(endpoint) });
    remoteStore.bindWorkspaceIdentity(`workspace-${endpoint}`, endpoint);
  }
  const root = createRoot(document.getElementById("root")!);
  const show = (endpoint: string, parent: string) => {
    const workspaceIdentity = `workspace-${endpoint}`;
    root.render(
      <ServiceProvider services={baseServices}>
        <TabStoreProvider>
          <PlatformProvider platform={platform}>
            <ZCodeIntlProvider initialLocale="en-US">
              <SubagentDirectorySidePane
                tab={{
                  id: "directory",
                  type: "subagent-directory",
                  workspacePath: path,
                  workspaceKey: workspaceIdentity,
                  workspaceIdentity,
                  rootSessionId: parent,
                  parentSessionId: parent,
                }}
                onOpenSubagentSession={(request) => opens.push(request)}
              />
            </ZCodeIntlProvider>
          </PlatformProvider>
        </TabStoreProvider>
      </ServiceProvider>,
    );
  };
  Object.assign(window, {
    directoryScenario: {
      calls,
      opens,
      leases,
      show,
      close: () => root.render(null),
      replaceService: (endpoint: string) =>
        remoteStore.registerSession({ sessionId: endpoint, services: services(`${endpoint}-new`) }),
      project(
        endpoint: string,
        parent: string,
        revision: number,
        subscriptionId = "original",
        running = false,
        historyReadFailed = false,
      ) {
        storeFor(endpoint, parent).update({
          status: "live",
          subscriptionId,
          snapshot: {
            subagents: {
              revision,
              historyReadFailed,
              endedTotal: 119,
              running: running
                ? [
                    {
                      childSessionId: "active",
                      subagentType: "test",
                      title: "active agent",
                      status: "running",
                    },
                  ]
                : [],
            },
          },
        });
      },
      reply: (index: number, revision: number, total: number, ids: string[], cursor?: string) =>
        replies[index]!(revision, total, ids, cursor),
      fail: (index: number) => failures[index]!(),
    },
  });
  show("A", "one");
}
