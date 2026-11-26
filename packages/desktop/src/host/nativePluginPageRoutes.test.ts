import type { PluginHostPreferencesEvent } from "@picode/shared";
import { describe, expect, it, vi } from "vitest";
import { createNativePluginPageRoutes } from "./nativePluginPageRoutes.js";

const workspace = { workspacePath: "/repo" };
const instance = {
  pluginId: "plugin",
  contributionId: "page",
  instanceId: "page-one",
  token: "A".repeat(43),
  generation: 3,
  entry: "ui/index.html",
};
const open = { kind: "open", workspace, pluginId: "plugin", contributionId: "page" } as const;
const close = { kind: "close", workspace, instanceId: instance.instanceId } as const;
const read = {
  kind: "read",
  instanceId: instance.instanceId,
  token: instance.token,
  relativePath: "ui/page.js",
} as const;
const resource = {
  status: "resource",
  contentType: "text/javascript",
  contentLength: 1,
  base64: "eA==",
} as const;

function fixture() {
  const routes = createNativePluginPageRoutes();
  const readPageResource = vi.fn(async () => resource as typeof resource | undefined);
  const facade = {
    attachmentId: "desktop-current",
    requestPage: vi.fn(async (target: { kind: string }) =>
      target.kind === "open"
        ? { status: "opened" as const, instance }
        : target.kind === "recheckCopyText"
          ? { status: "copyTextRecheck" as const, authorized: true }
          : { status: "closed" as const },
    ),
    readPageResource,
  };
  return { routes, facade, desktop: routes.attach("desktop", facade) };
}

describe("native plugin page delivery routes", () => {
  it("forwards only using the signed instance's delivery kind, generation, token and workspace", async () => {
    const { routes, facade, desktop } = fixture();
    const mobile = routes.attach("mobile", facade);
    await desktop.control(open);
    await expect(routes.read("mobile", 3, read)).resolves.toBeUndefined();
    await expect(routes.read("desktop", 2, read)).resolves.toBeUndefined();
    await expect(routes.read("desktop", 3, { ...read, token: "B".repeat(43) })).resolves.toBeUndefined();
    await expect(mobile.control(close)).rejects.toThrow();
    await expect(desktop.control({ ...close, workspace: { workspacePath: "/other" } })).rejects.toThrow();
    expect(facade.readPageResource).not.toHaveBeenCalled();
    await expect(routes.read("desktop", 3, read)).resolves.toEqual(resource);
    expect(facade.readPageResource).toHaveBeenCalledExactlyOnceWith(workspace, read);
  });

  it("checks the current mobile attachment even when the token matches", async () => {
    const { routes, facade } = fixture();
    const mobile = routes.attach("mobile", { ...facade, attachmentId: "paired-current" });
    await mobile.control(open);
    await expect(routes.read("mobile", 3, read)).resolves.toBeUndefined();
    await expect(routes.read("mobile", 3, read, "paired-old")).resolves.toBeUndefined();
    await expect(routes.read("mobile", 3, read, "paired-current")).resolves.toEqual(resource);
  });

  it("does not restore a closed route when a repeated open replies late", async () => {
    const { routes, facade, desktop } = fixture();
    await desktop.control(open);
    const wait = Promise.withResolvers<{ status: "opened"; instance: typeof instance }>();
    facade.requestPage.mockReturnValueOnce(wait.promise);
    const lateOpen = desktop.control(open);
    await desktop.control(close);
    wait.resolve({ status: "opened", instance });
    await expect(lateOpen).rejects.toThrow();
    await expect(routes.read("desktop", 3, read)).resolves.toBeUndefined();
  });

  it("binds the settings service to the attachment that opened the page", async () => {
    const { routes, facade } = fixture();
    const requestPageSettings = vi.fn(async () => ({ status: "subscribed" as const }));
    const source = {
      read: vi.fn(async () => undefined),
      subscribe: vi.fn((_listener: (event: PluginHostPreferencesEvent) => void) => () => {}),
    };
    const desktop = routes.attach("desktop", { ...facade, requestPageSettings }, source);
    const mobile = routes.attach("mobile", { ...facade, requestPageSettings }, source);
    await desktop.control(open);
    const subscribe = { action: "subscribe", instanceId: instance.instanceId } as const;
    expect(() => mobile.onHostSettings(instance.instanceId)).toThrow();
    await expect(mobile.settings(subscribe)).rejects.toThrow();
    const event = vi.fn();
    const observer = desktop.onHostSettings(instance.instanceId)(event);
    await desktop.settings(subscribe);
    expect(requestPageSettings).toHaveBeenCalledExactlyOnceWith(workspace, subscribe);
    desktop.dispose();
    expect(event).toHaveBeenCalledExactlyOnceWith({ status: "closed" });
    observer.dispose();
  });

  it.each(["close", "dispose"] as const)("drops bytes that finish after %s", async (action) => {
    const { routes, facade, desktop } = fixture();
    await desktop.control(open);
    const wait = Promise.withResolvers<typeof resource>();
    facade.readPageResource.mockReturnValueOnce(wait.promise);
    const delivery = routes.read("desktop", 3, read);
    if (action === "close") await desktop.control(close);
    else desktop.dispose();
    wait.resolve(resource);
    await expect(delivery).resolves.toBeUndefined();
  });

  it("routes the copy-text recheck only to the window and workspace that opened the page", async () => {
    const { routes, facade, desktop } = fixture();
    const recheck = { kind: "recheckCopyText", instanceId: instance.instanceId, workspace } as const;
    await expect(desktop.control(recheck)).rejects.toThrow();
    await desktop.control(open);
    await expect(desktop.control(recheck)).resolves.toEqual({ authorized: true, status: "copyTextRecheck" });
    await desktop.control(close);
    await expect(desktop.control(recheck)).rejects.toThrow();
  });

  it("admits a settings save only through the owning settings page route", async () => {
    const { routes, facade, desktop } = fixture();
    type RequestPage = Parameters<typeof routes.attach>[1]["requestPage"];
    const settingsInstance = { ...instance, instanceId: "settings-one", contributionId: "settings", viewId: "settings-view" };
    const requestPage = vi.fn<RequestPage>()
      .mockResolvedValueOnce({ status: "openedSettingsPage", instance: settingsInstance })
      .mockResolvedValueOnce({ status: "saved" })
      .mockResolvedValueOnce({ status: "closed" });
    const mobile = routes.attach("mobile", { ...facade, requestPage });
    const openSettings = {
      kind: "openSettingsPage",
      workspace,
      installedPluginId: instance.pluginId,
      contributionId: settingsInstance.contributionId,
      viewId: settingsInstance.viewId,
    } as const;
    const save = { kind: "configureSettingsPage", workspace, instanceId: settingsInstance.instanceId, scope: "workspace", options: { region: "local" } } as const;
    await desktop.control(open);
    await expect(desktop.control({ ...save, instanceId: instance.instanceId })).rejects.toThrow();
    await expect(mobile.control(openSettings)).resolves.toEqual({ status: "openedSettingsPage", instance: settingsInstance });
    await expect(mobile.control(save)).resolves.toEqual({ status: "saved" });
    await mobile.control({ ...close, instanceId: settingsInstance.instanceId });
    await expect(mobile.control(save)).rejects.toThrow();
  });
});
