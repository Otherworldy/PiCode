import { resolveLocalizedText } from "@picode/shared";
import { getSidePaneTabTitle } from "@/app-shell/SidePaneTabTrigger.js";
import type { WorkspaceSidePaneTab } from "@/lib/workspaceSidePane.js";

export interface SidePaneTabPresentationLabels {
  locale?: string;
  browserTitle: string;
  reviewTitle: string;
  codeViewerTitle: string;
  treemappingTitle: string;
  whiteboardTitle: string;
  developerToolsTitle: string;
  terminalTitle: string;
  subagentTypeLabel: string;
  /** 内置角色名 → 当前语言的展示名；词条缺失时回退 wire 名。 */
  subagentName: (name: string) => string;
  subagentDirectoryTitle: string;
  selectionChatTitle: string;
  planTitle: string;
}

export function getSidePaneTabSearchHint(tab: WorkspaceSidePaneTab): string {
  if (tab.type === "plan-detail") {
    return `${tab.parentSessionId} ${tab.toolCallId} plan ExitPlanMode`;
  }
  if (tab.type === "plugin-ui") {
    return `${tab.title} ${tab.pluginId} ${tab.toolCallId ?? tab.surfaceId ?? ""} plugin ui`;
  }
  if (tab.type === "plugin-gui") {
    const i18nTitles = tab.titleI18n ? ` ${Object.values(tab.titleI18n).join(" ")}` : "";
    return `${tab.title}${i18nTitles} ${tab.pluginId} ${tab.contributionId} ${tab.surfaceId} plugin gui`;
  }
  if (tab.type === "selection-side-chat") {
    return `${tab.parentSessionId} ${tab.childSessionId} ${tab.ordinal} selection side chat`;
  }
  if (tab.type === "subagent-session") {
    return `${tab.title ?? ""} ${tab.subagentType} ${tab.parentSessionId} ${tab.childSessionId}`;
  }
  if (tab.type === "subagent-directory") {
    return `${tab.rootSessionId} ${tab.parentSessionId} subagent directory`;
  }
  if (tab.type === "browser") return tab.initialUrl ?? "";
  if (tab.type === "browser-use") {
    return `${tab.title ?? ""} ${tab.sessionId} browser use`;
  }
  if (tab.type === "git") return "git diff";
  if (tab.type === "treemapping") return "file activity diff map treemapping";
  if (tab.type === "whiteboard") return `${tab.title} whiteboard canvas draw sketch`;
  if (tab.type === "developer-tools") {
    return "developer tools token debug network status request response headers";
  }
  if (tab.type === "terminal" || tab.type === "bash-output")
    return `${tab.title} terminal shell command`;
  return tab.source.path ?? tab.source.title;
}

export function getLocalizedSidePaneTabTitle(
  tab: WorkspaceSidePaneTab,
  labels: SidePaneTabPresentationLabels,
): string {
  return getSidePaneTabTitle(
    tab,
    (descriptor) => {
      const titleByMessageId: Record<string, string> = {
        "browser.title": labels.browserTitle,
        "sidePane.review": labels.reviewTitle,
        "codeViewer.title": labels.codeViewerTitle,
        "treemapping.title": labels.treemappingTitle,
        "whiteboard.title": labels.whiteboardTitle,
        "developerTools.title": labels.developerToolsTitle,
        "terminal.title": labels.terminalTitle,
        "sidePane.subagent": labels.subagentTypeLabel,
        "sidePane.subagentDirectory": labels.subagentDirectoryTitle,
        "sidePane.selectionChat": labels.selectionChatTitle,
        "planTool.panel.planTab": labels.planTitle,
      };
      return titleByMessageId[descriptor.id] ?? descriptor.id;
    },
    labels.locale,
  );
}

export function getSidePaneTabTypeLabel(
  tab: WorkspaceSidePaneTab,
  labels: SidePaneTabPresentationLabels,
): string {
  if (tab.type === "plan-detail") return labels.planTitle;
  if (tab.type === "plugin-ui") return tab.title;
  if (tab.type === "plugin-gui") {
    return resolveLocalizedText(labels.locale ?? "en-US", tab.title, tab.titleI18n) ?? tab.title;
  }
  if (tab.type === "selection-side-chat") return labels.selectionChatTitle;
  if (tab.type === "subagent-session") {
    return tab.subagentType.trim()
      ? labels.subagentName(tab.subagentType)
      : labels.subagentTypeLabel;
  }
  if (tab.type === "subagent-directory") return labels.subagentDirectoryTitle;
  if (tab.type === "browser" || tab.type === "browser-use") return labels.browserTitle;
  if (tab.type === "git") return labels.reviewTitle;
  if (tab.type === "treemapping") return labels.treemappingTitle;
  if (tab.type === "whiteboard") return labels.whiteboardTitle;
  if (tab.type === "developer-tools") return labels.developerToolsTitle;
  if (tab.type === "terminal" || tab.type === "bash-output") return labels.terminalTitle;
  return labels.codeViewerTitle;
}
