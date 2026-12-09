import {
  zcodeNativePluginPageReadPreviewSchema,
  zcodeNativePluginPageReadSchema,
  zcodeNativePluginPageSettingsTargetSchema,
  zcodeNativePluginPageTargetSchema,
  type ZCodeNativePluginPageRead,
  type ZCodeNativePluginPageReadPreview,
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
  { status: "opened" | "openedSettingsPage" }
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
  kind: "open" | "openSettingsPage";
  sessionId?: string;
  interactionId?:string;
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
      const openingSessions = new Set<string | undefined>();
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
            operation.kind === "close" || operation.kind==="interactionPage" || operation.kind === "pageResource" || operation.kind === "decisionReview" ||
            operation.kind === "queryApi" ||
            operation.kind === "configureSettingsPage" ||
            operation.kind === "recheckCopyText" ||
            operation.kind === "registerUntrustedHtmlPreview"
          ) {
            const route = routes.get(operation.instanceId);
            if (!route || !owned.has(route) || !sameWorkspace(route.workspace, operation.workspace)) {
              throw new Error(UNAVAILABLE);
            }
            if (operation.kind === "configureSettingsPage" && route.kind !== "openSettingsPage") {
              throw new Error(UNAVAILABLE);
            }
            if (
              (operation.kind==="interactionPage" || operation.kind === "pageResource" || operation.kind === "decisionReview" || operation.kind === "recheckCopyText" ||
                operation.kind === "queryApi" ||
                operation.kind === "registerUntrustedHtmlPreview") &&
              route.kind !== "open"
            ) {
              throw new Error(UNAVAILABLE);
            }
            if (operation.kind === "close") remove(route);
            const result = await facade.requestPage(operation);
            if(operation.kind==="interactionPage" && (disposed || !owned.has(route) || routes.get(route.page.instanceId)!==route))return {status:"interactionPage" as const,reply:{kind:"unavailable" as const,code:"stale_binding"}};
            if(operation.kind==="pageResource" && (disposed || !owned.has(route) || routes.get(route.page.instanceId)!==route))return {status:"pageResource" as const,reply:{kind:"stale" as const}};
            if(operation.kind==="decisionReview" && (disposed || !owned.has(route) || routes.get(route.page.instanceId)!==route))return {status:"decisionReview" as const,reply:{kind:"unavailable" as const}};
            if (operation.kind === "queryApi" && (disposed || !owned.has(route) || routes.get(route.page.instanceId) !== route)) {
              return { status: "apiAvailability" as const, availability: { status: "stale_binding" as const } };
            }
            return result;
          }
          if (operation.kind === "list" || operation.kind === "listSettingsPages") {
            const result = await facade.requestPage(operation);
            if (disposed) throw new Error(UNAVAILABLE);
            return result;
          }
          const pluginId =
            operation.kind === "openSettingsPage" ? operation.installedPluginId : operation.pluginId;
          const sessionId = operation.kind === "open" ? operation.sessionId : undefined;
          const interactionId=operation.kind==="open"?operation.interactionId:undefined;
          const openingKey=interactionId?JSON.stringify([sessionId,interactionId]):sessionId;
          const previous = [...owned].find(
            ({ workspace, page, kind, sessionId: routeSession,interactionId:ri }) =>
              kind === operation.kind && sessionId === routeSession && interactionId===ri &&
              sameWorkspace(workspace, operation.workspace) &&
              page.pluginId === pluginId &&
              page.contributionId === operation.contributionId,
          );
          if (
            openingSessions.has(openingKey) ||
            pendingOpens >= MAX_PENDING_OPENS ||
            (!previous && routes.size + pendingOpens >= MAX_ROUTES)
          ) {
            throw new Error(UNAVAILABLE);
          }
          openingSessions.add(openingKey);
          pendingOpens += 1;
          try {
            const result = await facade.requestPage(operation);
            const expected = operation.kind === "openSettingsPage" ? "openedSettingsPage" : "opened";
            if (disposed || result.status !== expected) throw new Error(UNAVAILABLE);
            const page = result.instance;
            if (
              operation.kind === "openSettingsPage" &&
              (result.status !== "openedSettingsPage" ||
                result.instance.viewId !== operation.viewId ||
                page.pluginId !== pluginId ||
                page.contributionId !== operation.contributionId)
            ) {
              throw new Error(UNAVAILABLE);
            }
            if (previous?.page.instanceId === page.instanceId && !owned.has(previous)) {
              throw new Error(UNAVAILABLE);
            }
            const existing = routes.get(page.instanceId);
            if (existing) {
              if (
                !owned.has(existing) ||
                existing.kind !== operation.kind ||
                existing.sessionId !== sessionId || existing.interactionId!==interactionId ||
                !sameWorkspace(existing.workspace, operation.workspace)
              ) {
                throw new Error(UNAVAILABLE);
              }
              // 同实例重开时可能因能力授权变更携带新的 previewBridgeToken，需同步刷新 route.page。
              existing.page = page;
              return result;
            }
            if (previous) remove(previous);
            if (routes.size >= MAX_ROUTES) throw new Error(UNAVAILABLE);
            const requestPageSettings = facade.requestPageSettings;
            const route: Route = {
              delivery,
              facade,
              workspace: operation.workspace,
              page,
              kind: operation.kind,...(interactionId?{interactionId}:{}),
              ...(sessionId ? { sessionId } : {}),
            };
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
            openingSessions.delete(openingKey);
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
      raw: ZCodeNativePluginPageRead | ZCodeNativePluginPageReadPreview,
      attachmentId?: string,
    ) {
      if (raw && typeof raw === "object" && raw.kind === "readPreview") {
        const preview = zcodeNativePluginPageReadPreviewSchema.safeParse(raw);
        if (!preview.success) return undefined;
        const route = routes.get(preview.data.instanceId);
        if (
          !route ||
          route.kind !== "open" ||
          route.delivery !== delivery ||
          (delivery === "mobile" && route.facade.attachmentId !== attachmentId) ||
          route.page.generation !== generation
        ) {
          return preview.data.asset === "doc" ? ({ status: "previewGone" } as const) : undefined;
        }
        if (
          preview.data.asset === "bridge" &&
          (!route.page.previewBridgeToken || route.page.previewBridgeToken !== preview.data.token)
        ) {
          return undefined;
        }
        const result = await route.facade.readPageResource(route.workspace, preview.data);
        if (routes.get(preview.data.instanceId) !== route) {
          return preview.data.asset === "doc" ? ({ status: "previewGone" } as const) : undefined;
        }
        return result;
      }
      const request = zcodeNativePluginPageReadSchema.safeParse(raw);
      if (!request.success) return undefined;
      const route = routes.get(request.data.instanceId);
      if (
        !route ||
        route.delivery !== delivery ||
        (delivery === "mobile" && route.facade.attachmentId !== attachmentId) ||
        route.page.generation !== generation ||
        route.page.token !== request.data.token
      ) {
        return undefined;
      }
      const result = await route.facade.readPageResource(route.workspace, request.data);
      return routes.get(request.data.instanceId) === route && result?.status === "resource"
        ? result
        : undefined;
    },
  };
}
