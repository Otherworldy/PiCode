import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildRemoteWorkspaceIdentity } from "@picode/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import enUS from "@/i18n/locales/en-US.js";
import {
  closeNativePluginSessionPanelDialog,
  getCurrentNativePluginSessionPanelDialog,
} from "../app/sessionPanelDialogStore.js";
import {
  NativePluginSessionPanelMenuItem,
  TID_NATIVE_PLUGIN_SESSION_PANEL_MENU_ITEM,
} from "./NativePluginSessionPanelMenuItem.js";

const servicesAvailable = vi.hoisted(() => ({ value: true }));
const capturedItems = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const taskService = vi.hoisted(() => vi.fn());

vi.mock("@/hooks/useServices.js", () => ({
  useOptionalServices: () => (servicesAvailable.value ? {} : null),
}));
vi.mock("@/hooks/usePiCodeTaskService.js", () => ({ useZCodeTaskService: taskService }));
vi.mock("@/components/ui/context-menu.js", () => ({
  ContextMenuItem: (props: {
    children?: ReactNode;
    "data-testid"?: string;
    onSelect?: () => void;
  }) => {
    capturedItems.push(props);
    return <button data-testid={props["data-testid"]}>{props.children}</button>;
  },
}));

const remoteIdentity = buildRemoteWorkspaceIdentity("/home/user/project", {
  container: "workspace",
  kind: "docker",
});

function render(props: Partial<React.ComponentProps<typeof NativePluginSessionPanelMenuItem>> = {}) {
  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale="en-US">
      <NativePluginSessionPanelMenuItem
        target={{ sessionId: "task-1", title: "Nightly build", workspacePath: "D:/work/a" }}
        {...props}
      />
    </ZCodeIntlProvider>,
  );
}

beforeEach(() => {
  const current = getCurrentNativePluginSessionPanelDialog();
  if (current) closeNativePluginSessionPanelDialog(current.requestId);
  servicesAvailable.value = true;
  capturedItems.length = 0;
  taskService.mockClear();
});

describe("任务行会话插件面板菜单动作", () => {
  it("本地会话行渲染一个带稳定 testid 的动作", () => {
    const markup = render();
    expect(markup).toContain(`data-testid="${TID_NATIVE_PLUGIN_SESSION_PANEL_MENU_ITEM}"`);
    expect(markup).toContain(enUS["nativePluginSessionPanel.menuItem"]);
  });

  it("远端连接、远端身份或没有宿主服务时不渲染", () => {
    expect(
      render({
        target: { remoteSessionId: "remote-1", sessionId: "task-1", workspacePath: "/srv/app" },
      }),
    ).toBe("");
    expect(
      render({
        target: {
          sessionId: "task-1",
          workspaceIdentity: remoteIdentity,
          workspacePath: "/home/user/project",
        },
      }),
    ).toBe("");
    servicesAvailable.value = false;
    expect(render()).toBe("");
  });

  it("选择只把冻结目标交给对话框，不选中任务、不读任务快照", () => {
    render();
    const onSelect = capturedItems[0]?.onSelect;
    expect(typeof onSelect).toBe("function");
    (onSelect as () => void)();
    expect(getCurrentNativePluginSessionPanelDialog()?.target).toEqual({
      sessionId: "task-1",
      title: "Nightly build",
      workspacePath: "D:/work/a",
    });
    expect(taskService).not.toHaveBeenCalled();
  });
});
