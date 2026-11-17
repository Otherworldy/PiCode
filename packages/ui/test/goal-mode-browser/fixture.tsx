import {
  goalStateSchema,
  type CommandAck,
  type CommandPayloadMap,
  type ConversationSnapshot,
  type GoalState,
} from "@picode/shared/picode-protocol-v4";
import {
  exitGoalMode,
  goalModeSelected,
  hasUnfinishedGoalMode,
  goalModeSwitchBlocked,
} from "@/v4/composer/goalModeSubmission.js";
import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { TID_CHAT_MODE_SELECT_ITEM, TID_CHAT_MODE_SELECT_TRIGGER, testId } from "@picode/shared";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { PlatformProvider } from "@/hooks/usePlatform.js";
import { ServiceProvider } from "@/hooks/useServices.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { V4ComposerModeSwitch } from "@/v4/composer/V4ComposerModeControls.js";

const locale = new URLSearchParams(location.search).get("locale");
const initialLocale = locale === "zh-CN" ? "zh-CN" : "en-US";
const scenario = {
  triggerTestId: TID_CHAT_MODE_SELECT_TRIGGER,
  goalTestId: testId(TID_CHAT_MODE_SELECT_ITEM, "goal"),
  modeChanges: [] as string[],
  activateGoal: () => {},
  projectGoal: (_status: GoalState["status"] | "queued" | null) => {},
  clearCalls: [] as Array<{ payload: CommandPayloadMap["clearGoal"]; baseRevision: number }>,
  resolveExit: (_status: CommandAck["status"], _reasonCode?: string) => {},
  setDisabled: (_disabled: boolean) => {},
  switchMode: (_mode: string) => {},
};
(window as typeof window & { goalModeScenario: typeof scenario }).goalModeScenario = scenario;

function ComposerModeFixture() {
  const [goalSelected, setGoalSelected] = useState(false);
  const [hostStatus, setHostStatus] = useState<GoalState["status"] | "queued" | null>(null);
  const [disabled, setDisabled] = useState(false);
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const snapshot = {
    revision: 17,
    goal:
      hostStatus && hostStatus !== "queued"
        ? goalStateSchema.parse({
            targetId: "target-1",
            objective: "objective",
            status: hostStatus,
            iteration: 1,
            verifications: [],
          })
        : null,
    queue: {
      items: [
        { kind: "sendText", queueItemId: "ordinary-1" },
        ...(hostStatus === "queued"
          ? [
              { kind: "sendGoalCommand", queueItemId: "goal-1" },
              { kind: "sendGoalCommand", queueItemId: "goal-2" },
            ]
          : []),
      ],
    } as unknown as ConversationSnapshot["queue"],
  };
  const goalActive = hasUnfinishedGoalMode(snapshot);
  const [activeConfigPicker, setActiveConfigPicker] = useState<string | null>(null);
  scenario.activateGoal = () => {
    setGoalSelected(false);
    setHostStatus("active");
  };
  scenario.projectGoal = (status) => {
    setGoalSelected(false);
    setHostStatus(status);
  };
  scenario.setDisabled = setDisabled;
  const switchMode = (mode: string) => {
    if (disabled || pendingRef.current || goalModeSwitchBlocked(snapshot, mode)) return;
    scenario.modeChanges.push(mode);
    if (mode === "goal") setGoalSelected(true);
    if (mode !== "goal-off") return;
    pendingRef.current = true;
    setPending(true);
    setError(false);
    void exitGoalMode({
      snapshot,
      clearHostGoal: (payload, baseRevision) => {
        scenario.clearCalls.push({ payload, baseRevision });
        return new Promise((resolve) => {
          scenario.resolveExit = (status, reasonCode) => {
            // 模拟 Host owner 的确认投影；控件本身不能乐观伪造 Goal 已清除。
            if ((status === "accepted" || status === "duplicate") && reasonCode === undefined) {
              setHostStatus(null);
            }
            resolve({ commandId: "clear", status, reasonCode, revisionAtDecision: 18 });
          };
        });
      },
      isCurrentScope: () => true,
      clearDraftSelection: () => setGoalSelected(false),
    })
      .catch(() => setError(true))
      .finally(() => {
        pendingRef.current = false;
        setPending(false);
      });
  };
  scenario.switchMode = switchMode;

  return (
    <>
      <V4ComposerModeSwitch
        workspacePath="/workspace"
        draftConfig={{ mode: "build" }}
        disabled={disabled || pending}
        activeConfigPicker={activeConfigPicker as "mode" | null}
        onConfigPickerOpenChange={(picker, open) => setActiveConfigPicker(open ? picker : null)}
        onSwitchMode={switchMode}
        goalSelected={goalModeSelected(snapshot, goalSelected)}
        planAvailable
        goalActive={goalActive}
      />
      <output data-testid="goal-selected">{String(goalSelected)}</output>
      <output data-testid="goal-active">{String(goalActive)}</output>
      <output data-testid="goal-pending">{String(pending)}</output>
      <output data-testid="goal-error">{String(error)}</output>
      <output data-testid="ordinary-input-count">
        {snapshot.queue.items.filter((item) => item.kind === "sendText").length}
      </output>
    </>
  );
}

const services: any = {
  settingService: { get: async () => ({}) },
  zcodeAgentService: {},
};
const platform: any = { onSettingsChanged: () => () => {} };

createRoot(document.getElementById("root")!).render(
  <ServiceProvider services={services}>
    <PlatformProvider platform={platform}>
      <ZCodeIntlProvider initialLocale={initialLocale}>
        <TooltipProvider>
          <ComposerModeFixture />
        </TooltipProvider>
      </ZCodeIntlProvider>
    </PlatformProvider>
  </ServiceProvider>,
);
