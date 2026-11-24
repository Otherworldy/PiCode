import { buildRemoteWorkspaceIdentity } from "@picode/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SessionRowNativePluginSections } from "./SessionRowNativePluginSections.js";

/**
 * 会话行 `session.row` 的挂载验收（见
 * docs/specs/picode-native-plugin-workspace-surfaces.md）：
 * - 只有当前选中的任务行挂区块；未选中、未打开的会话都不发 `listSections`；
 * - 对话 purpose 的 app 管理临时 cwd 和远程工作区没有本窗口宿主投影，不挂载；
 * - 区块作为行交互层之外的兄弟节点渲染，点开它不会选中任务。
 */
const services = vi.hoisted(() => ({
  value: { nativePluginPageService: { control: vi.fn() } } as Record<string, unknown>,
}));
const localServices = () => ({ nativePluginPageService: { control: vi.fn() } });
// 区块回执未确认时的刷新走既有任务查询缓存所有者，不新建第二份行状态。
const taskQueryCache = vi.hoisted(() => ({ markTaskQueryCacheScopesStale: vi.fn() }));
// 抓住挂载点交给区块的回调，验证它接到同一份所有者路径。
const sectionProps = vi.hoisted(() => ({
  onRefresh: undefined as (() => void) | undefined,
}));

vi.mock("@/hooks/useServices.js", () => ({ useServices: () => services.value }));
vi.mock("@/store/taskQueryCacheStore.js", () => taskQueryCache);
vi.mock("@/NativePluginSections.js", () => ({
  NativePluginSections: (props: {
    sessionId?: string;
    slot?: string;
    workspace: { workspacePath: string; workspaceIdentity?: string };
    onRefresh?: () => void;
  }) => {
    sectionProps.onRefresh = props.onRefresh;
    return (
      <div
        data-refresh={typeof props.onRefresh}
        data-session={props.sessionId}
        data-slot={props.slot}
        data-workspace={props.workspace.workspacePath}
        data-identity={props.workspace.workspaceIdentity}
      />
    );
  },
}));

const remoteIdentity = buildRemoteWorkspaceIdentity("/home/user/project", {
  kind: "docker",
  container: "workspace",
});

type ActiveTask = {
  taskId?: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
};

function render(
  activeTask: ActiveTask | null,
  workspacePurpose?: "project" | "conversation",
): string {
  const target = activeTask ? { ...activeTask, taskId: activeTask.taskId ?? "task-1" } : null;
  return renderToStaticMarkup(
    <SessionRowNativePluginSections activeTask={target} workspacePurpose={workspacePurpose} />,
  );
}

function markers(markup: string): number {
  return markup.split('data-slot="session.row"').length - 1;
}

describe("session row native plugin section mount", () => {
  it("mounts the session.row slot outside the row as a sibling list item", () => {
    const markup = render({ workspacePath: "D:/work/a", workspaceIdentity: "local-key" });
    expect(markers(markup)).toBe(1);
    expect(markup.startsWith("<li")).toBe(true);
    expect(markup).toContain('data-session="task-1"');
    expect(markup).toContain('data-workspace="D:/work/a"');
    expect(markup).toContain('data-identity="local-key"');
  });

  it("passes the actually mounted row's session id to the section target", () => {
    const markup = render({ taskId: "session-9", workspacePath: "D:/work/a" });
    expect(markup).toContain('data-session="session-9"');
  });

  it("mounts once for a local project session without inventing an identity", () => {
    const markup = render({ workspacePath: "D:/work/a" }, "project");
    expect(markers(markup)).toBe(1);
    expect(markup).not.toContain("data-identity=");
  });

  it("refreshes the row list through the existing task query cache owner", () => {
    taskQueryCache.markTaskQueryCacheScopesStale.mockClear();
    const markup = render({
      taskId: "session-9",
      workspacePath: "D:/work/a",
      workspaceIdentity: "local-key",
    });
    expect(markup).toContain('data-refresh="function"');
    sectionProps.onRefresh?.();
    expect(taskQueryCache.markTaskQueryCacheScopesStale).toHaveBeenCalledWith([
      { workspacePath: "D:/work/a", workspaceIdentity: "local-key" },
    ]);
  });

  it("renders nothing when the row is not the selected session", () => {
    expect(render(null)).toBe("");
  });

  it("renders nothing for the app-managed conversation workspace", () => {
    expect(render({ workspacePath: "C:/tmp/picode-conversation" }, "conversation")).toBe("");
  });

  it("renders nothing for a remote workspace attachment", () => {
    expect(
      render({ workspacePath: "/home/user/project", remoteSessionId: "remote-session-1" }),
    ).toBe("");
  });

  it("renders nothing for a remote workspace identity", () => {
    expect(render({ workspacePath: "/home/user/project", workspaceIdentity: remoteIdentity })).toBe(
      "",
    );
  });

  it("renders nothing when the host exposes no native page service", () => {
    services.value = {};
    try {
      expect(render({ workspacePath: "D:/work/a" })).toBe("");
    } finally {
      services.value = localServices();
    }
  });
});
