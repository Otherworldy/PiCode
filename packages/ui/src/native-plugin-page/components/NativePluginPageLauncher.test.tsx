import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { IServiceAccessor } from "@picode/services";
import type { IPlatformService } from "@picode/shared";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { PlatformProvider } from "@/hooks/usePlatform.js";
import { ServiceProvider } from "@/hooks/useServices.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { NativePluginPageLauncher } from "./NativePluginPageLauncher.js";

const pageService = {
  control: async () => ({ pages: [], status: "listed" as const }),
};

function servicesWith(nativePluginPageService: unknown): IServiceAccessor {
  return { nativePluginPageService } as unknown as IServiceAccessor;
}

function platformWith(resolveNativePluginPageOrigin: unknown): IPlatformService {
  return { resolveNativePluginPageOrigin } as unknown as IPlatformService;
}

function render(options: {
  services?: IServiceAccessor;
  platform?: IPlatformService;
  remoteSessionId?: string;
  workspaceIdentity?: string;
  workspacePath?: string;
}): string {
  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale="en-US">
      <ServiceProvider services={options.services ?? servicesWith(pageService)}>
        <PlatformProvider
          platform={
            options.platform ?? platformWith(async () => "picode-native-page://window-7")
          }
        >
          <TooltipProvider>
            <NativePluginPageLauncher
              remoteSessionId={options.remoteSessionId}
              workspaceIdentity={options.workspaceIdentity}
              workspacePath={options.workspacePath ?? "/work/acme"}
            />
          </TooltipProvider>
        </PlatformProvider>
      </ServiceProvider>
    </ZCodeIntlProvider>,
  );
}

describe("原生插件页面入口", () => {
  it("宿主有页面服务与隔离 origin 时渲染图标按钮", () => {
    const markup = render({});
    expect(markup).toContain('data-testid="native-plugin-page-launcher"');
    expect(markup).toContain('aria-label="Plugin pages"');
    expect(markup).toContain("[app-region:no-drag]");
    // 未打开时不渲染任何视图。
    expect(markup).not.toContain('data-testid="native-plugin-page-view"');
  });

  it("缺少页面服务或隔离 origin 时不渲染半可用入口", () => {
    expect(render({ services: servicesWith(undefined) })).toBe("");
    expect(render({ platform: platformWith(undefined) })).toBe("");
  });

  it("远端工作区不渲染入口：原生页面只支持本地工作区", () => {
    expect(render({ remoteSessionId: "remote-session-1" })).toBe("");
    expect(render({ workspaceIdentity: "remote:ssh:devbox:22:dev:/work/acme" })).toBe("");
    expect(render({ workspacePath: "   " })).toBe("");
  });
});