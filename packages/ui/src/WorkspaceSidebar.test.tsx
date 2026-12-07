import type { IBroadcastService, IServiceAccessor } from "@picode/services";
import { TID_SIDEBAR_AUTOMATIONS, TID_TASK_NEW_BUTTON } from "@picode/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { ServiceProvider } from "@/hooks/useServices.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { StoreProvider } from "@/store/StoreProvider.js";
import { TabStoreProvider } from "@/store/TabStoreProvider.js";
import { WorkspaceSidebar } from "./WorkspaceSidebar.js";

vi.mock("@/settings/CodingPlanUpgradeDialogProvider.js", () => ({
  useCodingPlanUpgradeDialog: () => ({ openCodingPlanUpgrade: vi.fn() }),
}));
vi.mock("@/hooks/usePlatform.js", () => ({ usePlatform: () => ({}) }));
vi.mock("@/v4/taskListMembershipVersion.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/v4/taskListMembershipVersion.js")>()),
  useTaskListMembershipVersion: () => 0,
}));

const broadcastService: IBroadcastService = {
  send: vi.fn(),
  acquireClaim: vi.fn(),
  commitClaim: vi.fn(),
  releaseClaim: vi.fn(),
  tryClaim: vi.fn(),
  onMessage: () => ({ dispose: vi.fn() }),
};
const services = { broadcastService } as IServiceAccessor;
beforeEach(() => {
  vi.stubGlobal("document", { documentElement: { classList: { toggle: vi.fn() } } });
});
afterEach(() => vi.unstubAllGlobals());

it.each([true, false])("renders workspace navigation without To-Dos (desktop: %s)", (isDesktop) => {
  const html = renderToStaticMarkup(
    <ServiceProvider services={services}>
      <ZCodeIntlProvider initialLocale="en-US">
        <StoreProvider broadcastService={broadcastService}>
          <TabStoreProvider>
            <TooltipProvider>
              <WorkspaceSidebar
                workspacePath="/workspace"
                onSelectTask={vi.fn()}
                onStartDraftInWorkspace={vi.fn()}
                onCreateTask={vi.fn()}
                onCreateConversationTask={vi.fn()}
                onOpenFolderFromWorkspaceMenu={vi.fn()}
                theme="light"
                onConnectRemote={vi.fn()}
                onSelectRemoteProject={vi.fn()}
                onCancelRemoteProject={vi.fn()}
                onReconnectRemoteWorkspace={vi.fn()}
                reconnectingRemoteWorkspaceKeys={[]}
                remoteWorkspaceErrorByWorkspaceKey={{}}
                onOpenCommandCenter={vi.fn()}
                onOpenAutomations={vi.fn()}
                onOpenPluginStore={vi.fn()}
                isDesktop={isDesktop}
              />
            </TooltipProvider>
          </TabStoreProvider>
        </StoreProvider>
      </ZCodeIntlProvider>
    </ServiceProvider>,
  );

  expect(html).toContain(`data-testid="${TID_TASK_NEW_BUTTON}"`);
  expect(html).toContain(`data-testid="${TID_SIDEBAR_AUTOMATIONS}"`);
  expect(html).toContain('data-testid="sidebar-plugin-marketplace"');
  expect(html).not.toContain("To-Dos");
});
