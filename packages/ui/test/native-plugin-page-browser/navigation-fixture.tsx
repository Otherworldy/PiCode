import type { IServiceAccessor } from "@picode/services";
import type { IPlatformService, ZCodeNativePluginPageTarget } from "@picode/shared";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { PlatformProvider } from "@/hooks/usePlatform.js";
import { ServiceProvider } from "@/hooks/useServices.js";
import {
  NativePluginPageLauncher,
  type NativePluginPageNavigationEntry,
} from "@/native-plugin-page/index.js";

const page = {
  pluginId: "acme.release-tools",
  contributionId: "release-board",
  title: "Release board",
};
const entry = { pluginId: page.pluginId, pageContributionId: page.contributionId };
const navigationEntries: NativePluginPageNavigationEntry[] = [
  { ...entry, slot: "app.navigation", contributionId: "app-entry", title: "App releases" },
  {
    ...entry,
    slot: "workspace.navigation",
    contributionId: "workspace-entry",
    title: "Workspace releases",
  },
  {
    ...entry,
    slot: "app.navigation",
    contributionId: "unlisted",
    pluginId: "other-plugin",
    title: "Hidden",
  },
];
const calls: ZCodeNativePluginPageTarget[] = [];
Object.assign(window, { navigationCalls: calls });

const service: NonNullable<IServiceAccessor["nativePluginPageService"]> = {
  async control(target) {
    calls.push(target);
    const mode = new URLSearchParams(window.location.search).get("navigation");
    if (target.kind === "listWithNavigation") {
      if (mode === "legacy") throw new Error("Unknown page operation");
      if (mode === "legacy-reply") return { status: "listed", pages: [page] };
      return { status: "listedWithNavigation", pages: [page], navigationEntries };
    }
    if (target.kind === "list") return { status: "listed", pages: [page] };
    if (target.kind === "open") {
      return {
        status: "opened",
        instance: {
          pluginId: page.pluginId,
          contributionId: page.contributionId,
          entry: "index.html",
          generation: 2,
          instanceId: "pg-e2e-1",
          token: "a".repeat(43),
        },
      };
    }
    if (target.kind === "close") return { status: "closed" };
    throw new Error(`Unexpected control: ${target.kind}`);
  },
};

const services = { nativePluginPageService: service } as IServiceAccessor;

export function NavigationFixture({ frameOrigin }: { frameOrigin: string }) {
  const platform = { resolveNativePluginPageOrigin: async () => frameOrigin } as IPlatformService;
  return (
    <ServiceProvider services={services}>
      <PlatformProvider platform={platform}>
        <TooltipProvider>
          <NativePluginPageLauncher workspacePath="/work/acme" />
        </TooltipProvider>
      </PlatformProvider>
    </ServiceProvider>
  );
}
