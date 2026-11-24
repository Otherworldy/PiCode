import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { IProjectCatalogActionsService, ProjectCatalogSnapshot } from "@picode/services";
import { buildRemoteWorkspaceIdentity } from "@picode/shared";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import type { WorkspaceTabState } from "@/store/tabStore.js";
import { ProjectCatalogDialog } from "./ProjectCatalogDialog.js";
import {
  ProjectCatalogMemberMenu,
  ProjectCatalogMemberSections,
  TID_PROJECT_CATALOG_MEMBER_MENU,
  TID_PROJECT_CATALOG_MEMBER_MENU_OPEN,
  TID_PROJECT_CATALOG_MEMBER_MENU_SECTIONS,
} from "./ProjectCatalogMemberMenu.js";

/**
 * 项目目录行的 `project.row` 区块与 `project.menu` 宿主菜单挂载验收（见
 * docs/specs/picode-native-plugin-workspace-surfaces.md 与 docs/specs/project-catalog-plugin-menu.md）：
 * - 只有本窗口已打开标签的本地成员才挂区块与菜单；未打开的成员不发列表请求，避免唤醒未运行的 agent；
 * - 目标按成员身份键匹配，不是只按路径；
 * - 远程成员、远程标签和临时目录没有本地宿主投影，不挂载；
 * - `project.menu` 只在展开后挂载，并用同一身份键标签的工作区 + 冻结的 `memberId` 作为目标。
 */
vi.mock("@/components/ui/dialog.js", () => ({
  Dialog: ({ children }: { children: ReactNode }) => <>{children}</>,
  DialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
}));
vi.mock("@/components/ui/dropdown-menu.js", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuItem: ({ children, "data-testid": testId }: { children?: ReactNode; "data-testid"?: string }) => (
    <div data-testid={testId}>{children}</div>
  ),
}));
vi.mock("@/hooks/useConfirmDialog.js", () => ({ useConfirmDialog: () => async () => false }));

const host = vi.hoisted(() => ({ nativePluginPageService: true }));

vi.mock("@/hooks/useServices.js", () => ({
  useServices: () =>
    host.nativePluginPageService ? { nativePluginPageService: { control: vi.fn() } } : {},
}));
vi.mock("@/NativePluginSections.js", () => ({
  NativePluginSections: (props: {
    slot: string;
    workspace: { workspacePath: string; workspaceIdentity?: string };
    memberId?: string;
    sessionId?: string;
  }) => (
    <p
      data-slot={props.slot}
      data-workspace={props.workspace.workspacePath}
      data-identity={props.workspace.workspaceIdentity}
      data-member={props.memberId}
      data-session={props.sessionId}
    />
  ),
}));

const remoteIdentity = buildRemoteWorkspaceIdentity("/srv/app", {
  kind: "docker",
  container: "workspace",
});
const localIdentity = "authority:local:D:/work/open";

const actions = {} as unknown as IProjectCatalogActionsService;

function render(
  snapshot: ProjectCatalogSnapshot,
  tabs: WorkspaceTabState[],
  readFailed = false,
): string {
  return renderToStaticMarkup(
    <ZCodeIntlProvider>
      <ProjectCatalogDialog
        actions={actions}
        close={() => {}}
        openLocal={async () => {}}
        readFailed={readFailed}
        refresh={() => {}}
        restoreFocus={() => {}}
        snapshot={snapshot}
        tabs={tabs}
        activateTab={() => {}}
      />
    </ZCodeIntlProvider>,
  );
}

function markers(markup: string): number {
  return markup.split('data-slot="project.row"').length - 1;
}

function count(markup: string, testId: string): number {
  return markup.split(`data-testid="${testId}"`).length - 1;
}

describe("project catalog row native plugin sections", () => {
  it("withholds sections while the catalog is unreadable", () => {
    const workspacePath = "D:/work/open";
    expect(
      markers(
        render(
          {
            revision: 2,
            members: [{ id: "m-open", kind: "local", workspacePath, workspaceKey: workspacePath }],
          },
          [{ id: "tab-open", kind: "workspace", workspacePath, label: "open" }],
          true,
        ),
      ),
    ).toBe(0);
  });
  it("mounts the project.row slot on a local member whose tab is already open", () => {
    const markup = render(
      {
        revision: 2,
        members: [
          {
            id: "m-open",
            kind: "local",
            workspacePath: "D:/work/open",
            workspaceIdentity: localIdentity,
            workspaceKey: localIdentity,
            alias: "open-project",
          },
        ],
      },
      [
        {
          id: "tab-open",
          kind: "workspace",
          workspacePath: "D:/work/open",
          label: "open",
          workspaceIdentity: localIdentity,
        },
      ],
    );
    expect(markers(markup)).toBe(1);
    expect(markup).toContain('data-workspace="D:/work/open"');
    expect(markup).toContain(`data-identity="${localIdentity}"`);
  });

  it("does not mount on a member without an already-open tab", () => {
    const markup = render(
      {
        revision: 2,
        members: [
          {
            id: "m-closed",
            kind: "local",
            workspacePath: "D:/work/closed",
            workspaceKey: "D:/work/closed",
            alias: "closed-project",
          },
        ],
      },
      [
        {
          id: "tab-open",
          kind: "workspace",
          workspacePath: "D:/work/open",
          label: "open",
          workspaceIdentity: localIdentity,
        },
      ],
    );
    expect(markup).toContain("closed-project");
    expect(markers(markup)).toBe(0);
  });

  it("matches members by identity key rather than by path", () => {
    const markup = render(
      {
        revision: 2,
        members: [
          {
            id: "m-identity",
            kind: "local",
            workspacePath: "D:/work/open",
            workspaceIdentity: localIdentity,
            workspaceKey: localIdentity,
          },
        ],
      },
      // 同路径但不同身份：不是目录里的这个成员，因此不挂载。
      [
        {
          id: "tab-other-identity",
          kind: "workspace",
          workspacePath: "D:/work/open",
          label: "open",
          workspaceIdentity: "authority:local:D:/work/other",
        },
      ],
    );
    expect(markers(markup)).toBe(0);
  });

  it("mounts without an identity when the open tab is keyed by path only", () => {
    const markup = render(
      {
        revision: 1,
        members: [
          {
            id: "m-path",
            kind: "local",
            workspacePath: "D:/work/open",
            workspaceKey: "D:/work/open",
          },
        ],
      },
      [
        {
          id: "tab-open",
          kind: "workspace",
          workspacePath: "D:/work/open",
          label: "open",
        },
      ],
    );
    expect(markers(markup)).toBe(1);
    expect(markup).toContain('data-workspace="D:/work/open"');
    expect(markup).not.toContain("data-identity=");
  });

  it("does not mount on a remote member even when its tab is open", () => {
    const markup = render(
      {
        revision: 1,
        members: [
          {
            id: "m-remote",
            kind: "remote",
            workspacePath: "/srv/app",
            workspaceIdentity: remoteIdentity,
            workspaceKey: remoteIdentity,
            alias: "remote-project",
          },
        ],
      },
      [
        {
          id: "tab-remote",
          kind: "workspace",
          workspacePath: "/srv/app",
          label: "app",
          workspaceIdentity: remoteIdentity,
          remoteSessionId: "remote-session-1",
        },
      ],
    );
    expect(markup).toContain("remote-project");
    expect(markers(markup)).toBe(0);
  });

  it("mounts only on the open member of a shared catalog", () => {
    const markup = render(
      {
        revision: 5,
        members: [
          {
            id: "m-open",
            kind: "local",
            workspacePath: "D:/work/open",
            workspaceKey: "D:/work/open",
            alias: "open-project",
          },
          {
            id: "m-closed",
            kind: "local",
            workspacePath: "D:/work/closed",
            workspaceKey: "D:/work/closed",
            alias: "closed-project",
          },
        ],
      },
      [{ id: "tab-open", kind: "workspace", workspacePath: "D:/work/open", label: "open" }],
    );
    expect(markers(markup)).toBe(1);
    expect(markup.indexOf('data-slot="project.row"')).toBeGreaterThan(
      markup.indexOf("open-project"),
    );
  });
});

describe("project catalog member plugin menu", () => {
  const openMember = {
    id: "m-open",
    kind: "local" as const,
    workspacePath: "D:/work/open",
    workspaceIdentity: localIdentity,
    workspaceKey: localIdentity,
    alias: "open-project",
  };
  const openTab: WorkspaceTabState = {
    id: "tab-open",
    kind: "workspace",
    workspacePath: "D:/work/open",
    label: "open",
    workspaceIdentity: localIdentity,
  };

  it("mounts one host-owned menu on a local member whose tab is already open", () => {
    const markup = render(
      { revision: 2, members: [openMember] },
      [openTab],
    );
    expect(count(markup, TID_PROJECT_CATALOG_MEMBER_MENU)).toBe(1);
    // 菜单是宿主的两个条目，顺序固定：先「打开/聚焦」，再「项目插件」。
    expect(count(markup, TID_PROJECT_CATALOG_MEMBER_MENU_OPEN)).toBe(1);
    expect(count(markup, TID_PROJECT_CATALOG_MEMBER_MENU_SECTIONS)).toBe(1);
    expect(markup.indexOf(TID_PROJECT_CATALOG_MEMBER_MENU_OPEN)).toBeLessThan(
      markup.indexOf(TID_PROJECT_CATALOG_MEMBER_MENU_SECTIONS),
    );
    // 挂菜单本身不展开成员区块：插件标题仍只在展开后列举。
    expect(markup).not.toContain('data-slot="project.menu"');
  });

  it("mounts the menu by identity key rather than by path", () => {
    // 同一身份键、不同路径：目录行按身份命中已开标签，不会退回路径匹配。
    const markup = render(
      { revision: 2, members: [{ ...openMember, workspacePath: "D:/work/moved" }] },
      [openTab],
    );
    expect(count(markup, TID_PROJECT_CATALOG_MEMBER_MENU)).toBe(1);
  });

  it("withholds the menu from members without an open tab and from remote members", () => {
    const markup = render(
      {
        revision: 3,
        members: [
          openMember,
          {
            id: "m-closed",
            kind: "local",
            workspacePath: "D:/work/closed",
            workspaceKey: "D:/work/closed",
            alias: "closed-project",
          },
          {
            id: "m-remote",
            kind: "remote",
            workspacePath: "/srv/app",
            workspaceIdentity: remoteIdentity,
            workspaceKey: remoteIdentity,
            alias: "remote-project",
          },
        ],
      },
      [
        openTab,
        {
          id: "tab-remote",
          kind: "workspace",
          workspacePath: "/srv/app",
          label: "app",
          workspaceIdentity: remoteIdentity,
          remoteSessionId: "remote-session-1",
        },
      ],
    );
    expect(count(markup, TID_PROJECT_CATALOG_MEMBER_MENU)).toBe(1);
    expect(markup.indexOf(TID_PROJECT_CATALOG_MEMBER_MENU)).toBeGreaterThan(
      markup.indexOf("open-project"),
    );
    expect(markup.indexOf(TID_PROJECT_CATALOG_MEMBER_MENU)).toBeLessThan(
      markup.indexOf("closed-project"),
    );
  });

  it("unmounts the menu with the row while the catalog is unreadable", () => {
    const markup = render({ revision: 2, members: [openMember] }, [openTab], true);
    expect(count(markup, TID_PROJECT_CATALOG_MEMBER_MENU)).toBe(0);
    expect(markup).toContain("open-project");
  });

  it("freezes the member and its same-identity tab workspace for the project menu", () => {
    const markup = renderToStaticMarkup(
      <ZCodeIntlProvider>
        <ProjectCatalogMemberSections memberId="m-open" sectionTab={openTab} />
      </ZCodeIntlProvider>,
    );
    expect(markup).toContain('data-slot="project.menu"');
    expect(markup).toContain('data-member="m-open"');
    expect(markup).toContain('data-workspace="D:/work/open"');
    expect(markup).toContain(`data-identity="${localIdentity}"`);
    // 成员作用域区块不带会话目标：那是会话行自己的选择器。
    expect(markup).not.toContain("data-session=");
  });

  it("keeps the member menu collapsed until the project plugins entry is used", () => {
    const markup = renderToStaticMarkup(
      <ZCodeIntlProvider>
        <ProjectCatalogMemberMenu
          disabled={false}
          memberId="m-open"
          onOpen={() => {}}
          sectionTab={openTab}
        />
      </ZCodeIntlProvider>,
    );
    // 未展开时只渲染触发器与两个条目，不发列表请求也不挂载区块。
    expect(count(markup, TID_PROJECT_CATALOG_MEMBER_MENU)).toBe(1);
    expect(markup).not.toContain('data-slot="project.menu"');
  });
});
