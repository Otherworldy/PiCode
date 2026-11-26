import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { type ZCodeTaskMeta } from "@picode/shared";
import type { IServiceAccessor } from "@picode/services";
import { describe, expect, it, vi } from "vitest";
import { ServiceProvider } from "@/hooks/useServices.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import enUS from "@/i18n/locales/en-US.js";
import {
  PluginGuiDirectoryProvider,
  type PluginGuiContribution,
} from "@/native-plugin-gui/index.js";
import { GroupedTaskContextMenuContent } from "./task-context-menu-content.js";

const { Pass } = vi.hoisted(() => ({
  Pass: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

vi.mock("@/components/ui/context-menu.js", () => ({
  ContextMenuContent: Pass,
  ContextMenuItem: (props: {
    children?: ReactNode;
    "data-testid"?: string;
    onSelect?: () => void;
  }) => <button data-testid={props["data-testid"]}>{props.children}</button>,
  ContextMenuSeparator: () => <hr />,
  ContextMenuSub: Pass,
  ContextMenuSubContent: Pass,
  ContextMenuSubTrigger: Pass,
}));
vi.mock("@/components/ui/toast.js", () => ({ toast: () => {} }));
vi.mock("@/hooks/usePiCodeTaskService.js", () => ({ useZCodeTaskService: () => ({}) }));

const task: ZCodeTaskMeta = {
  createdAt: 1,
  mode: "build",
  taskId: "task-1",
  title: "Nightly build",
  traceId: "trace-1",
  updatedAt: 1,
  workspacePath: "D:/work/a",
};

function render(options: {
  task?: ZCodeTaskMeta;
  disabledReason?: string;
  contributions?: PluginGuiContribution[];
} = {}): string {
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
          activeSessionId={options.task?.taskId ?? task.taskId}
          initialContributions={options.contributions}
          workspace={{ workspacePath: "D:/work/a" }}
        >
          <GroupedTaskContextMenuContent
            disabledReason={options.disabledReason}
            fileManagerLabel="Finder"
            groups={[]}
            intl={{ formatMessage: ({ id }) => enUS[id] ?? id }}
            onArchiveTask={() => {}}
            onCopyText={() => {}}
            onMarkTaskAsUnread={() => {}}
            onMoveTaskToGroup={() => {}}
            onMoveTaskToTop={() => {}}
            onOpenTaskFeedback={() => {}}
            onOpenTaskPathInFileManager={() => {}}
            onStartRenameTask={() => {}}
            task={options.task ?? task}
            taskNativeSessionLogFile={{ loading: false, path: null }}
            taskSessionFile={{ loading: false, path: null }}
          />
        </PluginGuiDirectoryProvider>
      </ServiceProvider>
    </ZCodeIntlProvider>,
  );
}

describe("分组任务行菜单 session.menu 插件挂载", () => {
  it("零插件贡献时不渲染会话插件面板空入口", () => {
    const markup = render({ contributions: [] });
    expect(markup).not.toContain("native-plugin-session-panel-menu-item");
    expect(markup).not.toContain("plugin-action:");
  });

  it("按需渲染 session.menu 贡献，禁用态时不渲染", () => {
    const contrib: PluginGuiContribution = {
      pluginId: "picode-process",
      contributionId: "inspect",
      surfaceId: "inspect",
      slot: "session.menu",
      container: "action",
      scope: "session",
      renderer: "native",
      title: "Inspect Session",
      actionIds: ["inspect"],
      hasBackend: true,
      viewId: "v1",
    };
    const markup = render({ contributions: [contrib] });
    expect(markup).toContain('data-testid="plugin-action:picode-process/inspect"');
    expect(render({ contributions: [contrib], disabledReason: "readonly" })).not.toContain(
      "plugin-action:",
    );
  });
});
