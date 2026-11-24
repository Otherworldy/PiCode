import { z } from "zod";
import { describe, expect, it } from "vitest";
import { NATIVE_PLUGIN_PROJECTS_LIMITS } from "../plugin-projects.js";
import {
  zcodeNativePluginPageSettingsParamsSchema,
  zcodeNativePluginPageSettingsResultSchema,
  zcodeNativePluginPageSettingsTargetSchema,
  zcodeNativePluginPageControlResultSchema,
  zcodeNativePluginPageParamsSchema,
  zcodeNativePluginPageTargetSchema,
  ZCODE_NATIVE_PLUGIN_PAGE_CONTROL_STATUS,
} from "./native-plugin-page.js";

const target = { instanceId: "page-1" };
const privateTarget = {
  ...target,
  connectionAttachmentId: "attachment-1",
  connectionGeneration: 2,
  workspace: { workspacePath: "/fixture" },
};
const event = {
  contractVersion: 1,
  revision: 7,
  changed: ["appearance.theme"],
  values: {
    "appearance.theme": "dark",
    "appearance.locale": "system",
    "notifications.task.enabled": true,
    "notifications.task.soundEnabled": false,
  },
};

const accepts = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

describe("native plugin page navigation transport", () => {
  it("opts in through a separate strict operation and reply", () => {
    const page = { pluginId: "test@local", contributionId: "board", title: "Board" };
    const listing = z.strictObject({
      status: z.literal("listed"),
      pages: z.array(z.strictObject({
        pluginId: z.string(), contributionId: z.string(), title: z.string(),
      })),
    });
    const legacy = { status: "listed", pages: [page] };
    const entry = {
      slot: "app.navigation",
      pluginId: page.pluginId,
      contributionId: "menu",
      pageContributionId: page.contributionId,
      title: "Go to board",
    };
    const reply = { ...legacy, status: "listedWithNavigation", navigationEntries: [entry] };
    const target = { kind: "listWithNavigation", workspace: privateTarget.workspace };
    expect(accepts(zcodeNativePluginPageTargetSchema, target)).toBe(true);
    expect(accepts(zcodeNativePluginPageTargetSchema, { ...target, pluginId: page.pluginId })).toBe(false);
    expect(accepts(zcodeNativePluginPageParamsSchema, {
      ...target,
      connectionAttachmentId: privateTarget.connectionAttachmentId,
      connectionGeneration: privateTarget.connectionGeneration,
    })).toBe(true);
    expect(ZCODE_NATIVE_PLUGIN_PAGE_CONTROL_STATUS.listWithNavigation).toBe(reply.status);
    expect(accepts(listing, legacy)).toBe(true);
    expect(accepts(listing, reply)).toBe(false);
    const schema = zcodeNativePluginPageControlResultSchema;
    expect(accepts(schema, legacy)).toBe(true);
    expect(accepts(schema, { ...reply, status: "listed" })).toBe(false);
    expect(accepts(schema, reply)).toBe(true);
    expect(accepts(schema, { ...reply, navigationEntries: [{ ...entry, view: {} }] })).toBe(false);
    expect(accepts(schema, { ...reply, navigationEntries: [{ ...entry, slot: "app.page" }] })).toBe(false);
    expect(accepts(schema, { ...reply, navigationEntries: Array(33).fill(entry) })).toBe(false);
  });
});

describe("native plugin page settings transport", () => {
  it("keeps native section discovery and handles separate from page resources", () => {
    const section = { pluginId: "test@local", contributionId: "example", title: "Example" };
    const workspace = { workspacePath: "/fixture" };
    const open = {
      kind: "openSection",
      workspace,
      pluginId: section.pluginId,
      contributionId: section.contributionId,
    };
    expect(accepts(zcodeNativePluginPageTargetSchema, open)).toBe(true);
    expect(
      accepts(zcodeNativePluginPageTargetSchema, { ...open, hostPreferencesWrite: true }),
    ).toBe(false);
    expect(
      accepts(zcodeNativePluginPageParamsSchema, {
        ...open,
        connectionAttachmentId: "host",
        connectionGeneration: 1,
        hostPreferencesWrite: true,
      }),
    ).toBe(true);
    expect(accepts(zcodeNativePluginPageTargetSchema, { ...open, token: "a".repeat(43) })).toBe(
      false,
    );
    const instance = {
      ...section,
      instanceId: "section-1",
      generation: 1,
      view: { type: "text", text: "Example" },
      actionIds: [],
      allowedActions: [],
      settingsEvents: true,
    };
    expect(
      accepts(zcodeNativePluginPageControlResultSchema, { status: "openedSection", instance }),
    ).toBe(true);
    expect(
      accepts(zcodeNativePluginPageControlResultSchema, {
        status: "openedSection",
        instance: { ...instance, entry: "ui/index.html" },
      }),
    ).toBe(false);
    // 额度用尽只多一个可选续期信号，不接受把它降级成 false 或其它值。
    expect(
      accepts(zcodeNativePluginPageControlResultSchema, {
        status: "openedSection",
        instance: { ...instance, renewRequired: true },
      }),
    ).toBe(true);
    expect(
      accepts(zcodeNativePluginPageControlResultSchema, {
        status: "openedSection",
        instance: { ...instance, renewRequired: false },
      }),
    ).toBe(false);
    expect(
      accepts(zcodeNativePluginPageControlResultSchema, { status: "sectionAction", outcome: "ok" }),
    ).toBe(true);
    expect(
      accepts(zcodeNativePluginPageControlResultSchema, {
        status: "sectionAction",
        outcome: "ok",
        renewRequired: true,
      }),
    ).toBe(true);
    expect(
      accepts(zcodeNativePluginPageControlResultSchema, {
        status: "sectionAction",
        outcome: "rejected",
        renewRequired: 1,
      }),
    ).toBe(false);
    // 会话行直接写的有界回执：`unknown` 表示已派发、终态未确认；没有「重放」位。
    expect(
      accepts(zcodeNativePluginPageControlResultSchema, {
        status: "sectionAction",
        outcome: "ok",
        receipt: { status: "ok" },
      }),
    ).toBe(true);
    expect(
      accepts(zcodeNativePluginPageControlResultSchema, {
        status: "sectionAction",
        outcome: "ok",
        receipt: { status: "stale" },
      }),
    ).toBe(true);
    expect(
      accepts(zcodeNativePluginPageControlResultSchema, {
        status: "sectionAction",
        outcome: "error",
        receipt: { status: "unknown" },
      }),
    ).toBe(true);
    expect(
      accepts(zcodeNativePluginPageControlResultSchema, {
        status: "sectionAction",
        outcome: "ok",
        receipt: { replayed: false, status: "ok" },
      }),
    ).toBe(false);
    expect(
      accepts(zcodeNativePluginPageControlResultSchema, {
        status: "sectionAction",
        outcome: "ok",
        receipt: { status: "saved" },
      }),
    ).toBe(false);
  });

  it("keeps renderer requests separate from private attachment and settings fields", () => {
    const schema = zcodeNativePluginPageSettingsTargetSchema;
    expect(accepts(schema, { ...target, action: "subscribe" })).toBe(true);
    expect(accepts(schema, { ...target, action: "release" })).toBe(true);
    expect(accepts(schema, { ...target, action: "ack", sequence: 1 })).toBe(true);
    expect(accepts(schema, { ...privateTarget, action: "subscribe" })).toBe(false);
    expect(accepts(schema, { ...target, action: "offer", event })).toBe(false);
  });

  it("binds workspace section discovery to a named slot and keeps settings plugin filtering", () => {
    const workspace = { workspacePath: "/fixture" };
    const list = { kind: "listSections", workspace };
    const slot = "workspace.git.actions";
    expect(accepts(zcodeNativePluginPageTargetSchema, { ...list, slot })).toBe(true);
    expect(accepts(zcodeNativePluginPageTargetSchema, list)).toBe(false);
    expect(
      accepts(zcodeNativePluginPageTargetSchema, { ...list, pluginId: "probe@local", slot }),
    ).toBe(false);
    expect(accepts(zcodeNativePluginPageTargetSchema, { ...list, slot: "session.panel" })).toBe(
      false,
    );
    expect(
      accepts(zcodeNativePluginPageParamsSchema, {
        ...list,
        slot,
        connectionAttachmentId: "host",
        connectionGeneration: 1,
      }),
    ).toBe(true);
  });

  it("admits a selected session only on a session row section open", () => {
    const workspace = { workspacePath: "/fixture" };
    const open = {
      kind: "openSection",
      workspace,
      pluginId: "probe@local",
      contributionId: "session-list",
      slot: "session.row",
    };
    const connection = { connectionAttachmentId: "host", connectionGeneration: 1 };
    // 旧客户端不带 sessionId 仍然有效；带上时只允许 session.row。
    expect(accepts(zcodeNativePluginPageTargetSchema, open)).toBe(true);
    expect(accepts(zcodeNativePluginPageTargetSchema, { ...open, sessionId: "session-1" })).toBe(
      true,
    );
    expect(accepts(zcodeNativePluginPageTargetSchema, { ...open, sessionId: "" })).toBe(false);
    expect(
      accepts(zcodeNativePluginPageTargetSchema, { ...open, sessionId: "s".repeat(201) }),
    ).toBe(false);
    for (const slot of [
      "project.row",
      "workspace.git.actions",
      "workspace.files.actions",
    ] as const) {
      expect(
        accepts(zcodeNativePluginPageTargetSchema, { ...open, slot, sessionId: "session-1" }),
      ).toBe(false);
    }
    // 没有槽位（设置区块）或其它操作都不能携带目标。
    expect(
      accepts(zcodeNativePluginPageTargetSchema, {
        ...open,
        slot: undefined,
        sessionId: "session-1",
      }),
    ).toBe(false);
    expect(
      accepts(zcodeNativePluginPageTargetSchema, {
        kind: "open",
        workspace,
        pluginId: "probe@local",
        contributionId: "page",
        sessionId: "session-1",
      }),
    ).toBe(false);
    expect(
      accepts(zcodeNativePluginPageTargetSchema, {
        kind: "invokeSection",
        workspace,
        instanceId: "section-1",
        actionId: "read",
        commandId: "a".repeat(32),
        sessionId: "session-1",
      }),
    ).toBe(false);
    // 私有帧仍只在这一种打开上接受它：会话目标是选择器，不是可以转发的动作字段。
    expect(
      accepts(zcodeNativePluginPageParamsSchema, {
        ...open,
        ...connection,
        sessionId: "session-1",
      }),
    ).toBe(true);
    expect(
      accepts(zcodeNativePluginPageParamsSchema, {
        ...open,
        ...connection,
        slot: "workspace.git.actions",
        sessionId: "session-1",
      }),
    ).toBe(false);
    expect(
      accepts(zcodeNativePluginPageParamsSchema, {
        ...open,
        ...connection,
        hostPreferencesWrite: true,
        sessionId: "session-1",
        slot: undefined,
      }),
    ).toBe(false);
  });

  it("admits a selected project member only on a project menu section open", () => {
    const workspace = { workspacePath: "/fixture" };
    const open = {
      kind: "openSection",
      workspace,
      pluginId: "probe@local",
      contributionId: "project-menu",
      slot: "project.menu",
    };
    const connection = { connectionAttachmentId: "host", connectionGeneration: 1 };
    // 旧客户端不带成员选择器仍然有效；带上时只允许 project.menu。
    expect(accepts(zcodeNativePluginPageTargetSchema, open)).toBe(true);
    expect(accepts(zcodeNativePluginPageTargetSchema, { ...open, memberId: "member-alpha" })).toBe(
      true,
    );
    expect(
      accepts(zcodeNativePluginPageTargetSchema, { ...open, memberId: " member-alpha " }),
    ).toBe(true);
    // 空白值不是空字符串就能通过：选择器必须有实际内容。
    for (const memberId of ["", " ", "\t\n"]) {
      expect(accepts(zcodeNativePluginPageTargetSchema, { ...open, memberId })).toBe(false);
    }
    // 上限与目录投影的成员 id 同一口径。
    const max = NATIVE_PLUGIN_PROJECTS_LIMITS.maxMemberIdChars;
    expect(accepts(zcodeNativePluginPageTargetSchema, { ...open, memberId: "m".repeat(max) })).toBe(
      true,
    );
    expect(
      accepts(zcodeNativePluginPageTargetSchema, { ...open, memberId: "m".repeat(max + 1) }),
    ).toBe(false);
    // 别的槽位、设置区块、独立页面、列举、关闭与动作都不能携带目标。
    for (const slot of [
      "project.row",
      "session.row",
      "workspace.git.actions",
      "workspace.files.actions",
    ] as const) {
      expect(
        accepts(zcodeNativePluginPageTargetSchema, { ...open, slot, memberId: "member-alpha" }),
      ).toBe(false);
    }
    expect(
      accepts(zcodeNativePluginPageTargetSchema, {
        ...open,
        slot: undefined,
        memberId: "member-alpha",
      }),
    ).toBe(false);
    expect(
      accepts(zcodeNativePluginPageTargetSchema, {
        kind: "open",
        workspace,
        pluginId: "probe@local",
        contributionId: "project-menu",
        memberId: "member-alpha",
      }),
    ).toBe(false);
    expect(
      accepts(zcodeNativePluginPageTargetSchema, {
        kind: "listSections",
        workspace,
        slot: "project.menu",
        memberId: "member-alpha",
      }),
    ).toBe(false);
    expect(
      accepts(zcodeNativePluginPageTargetSchema, {
        kind: "close",
        workspace,
        instanceId: "section-1",
        memberId: "member-alpha",
      }),
    ).toBe(false);
    expect(
      accepts(zcodeNativePluginPageTargetSchema, {
        kind: "invokeSection",
        workspace,
        instanceId: "section-1",
        actionId: "read",
        commandId: "a".repeat(32),
        memberId: "member-alpha",
      }),
    ).toBe(false);
    // 私有帧仍只在这一种打开上接受它：成员目标是选择器，不是可以转发的动作字段。
    expect(
      accepts(zcodeNativePluginPageParamsSchema, {
        ...open,
        ...connection,
        memberId: "member-alpha",
      }),
    ).toBe(true);
    expect(
      accepts(zcodeNativePluginPageParamsSchema, { ...open, ...connection, memberId: " " }),
    ).toBe(false);
    expect(
      accepts(zcodeNativePluginPageParamsSchema, {
        ...open,
        ...connection,
        slot: "project.row",
        memberId: "member-alpha",
      }),
    ).toBe(false);
    expect(
      accepts(zcodeNativePluginPageParamsSchema, {
        ...open,
        ...connection,
        slot: "workspace.git.actions",
        memberId: "member-alpha",
      }),
    ).toBe(false);
    expect(
      accepts(zcodeNativePluginPageParamsSchema, {
        ...open,
        ...connection,
        hostPreferencesWrite: true,
        memberId: "member-alpha",
        slot: undefined,
      }),
    ).toBe(false);
  });

  it("scopes an installed plugin detail section to that one installed plugin", () => {
    const workspace = { workspacePath: "/fixture" };
    const detail = "probe@local";
    const other = "other@local";
    const list = { kind: "listSections", workspace, slot: "plugins.detail" };
    const open = {
      kind: "openSection",
      workspace,
      pluginId: detail,
      contributionId: "detail",
      slot: "plugins.detail",
    };
    const connection = { connectionAttachmentId: "host", connectionGeneration: 1 };
    // 列举与打开都必须点名被查看的已安装插件，且打开只能打开该插件自己的贡献。
    expect(accepts(zcodeNativePluginPageTargetSchema, { ...list, installedPluginId: detail })).toBe(
      true,
    );
    expect(accepts(zcodeNativePluginPageTargetSchema, list)).toBe(false);
    expect(
      accepts(zcodeNativePluginPageTargetSchema, {
        ...open,
        installedPluginId: detail,
      }),
    ).toBe(true);
    expect(
      accepts(zcodeNativePluginPageParamsSchema, {
        ...open,
        ...connection,
        installedPluginId: detail,
      }),
    ).toBe(true);
    // 目标与贡献插件不一致、空串与超长值都是无效目标。
    expect(
      accepts(zcodeNativePluginPageTargetSchema, {
        ...open,
        installedPluginId: other,
      }),
    ).toBe(false);
    for (const installedPluginId of ["", " ", "x".repeat(257)]) {
      expect(accepts(zcodeNativePluginPageTargetSchema, { ...list, installedPluginId })).toBe(
        false,
      );
    }
    // 选择器只在 plugins.detail 的列举/打开上成立：其它槽位与其它帧都拒绝。
    for (const slot of [
      "project.row",
      "session.row",
      "workspace.git.actions",
      "workspace.files.actions",
    ] as const) {
      expect(
        accepts(zcodeNativePluginPageTargetSchema, {
          ...list,
          slot,
          installedPluginId: detail,
        }),
      ).toBe(false);
      expect(
        accepts(zcodeNativePluginPageTargetSchema, {
          ...open,
          slot,
          installedPluginId: detail,
        }),
      ).toBe(false);
    }
    expect(
      accepts(zcodeNativePluginPageTargetSchema, {
        kind: "open",
        workspace,
        pluginId: detail,
        contributionId: "detail",
        installedPluginId: detail,
      }),
    ).toBe(false);
    expect(
      accepts(zcodeNativePluginPageTargetSchema, {
        kind: "close",
        workspace,
        instanceId: "section-1",
        installedPluginId: detail,
      }),
    ).toBe(false);
    expect(
      accepts(zcodeNativePluginPageTargetSchema, {
        kind: "invokeSection",
        workspace,
        instanceId: "section-1",
        actionId: "read",
        commandId: "a".repeat(32),
        installedPluginId: detail,
      }),
    ).toBe(false);
  });

  it("requires the private attachment and admits only the committed event projection", () => {
    const schema = zcodeNativePluginPageSettingsParamsSchema;
    expect(accepts(schema, { ...privateTarget, action: "offer", event })).toBe(true);
    expect(accepts(schema, { ...target, action: "subscribe" })).toBe(false);
    expect(accepts(schema, { ...privateTarget, action: "offer" })).toBe(false);
    expect(
      accepts(schema, {
        ...privateTarget,
        action: "offer",
        event: { ...event, initialized: true },
      }),
    ).toBe(false);
    for (const sequence of [0, -1, 1.2, Number.MAX_SAFE_INTEGER + 1, "1"]) {
      expect(accepts(schema, { ...privateTarget, action: "ack", sequence })).toBe(false);
    }
  });

  it("does not carry payloads or internal identity on acknowledgements and non-delivery results", () => {
    const schema = zcodeNativePluginPageSettingsResultSchema;
    expect(accepts(schema, { status: "delivery", sequence: 1, payload: event })).toBe(true);
    expect(accepts(schema, { status: "idle", payload: event })).toBe(false);
    expect(
      accepts(schema, { status: "delivery", sequence: 1, payload: event, ...privateTarget }),
    ).toBe(false);
    expect(
      accepts(zcodeNativePluginPageSettingsParamsSchema, {
        ...privateTarget,
        action: "ack",
        sequence: 1,
        event,
      }),
    ).toBe(false);
  });
});

describe("native plugin opened page projection", () => {
  const instance = {
    contributionId: "board",
    entry: "app/index.html",
    generation: 1,
    instanceId: "page-1",
    pluginId: "probe@local",
    token: "a".repeat(43),
  };
  const opened = (overrides: Record<string, unknown> = {}) => ({
    instance: { ...instance, ...overrides },
    status: "opened",
  });

  it("keeps the pre-existing opened handle valid without the new field", () => {
    expect(accepts(zcodeNativePluginPageControlResultSchema, opened())).toBe(true);
  });

  it("advertises copy-text alongside select-file, each intent at most once", () => {
    const schema = zcodeNativePluginPageControlResultSchema;
    // 复制文本与文件选择是两条独立投影：各自有目录项、各自逐目标授予。
    expect(accepts(schema, opened({ scopedPlatformIntents: ["copy-text"] }))).toBe(true);
    expect(accepts(schema, opened({ scopedPlatformIntents: ["copy-text", "select-file"] }))).toBe(
      true,
    );
    expect(accepts(schema, opened({ scopedPlatformIntents: ["copy-text", "copy-text"] }))).toBe(
      false,
    );
    expect(accepts(schema, opened({ scopedPlatformIntents: ["open-workspace-file"] }))).toBe(true);
    expect(accepts(schema, opened({ scopedPlatformIntents: ["copy-text", "select-file", "open-workspace-file"] }))).toBe(true);
    // 三条投影也不得重复。
    expect(
      accepts(schema, opened({ scopedPlatformIntents: ["copy-text", "select-file", "copy-text"] })),
    ).toBe(false);
  });

  it("advertises select-file as a bounded, typed optional intent list", () => {
    const schema = zcodeNativePluginPageControlResultSchema;
    expect(accepts(schema, opened({ scopedPlatformIntents: ["select-file"] }))).toBe(true);
    // 空列表没有意义：省略字段才表示不宣告任何意图。
    expect(accepts(schema, opened({ scopedPlatformIntents: [] }))).toBe(false);
    expect(accepts(schema, opened({ scopedPlatformIntents: ["open-url"] }))).toBe(false);
    expect(accepts(schema, opened({ scopedPlatformIntents: ["select-file", "select-file"] }))).toBe(
      false,
    );
    expect(accepts(schema, opened({ scopedPlatformIntents: "select-file" }))).toBe(false);
    // 投影只多这一个可选字段，其余字段仍严格。
    expect(accepts(schema, opened({ scopedPlatformIntents: ["select-file"], path: "D:/x" }))).toBe(
      false,
    );
  });
});

describe("native plugin copy-text recheck operation", () => {
  const workspace = { workspacePath: "/fixture" };
  const recheck = { kind: "recheckCopyText", instanceId: "page-1", workspace };
  const privateRecheck = {
    ...recheck,
    connectionAttachmentId: "attachment-1",
    connectionGeneration: 2,
  };

  it("is a strict control target: only the instance and its workspace", () => {
    const schema = zcodeNativePluginPageTargetSchema;
    expect(accepts(schema, recheck)).toBe(true);
    // 复核不是读取：没有令牌、文本、路径、设备或第二份身份可以带进来。
    expect(accepts(schema, { ...recheck, token: "a".repeat(43) })).toBe(false);
    expect(accepts(schema, { ...recheck, text: "hello" })).toBe(false);
    expect(accepts(schema, { ...recheck, pluginId: "probe@local" })).toBe(false);
    expect(accepts(schema, { ...recheck, hostId: "window-7" })).toBe(false);
  });

  it("keeps the private frame to the attachment identity the Host fills in", () => {
    const schema = zcodeNativePluginPageParamsSchema;
    expect(accepts(schema, privateRecheck)).toBe(true);
    expect(accepts(schema, recheck)).toBe(false);
    expect(accepts(schema, { ...privateRecheck, connectionGeneration: 0 })).toBe(false);
    expect(accepts(schema, { ...privateRecheck, hostId: "window-7" })).toBe(false);
    expect(accepts(schema, { ...privateRecheck, token: "a".repeat(43) })).toBe(false);
  });

  it("answers only a boolean, with the control status the caller expects", () => {
    const schema = zcodeNativePluginPageControlResultSchema;
    expect(ZCODE_NATIVE_PLUGIN_PAGE_CONTROL_STATUS.recheckCopyText).toBe("copyTextRecheck");
    expect(accepts(schema, { status: "copyTextRecheck", authorized: true })).toBe(true);
    expect(accepts(schema, { status: "copyTextRecheck", authorized: false })).toBe(true);
    // 没有原因码、绑定、令牌、实例句柄或诊断字段：失败与未授权对客户端是同一件事。
    expect(accepts(schema, { status: "copyTextRecheck", authorized: "yes" })).toBe(false);
    expect(accepts(schema, { status: "copyTextRecheck" })).toBe(false);
    expect(
      accepts(schema, { status: "copyTextRecheck", authorized: true, reason: "revoked" }),
    ).toBe(false);
    expect(accepts(schema, { status: "copyTextRecheck", authorized: true, bindingId: "b-1" })).toBe(
      false,
    );
  });
});

describe("installed plugin settings page control", () => {
  it("requires the installed view on open and keeps save and the legacy launcher distinct", () => {
    const schema = zcodeNativePluginPageTargetSchema;
    const base = { workspace: privateTarget.workspace };
    const open = { ...base, kind: "openSettingsPage", installedPluginId: "probe@local", contributionId: "settings", viewId: "current-view" };
    expect(accepts(schema, open)).toBe(true);
    expect(accepts(schema, { ...open, viewId: undefined })).toBe(false);
    expect(accepts(schema, { ...open, pluginId: open.installedPluginId })).toBe(false);
    expect(accepts(schema, { ...open, kind: "open" })).toBe(false);
    const save = { ...base, ...target, kind: "configureSettingsPage", scope: "user", options: { region: "test" } };
    expect(accepts(schema, save)).toBe(true);
    expect(accepts(schema, { ...save, installedPluginId: open.installedPluginId })).toBe(false);
    expect(accepts(schema, { ...save, scope: "app" })).toBe(false);
    expect(accepts(schema, { ...save, options: { region: { unknown: true } } })).toBe(false);
    expect(accepts(zcodeNativePluginPageControlResultSchema, { status: "saved" })).toBe(true);
    expect(accepts(zcodeNativePluginPageControlResultSchema, { status: "saved", options: save.options })).toBe(false);
  });
});
