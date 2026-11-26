import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { IServiceAccessor } from "@picode/services";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import enUS from "@/i18n/locales/en-US.js";
import {
  PluginGuiDirectoryProvider,
  type PluginGuiContribution,
} from "@/native-plugin-gui/index.js";
import { ServiceProvider } from "@/hooks/useServices.js";
import { TaskActionMenuContent } from "@/TaskActionMenuContent.js";

function StubItem(props: { children?: ReactNode; "data-testid"?: string }) {
  return <button data-testid={props["data-testid"]}>{props.children}</button>;
}

function render(options: {
  disableTaskActions?: boolean;
  contributions?: PluginGuiContribution[];
}) {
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
          <TaskActionMenuContent
            activeSessionId="task-1"
            disableTaskActions={options.disableTaskActions}
            fileManagerLabel="Finder"
            intl={{ formatMessage: ({ id }) => enUS[id] ?? id }}
            isPinned={false}
            Item={StubItem}
            onArchiveTask={() => {}}
            onCopyTaskLogPath={() => {}}
            onCopyTaskPath={() => {}}
            onCopyWorkspacePath={() => {}}
            onMarkTaskAsUnread={() => {}}
            onOpenTaskPathInFileManager={() => {}}
            onStartRenameTask={() => {}}
            onTogglePinTask={() => {}}
            Separator={() => <hr />}
            taskNativeSessionLogFile={{ exists: false, loading: false, path: null }}
            taskSessionFile={{ exists: false, loading: false, path: null }}
          />
        </PluginGuiDirectoryProvider>
      </ServiceProvider>
    </ZCodeIntlProvider>,
  );
}

describe("列表任务行菜单 session.menu 插件挂载", () => {
  it("零插件贡献时不渲染常驻会话插件面板空入口", () => {
    const markup = render({ contributions: [] });
    expect(markup).not.toContain("native-plugin-session-panel-menu-item");
    expect(markup).not.toContain("plugin-action:");
  });

  it("插件贡献 session.menu 时渲染对应动作项，禁用时不渲染", () => {
    const contrib: PluginGuiContribution = {
      pluginId: "picode-process",
      contributionId: "stop-all",
      surfaceId: "stop-all",
      slot: "session.menu",
      container: "action",
      scope: "session",
      renderer: "native",
      title: "Stop background processes",
      actionIds: ["stopAll"],
      hasBackend: true,
      viewId: "v1",
    };
    const enabled = render({ contributions: [contrib] });
    expect(enabled).toContain('data-testid="plugin-action:picode-process/stop-all"');
    expect(enabled).toContain("Stop background processes");

    const disabled = render({ contributions: [contrib], disableTaskActions: true });
    expect(disabled).not.toContain("plugin-action:");
  });
});
