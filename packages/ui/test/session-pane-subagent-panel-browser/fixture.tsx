import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { SessionPane } from "../../src/v4/SessionPane.js";

// Only the pane orchestration is under test: transport, draft owner and expensive leaves
// are replaced at bundle time. No copy of SessionPane's subagent panel state logic lives here.
const noop = () => {};
const ready = async () => true;
export const scenario = {
  switchSession: (_id: string) => {},
  projectAgents: (_id: string, _running: number, _ended: number) => {},
  projectOrdinaryUpdate: () => {},
};
(window as any).paneSubagentScenario = scenario;
let currentId = "A";
let snapshotRevisionOffset = 0;
const snapshots = new Map<string, any>();
const agentsBySession = new Map<string, { running: number; ended: number }>();
function snapshot(id: string) {
  const agents = agentsBySession.get(id);
  const key = `${currentId}:${id}:${snapshotRevisionOffset}:${JSON.stringify(agents)}`;
  if (!snapshots.has(key))
    snapshots.set(key, {
      sessionId: id,
      revision: 17 + snapshotRevisionOffset,
      logEpoch: "epoch",
      meta: { title: `${id}-${snapshotRevisionOffset}` },
      config: {
        mode: "build",
        provider: "test",
        model: "test",
        followupMode: "queue",
      },
      control: { phase: "completedSuccess", canStop: false },
      inputRouting: { mode: "startNow" },
      rows: { window: [], hasMoreBefore: false },
      queue: { items: [] },
      pendingInteractions: [],
      extensionStatuses: [],
      extensionWidgets: [],
      backgroundWorks: [],
      subagents: {
        revision: agents ? 1 : 0,
        childSessionIds: agents?.running ? [`child-${id}`] : [],
        running: agents?.running
          ? [{ childSessionId: `child-${id}`, subagentType: "worker", status: "running" }]
          : [],
        endedTotal: agents?.ended ?? 0,
      },
      availability: {},
    });
  return snapshots.get(key);
}
const leases = new Map<string, any>();
const layer = {
  acquire(id: string) {
    if (!leases.has(id))
      leases.set(id, {
        sessionId: id,
        release: noop,
        store: {
          onOnlineModelTransition: () => noop,
          refreshPlans: async () => {},
          markCommandPending: noop,
          settleCommand: noop,
          expectAcceptedInputProjection: noop,
        },
      });
    return leases.get(id);
  },
};
export const useV4Conversation = () => ({
  layer,
  sendCommand: (command: any) =>
    Promise.resolve({
      commandId: command.commandId,
      status: "accepted",
      revisionAtDecision: 18 + snapshotRevisionOffset,
    }),
});
export const useConversationProjection = (lease: any) => ({
  status: "live",
  snapshot: snapshot(lease?.sessionId ?? "A"),
  sessionPlans: [],
  optimisticCommands: [],
  planDirectoryRevision: 0,
});
const services = { modelSelectionService: {}, zcodeSessionService: {}, zcodeTaskService: {} };
export const useServices = () => services;
export const useBaseWorkspaceServices = () => services;
export const useWorkspaceHomePath = () => null;
export const useSettings = () => ({ settings: {} });
export const useZCodeStoreWithDefault = (_selector: any, fallback: any) => fallback;
const intl = { formatMessage: ({ id }: any) => id };
export const useZCodeIntl = () => ({ intl, locale: "en-US" });
export const useSlashCommands = () => [];
export const useStartPlanRecommendation = () => async (selection: unknown) => selection;
export const useOptionalCodingPlanUpgradeDialog = () => null;
export const useOptionalTabStore = () => null;
export const usePendingCommandRecovery = () => [];
export const useV4SessionQuotaBanner = () => ({ state: { blocksSubmit: false } });
export const useDraftSessionPrewarm = () => ({ binding: null });
export const useDraftRuntimeRebuildGate = () => ({ rebuilding: false });
export const useDraftModelReadinessGate = () => ({
  agentStartupAllowed: true,
  ensureReadyForSend: ready,
});
export const useDraftConfigControl = () => {
  const config = { mode: "build", modelSelection: { providerId: "test", modelId: "test" } };
  const ref = useRef(config);
  ref.current = config;
  return {
    composerDraft: { text: "", attachments: [] },
    draftConfig: config,
    draftConfigRef: ref,
    modelSelectionRead: { state: { status: "loading" } },
    resolveInitialDraftConfig: () => config,
    handleDraftSelectModel: noop,
    handleDraftSelectThought: noop,
    handleDraftSwitchMode: noop,
    promoteComposerDraft: noop,
    captureAcceptedModelSelection: () => noop,
    replaceComposerDraft: noop,
    updateComposerContent: noop,
  };
};
export const buildDraftCreateConfigPayload = () => ({});
export const toast = noop;
export const logger = { debug: noop, info: noop, warn: noop, error: noop };
export const logMemoryDiagnostics = noop;
export const isPluginUiPinnedToolRow = () => false;
export const useWorkspaceServicesResolution = () => ({ services });
export function ConversationComposer() {
  return <output data-testid="scope">{currentId}</output>;
}
export function ConversationStatusPanel(props: any) {
  return (
    <div>
      <button
        data-testid="toggle-agents"
        onClick={() => props.onAgentSectionOpenChange(!props.agentSectionOpen)}
      >
        Agents
      </button>
      <output data-testid="agent-section-open">{String(props.agentSectionOpen)}</output>
      {props.agentSectionOpen ? (
        <output data-testid="visible-agents">
          {props.runningSubagents.map((agent: any) => agent.childSessionId).join(",")}
          {props.endedSubagentCount > 0 ? `ended:${props.endedSubagentCount}` : ""}
        </output>
      ) : null}
    </div>
  );
}
export const Empty = () => null;
export const Wrapper = ({ children }: any) => children;
export const Timeline = ({ bottomDock }: any) => bottomDock;
function App() {
  const [scope, setScope] = useState({
    sessionId: "A",
    paneId: "pane",
    workspaceIdentity: "workspace",
    remoteSessionId: "remote",
  });
  const [, render] = useState(0);
  scenario.switchSession = (id) => {
    currentId = id;
    setScope((value) => ({ ...value, sessionId: id }));
  };
  scenario.projectAgents = (id, running, ended) => {
    agentsBySession.set(id, { running, ended });
    render((n) => n + 1);
  };
  scenario.projectOrdinaryUpdate = () => {
    snapshotRevisionOffset += 1;
    render((n) => n + 1);
  };
  return <SessionPane {...scope} workspacePath="/workspace" focused={false} />;
}
export function mount() {
  createRoot(document.getElementById("root")!).render(<App />);
}
