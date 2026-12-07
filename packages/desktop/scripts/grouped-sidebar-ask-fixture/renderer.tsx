import type { IServiceAccessor } from "@picode/services";
import type { IPlatformService } from "@picode/shared";
import type { SessionSummary } from "@picode/shared/picode-protocol-v4";
import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { PlatformProvider } from "@/hooks/usePlatform.js";
import { ServiceProvider } from "@/hooks/useServices.js";
import { buildWorkspaceTaskListDisplayGroups } from "@/hooks/workspaceTaskListDisplayGroups.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { buildTaskEntityKey } from "@/lib/taskQueryCache.js";
import { TabStoreProvider } from "@/store/TabStoreProvider.js";
import { mapSessionSummaryToTaskMeta } from "@/v4/mapSessionSummaryToTaskMeta.js";
import { GroupedTaskRow } from "@/workspace-grouped-tasks/task-row.js";

const workspacePath = "/fixture";
const question: SessionSummary = {
  sessionId: "question",
  workspaceId: "fixture",
  title: "Plugin question",
  phase: "running",
  sessionEnded: false,
  hasBackgroundWork: false,
  createdAt: 1,
  lastActivityAt: 2,
};
const other: SessionSummary = { ...question, sessionId: "other", title: "Other session" };
const noop = () => {};

function Sidebar({
  groups,
}: {
  groups: ReturnType<typeof buildWorkspaceTaskListDisplayGroups>["groups"];
}) {
  const [activeTaskId, setActiveTaskId] = useState(question.sessionId);
  return (
    <aside aria-label="Grouped tasks" className="w-80">
      {groups.flatMap((group) =>
        group.items.map((task) => (
          <GroupedTaskRow
            key={task.taskId}
            dragId={task.taskId}
            task={task}
            currentGroupId="fixture-group"
            groups={[]}
            activeWorkspacePath={workspacePath}
            activeTaskId={activeTaskId}
            workspaceLabel="Fixture"
            onSelectTask={(_workspace, taskId) => setActiveTaskId(taskId)}
            onCloseTask={noop}
            onMoveTaskToGroup={noop}
            onMoveTaskToTop={noop}
            onStartRenameTask={noop}
            onArchiveTask={noop}
            onMarkTaskAsUnread={noop}
          />
        )),
      )}
    </aside>
  );
}

const services = {} as IServiceAccessor;
const platform = {} as IPlatformService;
const root = createRoot(document.getElementById("root")!);
type GroupBuilderParams = Parameters<typeof buildWorkspaceTaskListDisplayGroups>[0];
let previousGroupsByWorkspaceKey: GroupBuilderParams["previousGroupsByWorkspaceKey"] = new Map();

function publish(summary: SessionSummary) {
  const tasks = [summary, other].map((item) =>
    mapSessionSummaryToTaskMeta(item, { workspacePath }),
  );
  const taskMetaByEntityKey = Object.fromEntries(
    tasks.map((task) => [buildTaskEntityKey(task), task]),
  );
  const result = buildWorkspaceTaskListDisplayGroups({
    queryConfigs: [
      {
        scope: { workspacePath },
        workspaceKey: workspacePath,
        visibleLimit: 5,
        queryKey: "fixture",
      },
    ],
    resultsByQueryKey: {
      fixture: {
        taskKeys: Object.keys(taskMetaByEntityKey),
        total: tasks.length,
        hasMore: false,
        fetchedAt: 2,
        invalidationVersion: 0,
        stale: false,
        partial: false,
        loadingShardKeys: [],
        failedShardKeys: [],
        descriptor: {
          kind: "workspace",
          sortBy: "updated",
          search: "",
          expanded: false,
          visibleLimit: 5,
          workspaceKeys: [workspacePath],
        },
      },
    },
    taskMetaByEntityKey,
    taskUnreadOverlayByEntityKey: {},
    optimisticTaskOverlayByWorkspaceKey: new Map(),
    previousGroupsByWorkspaceKey,
    sortBy: "updated",
  });
  previousGroupsByWorkspaceKey = result.cache;
  // Commit the published summary before Electron checks absence as well as presence.
  flushSync(() => {
    root.render(
      <ZCodeIntlProvider initialLocale="en-US">
        <ServiceProvider services={services}>
          <PlatformProvider platform={platform}>
            <TabStoreProvider>
              <TooltipProvider>
                <Sidebar groups={result.groups} />
              </TooltipProvider>
            </TabStoreProvider>
          </PlatformProvider>
        </ServiceProvider>
      </ZCodeIntlProvider>,
    );
  });
}

publish(question);
document.addEventListener("fixture-ask-waiting", () => {
  publish({
    ...question,
    pendingInteraction: { interactionId: "ask-1", kind: "userInput", toolName: "AskUserQuestion" },
    pendingInteractionSummary: { permissionCount: 0, userInputCount: 1 },
  });
});
document.addEventListener("fixture-ask-answered", () => publish(question));
