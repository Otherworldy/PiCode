import {
  zcodeNativePluginPageReadSchema,
  zcodeNativePluginPageSettingsTargetSchema,
  zcodeNativePluginPageTargetSchema,
  type ZCodeNativePluginPageRead,
  type ZCodeNativePluginPageResult,
  type ZCodeNativePluginPageTarget,
} from "@picode/shared";
import type { NativePluginAttachmentFacade } from "@picode/services";
import {
  createNativePluginPageSettings,
  type NativePluginPageSettingsSource,
} from "./nativePluginPageSettings.js";

type Delivery = "desktop" | "mobile";
type Workspace = ZCodeNativePluginPageTarget["workspace"];
type Page = Extract<
  ZCodeNativePluginPageResult,
  { status: "opened" | "openedSection" | "openedSettingsPage" }
>["instance"];
type PageFacade = Pick<
  NativePluginAttachmentFacade,
  "attachmentId" | "requestPage" | "readPageResource"
> &
  Partial<Pick<NativePluginAttachmentFacade, "requestPageSettings">>;

interface Route {
  delivery: Delivery;
  facade: PageFacade;
  workspace: Workspace;
  page: Page;
  kind: "open" | "openSection" | "openSettingsPage";
  settings?: ReturnType<typeof createNativePluginPageSettings>;
}

const MAX_ROUTES = 128;
const MAX_PENDING_OPENS = 8;
const UNAVAILABLE = "Plugin page is not available";
const workspaceKey = (target: Workspace) =>
  target.workspaceIdentity?.trim() || target.workspacePath;

function sameWorkspace(left: Workspace, right: Workspace): boolean {
  return (
    workspaceKey(left) === workspaceKey(right) &&
    left.workspacePath === right.workspacePath &&
    left.remoteSessionId === right.remoteSessionId
  );
}

/** Per-window routing only: the CLI owns instance validity, authority and resource bytes. */
export function createNativePluginPageRoutes() {
  const routes = new Map<string, Route>();
  let pendingOpens = 0;
  return {
    attach(
      delivery: Delivery,
      facade: PageFacade,
      settingsSource?: NativePluginPageSettingsSource,
    ) {
      const owned = new Set<Route>();
      let disposed = false;
      let opening = false;
      function remove(route: Route) {
        owned.delete(route);
        if (routes.get(route.page.instanceId) === route) routes.delete(route.page.instanceId);
        route.settings?.dispose();
      }
      function getOwnedSettings(instanceId: unknown) {
        if (disposed || typeof instanceId !== "string") return undefined;
        const route = routes.get(instanceId);
        return route && owned.has(route) ? route.settings : undefined;
      }
      return {
        async settings(raw: unknown) {
          const target = zcodeNativePluginPageSettingsTargetSchema.safeParse(raw);
          if (!target.success) throw new Error(UNAVAILABLE);
          const settings = getOwnedSettings(target.data.instanceId);
          if (!settings) throw new Error(UNAVAILABLE);
          await settings.request(target.data);
        },
        onHostSettings(instanceId: unknown) {
          const settings = getOwnedSettings(instanceId);
          if (!settings) throw new Error(UNAVAILABLE);
          return settings.event;
        },
        async control(raw: unknown) {
          const target = zcodeNativePluginPageTargetSchema.safeParse(raw);
          if (!target.success || disposed) throw new Error(UNAVAILABLE);
          const operation = target.data;
          if (
            operation.kind === "close" ||
            operation.kind === "invokeSection" ||
            operation.kind === "configureSettingsPage" ||
            operation.kind === "recheckCopyText"
          ) {
            const route = routes.get(operation.instanceId);
            if (!route || !owned.has(route) || !sameWorkspace(route.workspace, operation.workspace))
              throw new Error(UNAVAILABLE);
            const pageRoute = "token" in route.page;
            if (operation.kind === "invokeSection" && pageRoute) throw new Error(UNAVAILABLE);
            if (operation.kind === "configureSettingsPage" && route.kind !== "openSettingsPage") throw new Error(UNAVAILABLE);
            // 复制复核只属于页面实例：区块实例没有 `open` 投影，也没有第二条宣告路径。
            if (operation.kind === "recheckCopyText" && route.kind !== "open") throw new Error(UNAVAILABLE);
            if (operation.kind === "close") remove(route);
            return facade.requestPage(operation);
          }
          if (
            operation.kind === "list" ||
            operation.kind === "listWithNavigation" ||
            operation.kind === "listSections" ||
            operation.kind === "listSettingsPages"
          ) {
            const result = await facade.requestPage(operation);
            if (disposed) throw new Error(UNAVAILABLE);
            return result;
          }
          const pluginId = operation.kind === "openSettingsPage" ? operation.installedPluginId : operation.pluginId;
          const previous = [...owned].find(
            ({ workspace, page, kind }) =>
              kind === operation.kind &&
              sameWorkspace(workspace, operation.workspace) &&
              page.pluginId === pluginId &&
              page.contributionId === operation.contributionId,
          );
          if (
            opening ||
            pendingOpens >= MAX_PENDING_OPENS ||
            (!previous && routes.size + pendingOpens >= MAX_ROUTES)
          )
            throw new Error(UNAVAILABLE);
          opening = true;
          pendingOpens += 1;
          try {
            const result = await facade.requestPage(operation);
            const expected = operation.kind === "openSettingsPage" ? "openedSettingsPage"
              : operation.kind === "openSection" ? "openedSection" : "opened";
            if (disposed || result.status !== expected) throw new Error(UNAVAILABLE);
            const page = result.instance;
            if (operation.kind === "openSettingsPage" &&
                (result.status !== "openedSettingsPage" || result.instance.viewId !== operation.viewId ||
                  page.pluginId !== pluginId || page.contributionId !== operation.contributionId)) {
              throw new Error(UNAVAILABLE);
            }
            // close 回执可能先到，不能重新登记重复 open 返回的同一已关闭实例。
            if (previous?.page.instanceId === page.instanceId && !owned.has(previous)) {
              throw new Error(UNAVAILABLE);
            }
            const existing = routes.get(page.instanceId);
            if (existing) {
              if (!owned.has(existing)) throw new Error(UNAVAILABLE);
              return result;
            }
            if (previous) remove(previous);
            if (routes.size >= MAX_ROUTES) throw new Error(UNAVAILABLE);
            const requestPageSettings = facade.requestPageSettings;
            const route: Route = { delivery, facade, workspace: operation.workspace, page, kind: operation.kind };
            if (operation.kind !== "openSettingsPage" && settingsSource && requestPageSettings) {
              route.settings = createNativePluginPageSettings({
                instanceId: page.instanceId,
                send: (request) => requestPageSettings(operation.workspace, request),
                source: settingsSource,
              });
            }
            routes.set(page.instanceId, route);
            owned.add(route);
            return result;
          } finally {
            opening = false;
            pendingOpens -= 1;
          }
        },
        dispose() {
          disposed = true;
          for (const route of owned) remove(route);
        },
      };
    },
    async read(
      delivery: Delivery,
      generation: number,
      raw: ZCodeNativePluginPageRead,
      attachmentId?: string,
    ) {
      const request = zcodeNativePluginPageReadSchema.safeParse(raw);
      if (!request.success) return undefined;
      const route = routes.get(request.data.instanceId);
      if (
        !route ||
        route.delivery !== delivery ||
        (delivery === "mobile" && route.facade.attachmentId !== attachmentId) ||
        route.page.generation !== generation ||
        !("token" in route.page) ||
        route.page.token !== request.data.token
      )
        return undefined;
      const result = await route.facade.readPageResource(route.workspace, request.data);
      // 关闭或重装替换路由后，旧请求即使拿到响应也不能继续交付。
      return routes.get(request.data.instanceId) === route ? result : undefined;
    },
  };
}
