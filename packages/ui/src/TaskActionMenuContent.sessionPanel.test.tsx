import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { buildRemoteWorkspaceIdentity } from "@picode/shared";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import enUS from "@/i18n/locales/en-US.js";
import { TID_NATIVE_PLUGIN_SESSION_PANEL_MENU_ITEM } from "@/native-plugin-panel/index.js";
import { TaskActionMenuContent } from "@/TaskActionMenuContent.js";

vi.mock("@/hooks/useServices.js", () => ({ useOptionalServices: () => ({}) }));

function StubItem(props: { children?: ReactNode; "data-testid"?: string }) {
  return <button data-testid={props["data-testid"]}>{props.children}</button>;
}

const remoteIdentity = buildRemoteWorkspaceIdentity("/home/user/project", {
  container: "workspace",
  kind: "docker",
});

function render(target: React.ComponentProps<typeof TaskActionMenuContent>["sessionPanelTarget"]) {
  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale="en-US">
      <TaskActionMenuContent
        intl={{ formatMessage: ({ id }) => enUS[id] ?? id }}
        isPinned={false}
        fileManagerLabel="Finder"
        taskSessionFile={{ loading: false, path: null, exists: false }}
        taskNativeSessionLogFile={{ loading: false, path: null, exists: false }}
        Item={StubItem}
        Separator={() => <hr />}
        onTogglePinTask={() => {}}
        onStartRenameTask={() => {}}
        onArchiveTask={() => {}}
        onMarkTaskAsUnread={() => {}}
        onOpenTaskPathInFileManager={() => {}}
        onCopyWorkspacePath={() => {}}
        onCopyTaskPath={() => {}}
        onCopyTaskLogPath={() => {}}
        sessionPanelTarget={target}
      />
    </ZCodeIntlProvider>,
  );
}

describe("列表任务行菜单里的会话插件面板入口", () => {
  it("本地会话行按行菜单渲染同一个动作", () => {
    const markup = render({ sessionId: "task-1", title: "Nightly build", workspacePath: "D:/work/a" });
    expect(markup).toContain(`data-testid="${TID_NATIVE_PLUGIN_SESSION_PANEL_MENU_ITEM}"`);
    expect(markup).toContain(enUS["nativePluginSessionPanel.menuItem"]);
  });

  it("远端连接与远端身份都不渲染该动作", () => {
    expect(
      render({ remoteSessionId: "remote-1", sessionId: "task-1", workspacePath: "/srv/app" }),
    ).not.toContain(TID_NATIVE_PLUGIN_SESSION_PANEL_MENU_ITEM);
    expect(
      render({
        sessionId: "task-1",
        workspaceIdentity: remoteIdentity,
        workspacePath: "/home/user/project",
      }),
    ).not.toContain(TID_NATIVE_PLUGIN_SESSION_PANEL_MENU_ITEM);
  });
});
