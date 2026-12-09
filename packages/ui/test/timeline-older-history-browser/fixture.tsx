import { createRoot } from "react-dom/client";
import { ZCodeIntlProvider } from "../../src/i18n/IntlProvider.js";
import { ServiceProvider } from "../../src/hooks/useServices.js";
import { PlatformProvider } from "../../src/hooks/usePlatform.js";
import { useSettings } from "../../src/hooks/useSettingService.js";
import { GeneralSectionContent } from "../../src/settingsPageHelpers.js";
import { TooltipProvider } from "../../src/components/ui/tooltip.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "../../src/lib/codePreviewSettings.js";
import { ConversationTimeline } from "../../src/v4/ConversationTimeline.js";
import { appSettingsPatchSchema, appSettingsSchema, type AppSettings } from "@picode/shared";
import type { ConversationRow } from "@picode/shared/picode-protocol-v4";

const query = new URLSearchParams(location.search);
localStorage.setItem("zcode-locale-preference", query.get("locale") ?? "en-US");
const scenario = query.get("scenario") ?? "underfilled";

const state = {
  loads: 0,
  underfilled: 0,
  holdNextSettingsRead: false,
  releaseSettingsRead: null as (() => void) | null,
  settingsWrites: 0,
};
(window as any).olderHistoryScenario = state;

function turn(sequence: number, options: { tools: number; reply: string }): ConversationRow[] {
  const turnId = `turn:${sequence}`;
  let rowId = sequence * 100;
  const rows: ConversationRow[] = [
    {
      rowId: (rowId += 1),
      turnId,
      createdAt: rowId,
      createdAtSeq: rowId,
      kind: "turnHeader",
      origin: "userInput",
      executionKind: "agent",
      state: "completedSuccess",
      startedAt: rowId,
      endedAt: rowId + 1,
      activeMs: 1,
    },
    {
      rowId: (rowId += 1),
      turnId,
      createdAt: rowId,
      createdAtSeq: rowId,
      kind: "userInput",
      text: `question ${sequence}`,
      origin: "realUser",
    },
  ];
  if (scenario === "request-details") {
    rows.push({
      rowId: (rowId += 1),
      turnId,
      createdAt: rowId,
      createdAtSeq: rowId,
      kind: "reasoning",
      text: "Historical reasoning content",
      state: "complete",
      assistantResponseTtftMs: 2_000,
      assistantResponseDurationMs: 5_000,
    });
  }
  for (let index = 0; index < options.tools; index += 1) {
    rows.push({
      rowId: (rowId += 1),
      turnId,
      createdAt: rowId,
      createdAtSeq: rowId,
      kind: "toolCall",
      toolCallId: `call-${sequence}-${index}`,
      toolName: "Read",
      status: "success",
      inputText:
        scenario === "request-details" ? '{"path":"hello.txt"}' : '{"file_path":"hello.txt"}',
      ...(scenario === "request-details"
        ? { assistantResponseTtftMs: 7_000, executionStartedAt: rowId, endedAt: rowId + 1_000 }
        : {}),
    });
  }
  rows.push({
    rowId: (rowId += 1),
    turnId,
    createdAt: rowId,
    createdAtSeq: rowId,
    kind: "assistantText",
    text: options.reply,
    state: "complete",
  });
  return rows;
}

function activeTurn(): ConversationRow[] {
  const turnId = "turn:2";
  const startedAt = Date.now() - 12_000;
  return [
    {
      rowId: 201,
      turnId,
      createdAt: startedAt,
      createdAtSeq: 201,
      kind: "turnHeader",
      origin: "userInput",
      executionKind: "agent",
      state: "running",
      startedAt,
      activeMs: 12_000,
      lastRequestModel: { providerId: "fixture", modelId: "fixture-model", thinkingLevel: "high" },
    },
    {
      rowId: 202,
      turnId,
      createdAt: startedAt,
      createdAtSeq: 202,
      kind: "userInput",
      text: "question 2",
      origin: "realUser",
    },
    {
      rowId: 203,
      turnId,
      createdAt: startedAt + 1_000,
      createdAtSeq: 203,
      kind: "toolCall",
      toolCallId: "call-2-0",
      toolName: "Read",
      status: "success",
      inputText: '{"path":"hello.txt"}',
    },
    {
      rowId: 204,
      turnId,
      createdAt: startedAt + 5_000,
      createdAtSeq: 204,
      kind: "reasoning",
      text: "Live reasoning content",
      state: "streaming",
      assistantResponseStartedAt: startedAt + 2_000,
      assistantResponseTtftMs: 3_000,
    },
  ];
}

// underfilled：压缩后尾窗只剩分隔线加一句回复，内容高度不足一屏。
// tall：同样可以继续上翻，但内容已超一屏，不能触发欠满补拉。
const rows =
  scenario === "tall"
    ? Array.from({ length: 14 }, (_, index) =>
        turn(index + 1, { tools: 1, reply: `answer ${index + 1}` }),
      ).flat()
    : scenario === "request-details"
      ? [...turn(1, { tools: 2, reply: "done" }), ...activeTurn()]
      : turn(1, { tools: 1, reply: "done" });
const canLoadOlder = scenario !== "no-older" && scenario !== "request-details";

// 这个 fixture 不加载 Tailwind，flex/overflow 类名不产生任何布局。被测事实正是
// 「内容相对视口的高度」，所以直接给滚动容器一个确定的视口高度，等价于真实
// conversation pane 的 min-h-0 高度约束。
const style = document.createElement("style");
style.textContent =
  'html,body{margin:0;height:100%}[data-v4-timeline-scroll="true"]{height:320px;overflow-y:auto}';
document.head.append(style);

const settingsKey = "fixture-app-settings";
const readSettings = () => JSON.parse(localStorage.getItem(settingsKey) ?? "{}");
const services: any = {
  settingService: {
    get: async () => {
      const settings = appSettingsSchema.parse(readSettings());
      if (state.holdNextSettingsRead) {
        state.holdNextSettingsRead = false;
        await new Promise<void>((resolve) => {
          state.releaseSettingsRead = resolve;
        });
      }
      return settings;
    },
    update: async (patch: Partial<AppSettings>) => {
      localStorage.setItem(
        settingsKey,
        JSON.stringify({ ...readSettings(), ...appSettingsPatchSchema.parse(patch) }),
      );
      state.settingsWrites += 1;
    },
  },
};
const platform = {
  onSettingsChanged(callback: () => void) {
    window.addEventListener("fixture-settings-changed", callback);
    return () => window.removeEventListener("fixture-settings-changed", callback);
  },
} as React.ComponentProps<typeof PlatformProvider>["platform"];
const noop = () => {};
const noopAsync = async () => {};

function FixtureGeneralSettings() {
  const { settings, update } = useSettings();
  if (!settings) return null;
  return (
    <GeneralSectionContent
      localePreference="system"
      notificationEnabled={false}
      notificationSoundEnabled={false}
      closeToTrayOnWindows={false}
      terminalInheritSystemProfile
      terminalFontFamily=""
      messageStreamShowReasoning
      showRequestDetails={settings.showRequestDetails ?? true}
      showReadImageThumbnails={settings.showReadImageThumbnails ?? true}
      toolGroupingExploreEnabled
      toolGroupingTerminalEnabled
      toolGroupingChangesEnabled={false}
      zcodeInteractionBehavior="queue"
      setLocalePreference={noop}
      setNotificationEnabled={noop}
      setNotificationSoundEnabled={noop}
      onTerminalInheritSystemProfileChange={noopAsync}
      onTerminalFontFamilyChange={noopAsync}
      onCloseToTrayOnWindowsChange={noopAsync}
      onMessageStreamShowReasoningChange={noopAsync}
      onShowRequestDetailsChange={(showRequestDetails) => update({ showRequestDetails })}
      onShowReadImageThumbnailsChange={(showReadImageThumbnails) =>
        update({ showReadImageThumbnails })
      }
      onToolGroupingExploreEnabledChange={noopAsync}
      onToolGroupingTerminalEnabledChange={noopAsync}
      onToolGroupingChangesEnabledChange={noopAsync}
      onZCodeInteractionBehaviorChange={noopAsync}
    />
  );
}

function FixtureTimeline() {
  const { settings } = useSettings();
  return (
    <div style={{ height: 320 }}>
      <ConversationTimeline
        rows={rows}
        totalCount={rows.length + 120}
        sessionKey="older-history"
        rowContext={{
          workspacePath: "/workspace",
          theme: "light",
          codePreviewSettings: DEFAULT_CODE_PREVIEW_SETTINGS,
          showRequestDetails: settings?.showRequestDetails ?? true,
        }}
        canLoadOlder={canLoadOlder}
        onLoadOlder={() => {
          state.loads += 1;
        }}
        onViewportUnderfilled={() => {
          state.underfilled += 1;
        }}
      />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <ServiceProvider services={services}>
    <PlatformProvider platform={platform}>
      <ZCodeIntlProvider>
        <TooltipProvider>
          <FixtureTimeline />
          {scenario === "request-details" ? <FixtureGeneralSettings /> : null}
        </TooltipProvider>
      </ZCodeIntlProvider>
    </PlatformProvider>
  </ServiceProvider>,
);
