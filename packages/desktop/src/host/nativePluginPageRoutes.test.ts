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
    await expect(
      routes.read("desktop", 3, { ...read, token: "B".repeat(43) }),
    ).resolves.toBeUndefined();
    await expect(mobile.control(close)).rejects.toThrow();
    await expect(
      desktop.control({ ...close, workspace: { workspacePath: "/other" } }),
    ).rejects.toThrow();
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
    expect(facade.readPageResource).not.toHaveBeenCalled();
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
    expect(facade.readPageResource).not.toHaveBeenCalled();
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
    expect(requestPageSettings).not.toHaveBeenCalled();
    const event = vi.fn();
    const observer = desktop.onHostSettings(instance.instanceId)(event);
    await desktop.settings(subscribe);
    expect(requestPageSettings).toHaveBeenCalledExactlyOnceWith(workspace, subscribe);
    expect(source.subscribe).toHaveBeenCalledOnce();
    desktop.dispose();
    expect(event).toHaveBeenCalledExactlyOnceWith({ status: "closed" });
    expect(() => desktop.onHostSettings(instance.instanceId)).toThrow();
    observer.dispose();
  });

  it.each(["close", "dispose"] as const)("drops bytes that finish after %s", async (action) => {
    const { routes, facade, desktop } = fixture();
    await desktop.control(open);
    const wait = Promise.withResolvers<typeof resource>();
    facade.readPageResource.mockReturnValueOnce(wait.promise);
    const delivery = routes.read("desktop", 3, read);
    expect(facade.readPageResource).toHaveBeenCalledOnce();
    if (action === "close") await desktop.control(close);
    else desktop.dispose();
    wait.resolve(resource);
    await expect(delivery).resolves.toBeUndefined();
    await expect(routes.read("desktop", 3, read)).resolves.toBeUndefined();
    expect(facade.readPageResource).toHaveBeenCalledOnce();
  });

  it("routes the copy-text recheck only to the window and workspace that opened the page", async () => {
    const { routes, facade, desktop } = fixture();
    const recheck = {
      kind: "recheckCopyText",
      instanceId: instance.instanceId,
      workspace,
    } as const;
    // 没在本窗口打开过：Main 不做预判，直接拒绝。
    await expect(desktop.control(recheck)).rejects.toThrow();
    expect(facade.requestPage).not.toHaveBeenCalled();
    await desktop.control(open);
    // 别的窗口（同一附件）不能替本窗口复核。
    const mobile = routes.attach("mobile", facade);
    await expect(mobile.control(recheck)).rejects.toThrow();
    await expect(
      desktop.control({ ...recheck, workspace: { workspacePath: "/other" } }),
    ).rejects.toThrow();
    await expect(desktop.control(recheck)).resolves.toEqual({
      authorized: true,
      status: "copyTextRecheck",
    });
    expect(facade.requestPage).toHaveBeenLastCalledWith(recheck);
    // 复核不改路由：实例仍可读，也仍是同一条登记。
    await expect(routes.read("desktop", 3, read)).resolves.toEqual(resource);
    await desktop.control(close);
    await expect(desktop.control(recheck)).rejects.toThrow();
  });

  it("refuses the copy-text recheck for a section instance", async () => {
    const { routes, facade } = fixture();
    const section = {
      instanceId: "section-one",
      pluginId: "plugin",
      contributionId: "page",
      title: "Page",
      generation: 3,
      view: { type: "text", text: "hello" },
      actionIds: [],
      allowedActions: [],
      settingsEvents: false,
    };
    const requestPage = vi.fn(async () => ({
      instance: section,
      status: "openedSection" as const,
    }));
    const desktop = routes.attach("desktop", { ...facade, requestPage });
    await desktop.control({
      kind: "openSection",
      workspace,
      pluginId: "plugin",
      contributionId: "page",
    });
    await expect(
      desktop.control({ kind: "recheckCopyText", instanceId: section.instanceId, workspace }),
    ).rejects.toThrow();
    expect(facade.requestPage).not.toHaveBeenCalled();
  });
});
