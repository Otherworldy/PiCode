import { describe, expect, it } from "vitest";
import { pickNativePluginPageFile } from "./filePicker.js";

describe("原生插件页浏览器文件选择框", () => {
  it("没有 DOM 时解析为取消，不抛错也不伪造文件", async () => {
    // Node 测试环境没有 document：SSR 或非浏览器宿主只能得到取消，不会退化成读文件。
    await expect(pickNativePluginPageFile()).resolves.toBeNull();
  });
});
