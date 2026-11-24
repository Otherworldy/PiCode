import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { InstalledPluginDetailNativePluginSections } from "./InstalledPluginDetailNativePluginSections.js";

/**
 * 挂载点断言：已安装插件详情把当前目标插件作为唯一 `installedPluginId` 交给既有区块组件；
 * 没有目标、没有宿主服务或没有工作区时不渲染，也就不会发 `listSections`。
 */
vi.mock("@/NativePluginSections.js", () => ({
  NativePluginSections: (props: {
    installedPluginId?: string;
    slot?: string;
    workspace: { workspacePath: string; workspaceIdentity?: string };
  }) => (
    <p
      data-installed={props.installedPluginId}
      data-slot={props.slot}
      data-workspace={props.workspace.workspacePath}
    />
  ),
}));

const service = { control: vi.fn() } as never;
const workspace = { workspacePath: "D:/work/a", workspaceIdentity: "local-key" };

function render(
  input: Partial<{
    pluginId: string | null;
    service: typeof service | null;
    workspace: typeof workspace | null;
  }> = {},
): string {
  return renderToStaticMarkup(
    <InstalledPluginDetailNativePluginSections
      pluginId={input.pluginId === undefined ? "probe@local" : input.pluginId}
      service={input.service === undefined ? service : input.service}
      workspace={input.workspace === undefined ? workspace : input.workspace}
    />,
  );
}

describe("installed plugin detail native section mount", () => {
  it("passes the viewed installed plugin as the only detail target", () => {
    const markup = render();
    expect(markup).toContain('data-slot="plugins.detail"');
    expect(markup).toContain('data-installed="probe@local"');
    expect(markup).toContain('data-workspace="D:/work/a"');
    // 另一个已安装插件的目标不会被同时传给这份挂载。
    expect(render({ pluginId: "other@local" })).toContain('data-installed="other@local"');
    expect(render({ pluginId: "other@local" })).not.toContain("probe@local");
  });

  it("renders nothing without an installed plugin target", () => {
    expect(render({ pluginId: null })).toBe("");
    expect(render({ pluginId: "   " })).toBe("");
  });

  it("renders nothing without a host service or workspace", () => {
    expect(render({ service: null })).toBe("");
    expect(render({ workspace: null })).toBe("");
  });
});
