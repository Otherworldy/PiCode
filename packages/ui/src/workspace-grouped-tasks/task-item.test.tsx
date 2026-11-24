import {
  buildRemoteWorkspaceIdentity,
  type WorkspacePurpose,
  type ZCodeTaskMeta,
} from "@picode/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { GroupedTaskItem } from "./task-item.js";

/**
 * 分组视图（`WorkspaceGroupedTasksSection` 的顶层行与 group 内行都复用这里）的
 * `session.row` 挂载验收（见 docs/specs/picode-native-plugin-workspace-surfaces.md）：
 * - 只有当前选中的本地已开工作区行挂一份区块，且区块是行容器内可点击行元素之后的兄弟节点；
 * - 同 taskId 不同 workspace 身份、对话 purpose、远程附件、拖拽浮层都不挂载。
 */
const services = vi.hoisted(() => ({
  value: { nativePluginPageService: { control: vi.fn() } } as Record<string, unknown>,
}));

vi.mock("@/hooks/useServices.js", () => ({ useServices: () => services.value }));
vi.mock("@/NativePluginSections.js", () => ({
  NativePluginSections: (props: {
    sessionId?: string;
    slot?: string;
    workspace: { workspacePath: string; workspaceIdentity?: string };
  }) => (
    <div
      data-session={props.sessionId}
      data-slot={props.slot}
      data-workspace={props.workspace.workspacePath}
      data-identity={props.workspace.workspaceIdentity}
    />
  ),
}));
// 行本身带 dnd/工具提示/服务上下文，这里只验证区块相对行的挂载位置，用带 role="button"
// 的占位行替换：点选、拖拽节点都在这个元素上，区块必须在它之外。
vi.mock("@/workspace-grouped-tasks/task-row.js", () => ({
  GroupedTaskRow: () => <div role="button" tabIndex={0} data-testid="grouped-task-row" />,
}));

const remoteIdentity = buildRemoteWorkspaceIdentity("/home/user/project", {
  kind: "docker",
  container: "workspace",
});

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
  activeWorkspacePath?: string;
  activeWorkspaceIdentity?: string;
  remoteSessionId?: string;
  workspacePurpose?: WorkspacePurpose;
  dragOverlay?: boolean;
}): string {
  return renderToStaticMarkup(
    <GroupedTaskItem
      task={options.task ?? buildTask()}
      groups={[]}
      {...(options.remoteSessionId ? { remoteSessionId: options.remoteSessionId } : {})}
      workspaceLabel="a"
      activeWorkspacePath={options.activeWorkspacePath ?? "D:/work/a"}
      {...(options.activeWorkspaceIdentity
        ? { activeWorkspaceIdentity: options.activeWorkspaceIdentity }
        : {})}
      activeTaskId={options.activeTaskId === undefined ? "task-1" : options.activeTaskId}
      {...(options.workspacePurpose ? { workspacePurpose: options.workspacePurpose } : {})}
      {...(options.dragOverlay ? { dragOverlay: true } : {})}
      onSelectTask={noop}
      onCloseTask={noop}
      onMoveTaskToGroup={noop}
      onMoveTaskToTop={noop}
      onStartRenameTask={noop}
      onArchiveTask={noop}
      onMarkTaskAsUnread={noop}
    />,
  );
}

function markers(markup: string): number {
  return markup.split('data-testid="session-row-native-plugin-section"').length - 1;
}

describe("grouped task row session.row mount", () => {
  it("mounts one session.row block for the selected local row, after the clickable row", () => {
    const markup = render({});

    expect(markers(markup)).toBe(1);
    // 区块位于普通行容器内，在可点击行之外。
    expect(
      markup.indexOf('data-testid="grouped-task-row"') <
        markup.indexOf('data-testid="session-row-native-plugin-section"'),
    ).toBe(true);
    expect(markup).toMatch(
      /<div role="button"[^>]*data-testid="grouped-task-row"><\/div><div data-testid="session-row-native-plugin-section" class="min-w-0">/,
    );
    expect(markup).toContain('data-slot="session.row"');
    expect(markup).toContain('data-session="task-1"');
    expect(markup).toContain('data-workspace="D:/work/a"');
  });

  it("passes the selected row's own session id to the section target", () => {
    const markup = render({
      task: buildTask({ taskId: "task-9" }),
      activeTaskId: "task-9",
    });
    expect(markup).toContain('data-session="task-9"');
  });

  it("mounts nothing for a row that is not the selected session", () => {
    expect(markers(render({ activeTaskId: null }))).toBe(0);
    expect(markers(render({ activeTaskId: "task-2" }))).toBe(0);
  });

  it("mounts nothing when the selected task belongs to another workspace identity", () => {
    expect(
      markers(
        render({
          task: buildTask({ workspacePath: "D:/work/a", workspaceIdentity: "other" }),
          activeWorkspaceIdentity: "local-key",
          activeWorkspacePath: "D:/work/a",
        }),
      ),
    ).toBe(0);
  });

  it("mounts nothing for the conversation purpose workspace", () => {
    expect(markers(render({ workspacePurpose: "conversation" }))).toBe(0);
  });

  it("mounts nothing for a remote workspace attachment or identity", () => {
    expect(
      markers(
        render({
          task: buildTask({ workspacePath: "/home/user/project" }),
          activeWorkspacePath: "/home/user/project",
          remoteSessionId: "remote-session-1",
        }),
      ),
    ).toBe(0);
    expect(
      markers(
        render({
          task: buildTask({
            workspacePath: "/home/user/project",
            workspaceIdentity: remoteIdentity,
          }),
          activeWorkspacePath: "/home/user/project",
          activeWorkspaceIdentity: remoteIdentity,
        }),
      ),
    ).toBe(0);
  });

  it("mounts nothing inside the drag overlay copy of the selected row", () => {
    expect(markers(render({ dragOverlay: true }))).toBe(0);
  });
});
