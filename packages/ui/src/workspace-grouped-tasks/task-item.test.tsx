import type { IServiceAccessor } from "@picode/services";
import type { ZCodeTaskMeta } from "@picode/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ServiceProvider } from "@/hooks/useServices.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import {
  PluginGuiDirectoryProvider,
  type PluginGuiContribution,
} from "@/native-plugin-gui/index.js";
import { GroupedTaskItem } from "./task-item.js";

vi.mock("@/workspace-grouped-tasks/task-row.js", () => ({
  GroupedTaskRow: () => <div data-testid="grouped-task-row" role="button" tabIndex={0} />,
}));

function buildTask(overrides: Partial<ZCodeTaskMeta> = {}): ZCodeTaskMeta {
  return {
    taskId: "task-1",
    traceId: "trace-1",
    title: "Task",
    workspacePath: "D:/work/a",
    createdAt: 1,
    updatedAt: 1,
    mode: "build",
    ...overrides,
  };
}

const noop = () => {};

function render(options: {
  task?: ZCodeTaskMeta;
  activeTaskId?: string | null;
  dragOverlay?: boolean;
  contributions?: PluginGuiContribution[];
}): string {
  const services = {
    nativePluginGuiService: {
      request: vi.fn(async () => ({
        status: "contributions" as const,
        contributions: options.contributions ?? [],
      })),
    },
  } as unknown as IServiceAccessor;
  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale="en-US">
      <ServiceProvider services={services}>
        <PluginGuiDirectoryProvider
          activeSessionId="task-1"
          initialContributions={options.contributions}
          workspace={{ workspacePath: "D:/work/a" }}
        >
          <GroupedTaskItem
            activeTaskId={options.activeTaskId === undefined ? "task-1" : options.activeTaskId}
            activeWorkspacePath="D:/work/a"
            dragOverlay={options.dragOverlay}
            groups={[]}
            onArchiveTask={noop}
            onCloseTask={noop}
            onMarkTaskAsUnread={noop}
            onMoveTaskToGroup={noop}
            onMoveTaskToTop={noop}
            onSelectTask={noop}
            onStartRenameTask={noop}
            task={options.task ?? buildTask()}
            workspaceLabel="a"
          />
        </PluginGuiDirectoryProvider>
      </ServiceProvider>
    </ZCodeIntlProvider>,
  );
}

describe("grouped task row session.row.badge mount", () => {
  it("renders session.row.badge after the clickable row when active and silent when empty", () => {
    expect(render({ contributions: [] })).not.toContain('data-testid="plugin-badges:session.row.badge"');

    const badge: PluginGuiContribution = {
      pluginId: "picode-process",
      contributionId: "row-badge",
      surfaceId: "capsule",
      slot: "session.row.badge",
      container: "action",
      scope: "session",
      renderer: "native",
      title: "PROC",
      badge: "1",
      actionIds: [],
      hasBackend: false,
      viewId: "v1",
    };
    const markup = render({ contributions: [badge] });
    expect(markup).toContain('data-testid="plugin-badges:session.row.badge"');
    expect(markup).toContain("PROC 1");
    expect(
      markup.indexOf('data-testid="grouped-task-row"') <
        markup.indexOf('data-testid="plugin-badges:session.row.badge"'),
    ).toBe(true);
    expect(render({ contributions: [badge], dragOverlay: true })).not.toContain("plugin-badges:");
  });
});
