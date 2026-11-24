import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildRemoteWorkspaceIdentity, type ZCodeTaskMeta } from "@picode/shared";
import { describe, expect, it, vi } from "vitest";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import enUS from "@/i18n/locales/en-US.js";
import { TID_NATIVE_PLUGIN_SESSION_PANEL_MENU_ITEM } from "@/native-plugin-panel/index.js";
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
vi.mock("@/hooks/useServices.js", () => ({ useOptionalServices: () => ({}) }));

const remoteIdentity = buildRemoteWorkspaceIdentity("/home/user/project", {
  container: "workspace",
  kind: "docker",
});

const task: ZCodeTaskMeta = {
  createdAt: 1,
  mode: "build",
  taskId: "task-1",
  title: "Nightly build",
  traceId: "trace-1",
  updatedAt: 1,
  workspacePath: "D:/work/a",
};

function render(options: { task?: ZCodeTaskMeta; remoteSessionId?: string } = {}): string {
  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale="en-US">
      <GroupedTaskContextMenuContent
        task={options.task ?? task}
        {...(options.remoteSessionId ? { remoteSessionId: options.remoteSessionId } : {})}
        groups={[]}
        intl={{ formatMessage: ({ id }) => enUS[id] ?? id }}
        fileManagerLabel="Finder"
        taskSessionFile={{ loading: false, path: null }}
        taskNativeSessionLogFile={{ loading: false, path: null }}
        onMoveTaskToGroup={() => {}}
        onMoveTaskToTop={() => {}}
        onStartRenameTask={() => {}}
        onArchiveTask={() => {}}
        onMarkTaskAsUnread={() => {}}
        onOpenTaskPathInFileManager={() => {}}
        onCopyText={() => {}}
        onOpenTaskFeedback={() => {}}
      />
    </ZCodeIntlProvider>,
  );
}

describe("分组任务行菜单里的会话插件面板入口", () => {
  it("本地行渲染同一个会话插件面板动作", () => {
    const markup = render();
    expect(markup).toContain(`data-testid="${TID_NATIVE_PLUGIN_SESSION_PANEL_MENU_ITEM}"`);
    expect(markup).toContain(enUS["nativePluginSessionPanel.menuItem"]);
  });

  it("远端行不渲染该动作", () => {
    expect(render({ remoteSessionId: "remote-1" })).not.toContain(
      TID_NATIVE_PLUGIN_SESSION_PANEL_MENU_ITEM,
    );
    expect(
      render({ task: { ...task, workspaceIdentity: remoteIdentity } }),
    ).not.toContain(TID_NATIVE_PLUGIN_SESSION_PANEL_MENU_ITEM);
  });
});
