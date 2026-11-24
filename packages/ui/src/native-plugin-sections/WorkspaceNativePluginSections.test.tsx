import { buildRemoteWorkspaceIdentity } from "@picode/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceNativePluginSections } from "./WorkspaceNativePluginSections.js";

/**
 * 挂载点断言：待办与自动化表面把槽位和目标工作区交给同一份列表组件，
 * 非本地目标不渲染任何东西——宿主有服务也不发请求。
 */
const services = vi.hoisted(() => ({
  value: { nativePluginPageService: { control: vi.fn() } } as Record<string, unknown>,
}));
const localServices = () => ({ nativePluginPageService: { control: vi.fn() } });

vi.mock("@/hooks/useServices.js", () => ({ useServices: () => services.value }));
vi.mock("@/NativePluginSections.js", () => ({
  NativePluginSections: (props: {
    slot?: string;
    workspace: { workspacePath: string; workspaceIdentity?: string };
    memberId?: string;
  }) => (
    <p
      data-slot={props.slot}
      data-workspace={props.workspace.workspacePath}
      data-identity={props.workspace.workspaceIdentity}
      data-member={props.memberId}
    />
  ),
}));

const remoteIdentity = buildRemoteWorkspaceIdentity("/home/user/project", {
  kind: "docker",
  container: "workspace",
});

function render(
  slot: "workspace.todos.actions" | "workspace.automations.actions" | "project.menu",
  workspace: {
    workspacePath: string | null;
    workspaceIdentity?: string;
    workspaceRemoteSessionId?: string;
  },
  memberId?: string,
): string {
  return renderToStaticMarkup(
    <WorkspaceNativePluginSections memberId={memberId} slot={slot} {...workspace} />,
  );
}

describe("workspace native plugin section mount", () => {
  it("mounts the todos slot on the local workspace", () => {
    const markup = render("workspace.todos.actions", {
      workspacePath: "D:/work/a",
      workspaceIdentity: "local-key",
    });
    expect(markup).toContain('data-slot="workspace.todos.actions"');
    expect(markup).toContain('data-workspace="D:/work/a"');
    expect(markup).toContain('data-identity="local-key"');
  });

  it("mounts the automations slot on the local workspace without inventing an identity", () => {
    const markup = render("workspace.automations.actions", { workspacePath: "D:/work/a" });
    expect(markup).toContain('data-slot="workspace.automations.actions"');
    expect(markup).toContain('data-workspace="D:/work/a"');
    expect(markup).not.toContain("data-identity=");
  });

  it("passes the selected member only to the project menu slot", () => {
    const markup = render("project.menu", { workspacePath: "D:/work/a", workspaceIdentity: "local-key" }, "member-alpha");
    expect(markup).toContain('data-slot="project.menu"');
    expect(markup).toContain('data-member="member-alpha"');
    expect(markup).toContain('data-workspace="D:/work/a"');
    // 没有成员目标时整个打开仍有效：选择器只由菜单那一行给出。
    expect(render("project.menu", { workspacePath: "D:/work/a" })).not.toContain("data-member=");
  });

  it("renders nothing for a remote workspace attachment", () => {
    expect(
      render("workspace.todos.actions", {
        workspacePath: "/home/user/project",
        workspaceRemoteSessionId: "remote-session-1",
      }),
    ).toBe("");
  });

  it("renders nothing for a remote workspace identity", () => {
    expect(
      render("workspace.automations.actions", {
        workspacePath: "/home/user/project",
        workspaceIdentity: remoteIdentity,
      }),
    ).toBe("");
  });

  it("renders nothing when the host exposes no native page service", () => {
    services.value = {};
    try {
      expect(render("workspace.todos.actions", { workspacePath: "D:/work/a" })).toBe("");
    } finally {
      services.value = localServices();
    }
  });
});