import { describe, expect, it } from "vitest";
import enUS from "@/i18n/locales/en-US.js";
import zhCN from "@/i18n/locales/zh-CN.js";
import { uiCapabilityDescriptionId, uiCapabilityLabelId } from "./pluginCapabilityKind.js";

/**
 * 执行授权（`session.panel.run`）的文案。
 *
 * 安装确认与插件详情共用同一组 id（`uiCapabilityLabelId` / `uiCapabilityDescriptionId`），
 * 所以名称和描述必须自己说清「以当前 OS 用户运行已安装的 Node 代码」，不能只说「运行面板」；
 * 展示授权（`session.panel.view`）的文案保持只描述展示，不因此变成执行承诺。
 */
const RUN = "session.panel.run";
const VIEW = "session.panel.view";

const LOCALES = [
  {
    messages: enUS as Record<string, string>,
    name: "en-US",
    osUser: "current OS user",
    runCode: "installed Node code",
  },
  {
    messages: zhCN as Record<string, string>,
    name: "zh-CN",
    osUser: "当前 OS 用户",
    runCode: "已安装的 Node 代码",
  },
];

describe("plugin ui capability labels", () => {
  it("labels the run grant in every locale", () => {
    for (const locale of LOCALES) {
      const labelId = uiCapabilityLabelId(RUN);
      const descriptionId = uiCapabilityDescriptionId(RUN);
      const label = locale.messages[labelId] ?? "";
      const description = locale.messages[descriptionId] ?? "";
      // 缺 key 时 IntlProvider 会回落成 id 本身：断言不是 id，避免静默缺翻译。
      expect(label, `${locale.name} ${labelId}`).not.toBe("");
      expect(label).not.toBe(labelId);
      expect(description, `${locale.name} ${descriptionId}`).not.toBe("");
      expect(description).not.toBe(descriptionId);
    }
  });

  it("says the grant runs installed Node code as the current OS user", () => {
    for (const locale of LOCALES) {
      const description = locale.messages[uiCapabilityDescriptionId(RUN)] ?? "";
      expect(description, locale.name).toContain(locale.runCode);
      expect(description, locale.name).toContain(locale.osUser);
    }
  });

  it("keeps the display grant free of execution wording", () => {
    for (const locale of LOCALES) {
      const runLabelId = uiCapabilityLabelId(RUN);
      const runDescriptionId = uiCapabilityDescriptionId(RUN);
      // 两个能力各有独立 key：执行授权的文案不能顺带扩大展示授权的承诺。
      expect(runLabelId).not.toBe(uiCapabilityLabelId(VIEW));
      expect(runDescriptionId).not.toBe(uiCapabilityDescriptionId(VIEW));
      const viewDescription = locale.messages[uiCapabilityDescriptionId(VIEW)] ?? "";
      expect(viewDescription).not.toContain("Node");
      expect(viewDescription).not.toContain(locale.osUser);
    }
  });

  it("provides non-empty localized labels and descriptions for layered config, scoped file write, and model capabilities", () => {
    const newCaps = [
      "plugin.config.read",
      "plugin.config.write",
      "workspace.files.write",
      "app.models.read",
      "app.models.complete",
    ];
    for (const locale of LOCALES) {
      expect(locale.messages["settings.plugins.uiCapability.pathPrefixes"]).toContain("{paths}");
      for (const capId of newCaps) {
        const labelId = uiCapabilityLabelId(capId);
        const descId = uiCapabilityDescriptionId(capId);
        expect(locale.messages[labelId], `${locale.name} ${labelId}`).toBeTruthy();
        expect(locale.messages[descId], `${locale.name} ${descId}`).toBeTruthy();
      }
    }
  });
});
