import { describe, expect, it } from "vitest";
import type {
  NativePluginPageAsset,
  NativePluginPageAssetPort,
  NativePluginPageBinding,
} from "../contract.js";
import {
  createNativePluginPageAssetBridge,
  normalizeNativePluginPageAssetPath,
} from "./assetBridge.js";

const binding: NativePluginPageBinding = {
  contributionId: "board",
  installGeneration: 2,
  instanceId: "pg-1",
  pluginId: "acme.tools",
  scopeKey: "/work/acme",
};

const bytes = new TextEncoder().encode("body{margin:0}");

function createPort(
  handler: (
    request: Parameters<NativePluginPageAssetPort["readAsset"]>[0],
  ) => Promise<NativePluginPageAsset | null>,
) {
  const calls: Parameters<NativePluginPageAssetPort["readAsset"]>[0][] = [];
  const port: NativePluginPageAssetPort = {
    readAsset(request) {
      calls.push(request);
      return handler(request);
    },
  };
  return { calls, port };
}

const okPort = () =>
  createPort(async (request) => ({
    bytes,
    contentType: request.contentType,
    path: request.path,
  }));

describe("native plugin page asset path", () => {
  it("接受插件根内相对路径并给出登记的类型", () => {
    expect(normalizeNativePluginPageAssetPath("index.html")).toEqual({
      contentType: "text/html; charset=utf-8",
      path: "index.html",
    });
    expect(normalizeNativePluginPageAssetPath("assets/Page.CSS")).toEqual({
      contentType: "text/css; charset=utf-8",
      path: "assets/Page.CSS",
    });
  });

  it("拒绝越界与可藏匿穿越的写法", () => {
    for (const path of [
      "../secret.js",
      "a/../../b.js",
      "a/./b.js",
      "/etc/passwd.html",
      "a//b.js",
      "C:/page.html",
      "a\\b.js",
      "%2e%2e/x.js",
      "a/b.js?x=1",
      "a/b.js#frag",
      "a/b.js:1",
      " page.html",
      "page.html ",
      "",
      "x".repeat(600),
      "a/\u0000b.html",
    ]) {
      expect(normalizeNativePluginPageAssetPath(path)).toEqual({ error: "invalid-path" });
    }
    expect(normalizeNativePluginPageAssetPath(42)).toEqual({ error: "invalid-path" });
  });

  it("拒绝未登记的类型与没有扩展名的路径", () => {
    for (const path of ["tool.exe", "noext", "app.jsx", "a/.hidden"]) {
      expect(normalizeNativePluginPageAssetPath(path)).toEqual({ error: "unsupported-type" });
    }
  });
});

describe("native plugin page asset bridge", () => {
  it("把归一后的路径、类型与实例绑定交给注入端口", async () => {
    const { calls, port } = okPort();
    const bridge = createNativePluginPageAssetBridge({ binding, port });
    const result = await bridge.read("assets/page.css");
    expect(result).toEqual({
      asset: { bytes, contentType: "text/css; charset=utf-8", path: "assets/page.css" },
      status: "ok",
    });
    expect(calls).toEqual([
      { binding, contentType: "text/css; charset=utf-8", path: "assets/page.css" },
    ]);
  });

  it("越界路径与未登记类型在到达端口前就被拒绝", async () => {
    const { calls, port } = okPort();
    const bridge = createNativePluginPageAssetBridge({ binding, port });
    expect(await bridge.read("../other-plugin/secret.js")).toEqual({
      code: "invalid-path",
      status: "error",
    });
    expect(await bridge.read("tool.exe")).toEqual({ code: "unsupported-type", status: "error" });
    expect(calls).toEqual([]);
  });

  it("跨插件访问由端口按绑定拒绝，桥只给出统一不可用", async () => {
    const { port } = createPort(async (request) =>
      request.binding.pluginId === "acme.tools" && request.path === "index.html"
        ? { bytes, contentType: request.contentType, path: request.path }
        : null,
    );
    const bridge = createNativePluginPageAssetBridge({ binding, port });
    expect((await bridge.read("index.html")).status).toBe("ok");
    const foreign = createNativePluginPageAssetBridge({
      binding: { ...binding, pluginId: "other.plugin" },
      port,
    });
    expect(await foreign.read("index.html")).toEqual({ code: "unavailable", status: "error" });
  });

  it("端口返回 null、抛错或返回不符的资源都只得到 unavailable", async () => {
    for (const handler of [
      async () => null,
      async () => {
        throw new Error("install generation expired");
      },
      async (request: { contentType: string }) => ({
        bytes,
        contentType: request.contentType,
        path: "other.html",
      }),
      async () => ({ bytes, contentType: "image/png", path: "index.html" }),
      async () => ({ bytes: "not-bytes", contentType: "text/html", path: "index.html" }),
    ]) {
      const { port } = createPort(handler as Parameters<typeof createPort>[0]);
      const bridge = createNativePluginPageAssetBridge({ binding, port });
      expect(await bridge.read("index.html")).toEqual({ code: "unavailable", status: "error" });
    }
  });

  it("单份资源超上限返回 too-large，不交付部分字节", async () => {
    const { port } = okPort();
    const bridge = createNativePluginPageAssetBridge({
      binding,
      limits: { maxAssetBytes: 4 },
      port,
    });
    expect(await bridge.read("index.html")).toEqual({ code: "too-large", status: "error" });
  });

  it("实例累计字节与请求次数都有上限，失败请求也计数", async () => {
    const { calls, port } = okPort();
    const bridge = createNativePluginPageAssetBridge({
      binding,
      limits: { maxInstanceBytes: 30, maxRequests: 3 },
      port,
    });
    expect((await bridge.read("a.css")).status).toBe("ok");
    expect((await bridge.read("b.css")).status).toBe("ok");
    // 第三次仍会到端口：字节额度只有拿到实际长度才能判定，交付前再拒绝。
    expect(await bridge.read("c.css")).toEqual({ code: "budget-exceeded", status: "error" });
    expect(calls).toHaveLength(3);

    const counting = createNativePluginPageAssetBridge({
      binding,
      limits: { maxRequests: 2 },
      port: okPort().port,
    });
    expect(await counting.read("../x.js")).toEqual({ code: "invalid-path", status: "error" });
    expect((await counting.read("a.css")).status).toBe("ok");
    expect((await counting.read("b.css")).status).toBe("ok");
    expect(await counting.read("c.css")).toEqual({ code: "budget-exceeded", status: "error" });
  });
});
