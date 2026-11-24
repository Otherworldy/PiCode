import type { IServiceAccessor } from "@picode/services";
import type { ZCodeTaskMeta } from "@picode/shared";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu.js";
import { ServiceProvider } from "@/hooks/useServices.js";
import { useTaskRowPointerContextTarget } from "@/hooks/useTaskRowPointerContextTarget.js";
import { addPluginStoreOpenListener } from "@/lib/pluginStoreNavigation.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { TabStoreProvider } from "@/store/TabStoreProvider.js";
import { TaskListItemContextMenu } from "@/TaskListItemContextMenu.js";
import { GroupedTaskContextMenuContent } from "@/workspace-grouped-tasks/task-context-menu-content.js";

const calls: unknown[] = [];
const options = new URLSearchParams(location.search);
addPluginStoreOpenListener((target) => {
  document.body.dataset.sessionMenuNavigation = JSON.stringify(target);
});
let resolveDelayedList: (() => void) | undefined;
let activationAllowed = true;
Object.assign(window, {
  sessionMenuCalls: calls,
  finishSessionMenuList: () => resolveDelayedList?.(),
  revokeSessionMenuAction: () => {
    activationAllowed = false;
  },
});
const services = {
  nativePluginSessionMenuService: {
    async list(target) {
      calls.push({ kind: "list", target });
      if (options.has("deny-list")) throw new Error("List not authorized");
      if (options.has("delay") && target.workspaceIdentity === "workspace-a") {
        await new Promise<void>((resolve) => {
          resolveDelayedList = resolve;
        });
      }
      return [
        {
          actionHandle: `details-${target.workspaceIdentity}`,
          pluginId: "fixture",
          title: "Plugin details",
        },
      ];
    },
    async openDetails(request) {
      calls.push({ kind: "openDetails", ...request });
      if (!activationAllowed) throw new Error("Action no longer authorized");
      document.body.dataset.openedPluginDetails = request.actionHandle;
      return {
        pluginId: options.has("wrong-receipt") ? "other-plugin" : "fixture",
        installIdentity: "a".repeat(64),
      };
    },
  },
} satisfies Pick<IServiceAccessor, "nativePluginSessionMenuService">;

const replacementServices = {
  nativePluginSessionMenuService: {
    ...services.nativePluginSessionMenuService,
    async list(target) {
      calls.push({ kind: "replacement-list", target });
      return [];
    },
  },
} satisfies Pick<IServiceAccessor, "nativePluginSessionMenuService">;
const noop = () => {};
const intl = { formatMessage: ({ id }: { id: string }) => id };
const missingFile = { loading: false, path: null, exists: false };
const remoteSessionId = "fixture-remote";

function GroupedMenu({ identity }: { identity: string }) {
  const task: ZCodeTaskMeta = {
    taskId: "same-id",
    traceId: "fixture-trace",
    title: "Grouped task",
    mode: "edit",
    createdAt: 0,
    updatedAt: 0,
    workspacePath: "/shared/path",
    workspaceIdentity: ` ${identity} `,
  };
  return (
    <GroupedTaskContextMenuContent
      task={task}
      remoteSessionId={remoteSessionId}
      groups={[]}
      intl={intl}
      fileManagerLabel="Finder"
      taskSessionFile={missingFile}
      taskNativeSessionLogFile={missingFile}
      onMoveTaskToGroup={noop}
      onMoveTaskToTop={noop}
      onStartRenameTask={noop}
      onArchiveTask={noop}
      onMarkTaskAsUnread={noop}
      onOpenTaskPathInFileManager={noop}
      onCopyText={noop}
      onOpenTaskFeedback={noop}
    />
  );
}

function TaskRows() {
  const [identity, setIdentity] = useState<string | null>(null);
  const { pointerTargetHandlers, takePointerContextTarget, clearPointerContextTarget } =
    useTaskRowPointerContextTarget();
  return (
    <ContextMenu
      onOpenChange={(open) => {
        if (open) {
          const pointerTarget = takePointerContextTarget();
          if (pointerTarget) setIdentity(pointerTarget.itemKey);
        } else {
          clearPointerContextTarget();
          setIdentity(null);
        }
      }}
    >
      <ContextMenuTrigger asChild {...pointerTargetHandlers}>
        <div>
          {["workspace-a", "workspace-b"].map((row) => (
            <button
              key={row}
              type="button"
              data-testid={row}
              data-task-item-key={row}
              data-task-id="same-id"
              aria-pressed={row === "workspace-b"}
              onContextMenu={() => setIdentity(row)}
            >
              {row}
            </button>
          ))}
        </div>
      </ContextMenuTrigger>
      {identity &&
        (options.has("grouped") ? (
          <GroupedMenu identity={identity} />
        ) : (
          <TaskListItemContextMenu
            intl={intl}
            nativePluginTarget={{
              workspacePath: "/shared/path",
              workspaceIdentity: identity,
              sessionId: "same-id",
            }}
            isPinned={false}
            fileManagerLabel="Finder"
            taskSessionFile={missingFile}
            taskNativeSessionLogFile={missingFile}
            onTogglePinTask={noop}
            onStartRenameTask={noop}
            onArchiveTask={noop}
            onMarkTaskAsUnread={noop}
            onOpenTaskFeedback={noop}
            onOpenTaskPathInFileManager={noop}
            onCopyWorkspacePath={noop}
            onCopyTaskPath={noop}
            onCopyTaskLogPath={noop}
          />
        ))}
    </ContextMenu>
  );
}

function Fixture() {
  const [port, setPort] = useState(options.get("port") === "off" ? {} : services);
  useEffect(() => {
    Object.assign(window, { replaceSessionMenuPort: () => setPort(replacementServices) });
  }, []);
  return (
    <ServiceProvider services={port as IServiceAccessor}>
      <TabStoreProvider>
        <ZCodeIntlProvider initialLocale="en-US">
          <TaskRows />
        </ZCodeIntlProvider>
      </TabStoreProvider>
    </ServiceProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Fixture />);
