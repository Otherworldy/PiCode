import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { SessionPane } from "../../src/v4/SessionPane.js";

// Only the pane orchestration is under test: transport, draft owner and expensive leaves
// are replaced at bundle time. No copy of SessionPane's scope/pending logic lives here.
const noop = () => {};
const ready = async () => true;
export const scenario = {
  commands: [] as any[],
  toasts: [] as string[],
  mutations: [] as string[],
  drafts: new Map<string, any>(),
  resolvers: new Map<string, (ack: any) => void>(),
  switchScope: (_kind: string) => {},
  switchSession: (_id: string) => {},
  projectAgents: (_id: string, _running: number, _ended: number) => {},
  projectGoal: () => {},
  projectPluginMode: () => {},
  settle: (index: number, status: string) => {
    const command = scenario.commands[index];
    scenario.resolvers.get(command.commandId)!({
      commandId: command.commandId,
      status,
      revisionAtDecision: 18,
    });
  },
  switchMode: (_mode: string) => {},
  send: async () => "",
};
(window as any).paneGoalScenario = scenario;
let currentId = "A";
let projectedGoal = false;
let projectedPluginMode = false;
const snapshots = new Map<string, any>();
const agentsBySession = new Map<string, { running: number; ended: number }>();
function snapshot(id: string) {
  const agents = agentsBySession.get(id);
  const key = `${currentId}:${id}:${projectedGoal}:${projectedPluginMode}:${JSON.stringify(agents)}`;
  if (!snapshots.has(key))
    snapshots.set(key, {
      sessionId: id,
      revision: 17,
      logEpoch: "epoch",
      meta: { title: id },
      config: {
        mode: "build",
        provider: "test",
        model: "test",
        followupMode: "queue",
        ...(projectedPluginMode
          ? { activePluginMode: { pluginId: "test-mode", modeId: "design" } }
          : {}),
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
      availability: { pauseGoal: { allowed: true }, resumeGoal: { allowed: true } },
      goal:
        currentId === "A" || projectedGoal
          ? {
              targetId: `target-${id}`,
              objective: "objective",
              status: "paused",
              iteration: 1,
              verifications: [],
            }
          : null,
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
  sendCommand: (command: any) => {
    scenario.commands.push(command);
    if (command.type === "clearGoal" || command.type === "setPluginSessionMode")
      return new Promise((resolve) => {
        scenario.resolvers.set(command.commandId, resolve);
      });
    return Promise.resolve({
      commandId: command.commandId,
      status: "accepted",
      revisionAtDecision: 18,
    });
  },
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
export const useDraftConfigControl = ({ sessionId, workspaceIdentity, paneId }: any) => {
  const key = `${workspaceIdentity}:${sessionId}:${paneId ?? ""}`;
  const [, render] = useState(0);
  if (!scenario.drafts.has(key))
    scenario.drafts.set(key, {
      config: { mode: "build", modelSelection: { providerId: "test", modelId: "test" } },
      content: {
        text: "keep draft",
        attachments: [
          { ref: "artifact://keep", fileName: "keep.txt", mime: "text/plain", bytes: 1 },
        ],
      },
    });
  const draft = scenario.drafts.get(key);
  const ref = useRef(draft.config);
  ref.current = draft.config;
  return {
    composerDraft: draft.content,
    draftConfig: draft.config,
    draftConfigRef: ref,
    modelSelectionRead: { state: { status: "loading" } },
    resolveInitialDraftConfig: () => draft.config,
    handleDraftSelectModel: noop,
    handleDraftSelectThought: noop,
    handleDraftSwitchMode: (mode: string) => {
      scenario.mutations.push(`${key}:${mode}`);
      draft.config.goalModeEnabled = mode === "goal";
      render((n) => n + 1);
    },
    promoteComposerDraft: noop,
    captureAcceptedModelSelection: () => noop,
    replaceComposerDraft: noop,
    updateComposerContent: (content: any) => {
      draft.content = content;
      render((n) => n + 1);
    },
  };
};
export const buildDraftCreateConfigPayload = () => ({});
export const toast = (message: string) => scenario.toasts.push(message);
export const logger = { debug: noop, info: noop, warn: noop, error: noop };
export const logMemoryDiagnostics = noop;
export const isPluginUiPinnedToolRow = () => false;
export const useWorkspaceServicesResolution = () => ({ services });
export function ConversationComposer(props: any) {
  scenario.switchMode = props.onSwitchMode;
  scenario.send = () =>
    props.onSendText(props.composerDraft.text, {
      submission: {
        mode: "build",
        modelSelection: { providerId: "test", modelId: "test" },
      },
    });
  return (
    <div>
      <output data-testid="scope">{currentId}</output>
      <output data-testid="pending">{String(props.disabled)}</output>
      <textarea
        aria-label="Draft"
        value={props.composerDraft.text}
        onChange={(event) =>
          props.updateComposerContent({ ...props.composerDraft, text: event.target.value })
        }
      />
      <output data-testid="draft">{JSON.stringify(props.composerDraft)}</output>
      <button
        data-testid="close-goal"
        disabled={props.disabled}
        onClick={() => props.onSwitchMode("goal-off")}
      >
        X
      </button>
      <button
        data-testid="select-goal"
        disabled={props.disabled}
        onClick={() => props.onSwitchMode("goal")}
      >
        Goal
      </button>
      <button
        data-testid="send"
        disabled={props.disabled}
        onClick={() => {
          void scenario.send();
        }}
      >
        Send
      </button>
    </div>
  );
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
  scenario.switchScope = (kind) => {
    currentId = "B";
    setScope((value) => ({ ...value, [kind]: `${value[kind as keyof typeof value]}-B` }));
  };
  scenario.switchSession = (id) => {
    currentId = id;
    setScope((value) => ({ ...value, sessionId: id }));
  };
  scenario.projectAgents = (id, running, ended) => {
    agentsBySession.set(id, { running, ended });
    render((n) => n + 1);
  };
  scenario.projectGoal = () => {
    projectedGoal = true;
    render((n) => n + 1);
  };
  scenario.projectPluginMode = () => {
    projectedPluginMode = true;
    render((n) => n + 1);
  };
  return <SessionPane {...scope} workspacePath="/workspace" focused={false} />;
}
export function mount() {
  createRoot(document.getElementById("root")!).render(<App />);
}
