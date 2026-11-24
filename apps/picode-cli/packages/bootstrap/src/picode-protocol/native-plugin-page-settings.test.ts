/**
 * 隔离页 `app.settings.changed` 事件线（4.2）的 CLI 侧接线验收。
 *
 * 覆盖 `docs/specs/picode-native-plugin-page-settings-events.md` 的产品接线契约：
 * - 设置帧只进既有页面实例注册表，逐条核对连接、工作区、实例与附件代次；
 * - 只为 `app.page` 实例、声明 `app.settings.read` + `app.settings.changed` 且已获授权的
 *   贡献单独签发读取绑定，且与展示绑定同附件、同安装代次、同作用域租约；
 * - CLI 独占「一帧在途 + 一份最新待发快照」：重复/迟到修订不排队，ACK 只认当前在途序号；
 * - 放行响应即披露决策：投递与排队刷新前都同步复核两份绑定；
 * - 释放、关闭、附件 detach 与撤权终止租约，同一实例不再签发第二份租约；
 * - 旧实例的 ACK 不会落到新实例的槽位上。
 *
 * 运行（仓库根目录）：
 * `pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-settings.test.ts`
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  computePluginInstallDigest,
  grantPluginCapabilities,
  resetPluginInstallViews,
  resolvePluginInstallIdentity,
  revokePluginCapabilities,
  type InstalledPluginRecord,
} from "@picode/adapters/plugins";
import { ZCODE_OFFICIAL_PLUGIN_MARKETPLACE, getPluginUiCapability } from "@picode/contracts";
import {
  NATIVE_PLUGIN_PROJECTS_LIMITS,
  zcodeNativePluginWorkspaceChangesParamsSchema,
  type PluginHostPreferencesEvent,
  type ZCodeNativePluginWorkspaceChangesParams,
  type ZCodeNativePluginWorkspaceChangesResult,
} from "@picode/shared";
import { createProtocolNativePluginPage } from "./native-plugin-page.js";
import {
  NativePluginPageInstances,
  type NativePluginPageClientInput,
  type NativePluginPageHandle,
  type NativePluginPageSettingsCommand,
  type NativePluginPageSettingsOutcome,
  type NativePluginSessionMetadataWriteRequest,
} from "./native-plugin-page-instances.js";
import {
  NativePluginRuntimeAuthority,
  resolveHostPluginStorageRoot,
} from "./native-plugin-runtime-authority.js";

const PLUGIN_NAME = "page-settings";
const DENIED_PLUGIN_NAME = "page-settings-denied";
const MARKETPLACE = "fixture-market";
const DISPLAY_CAPABILITY = { id: "app.client.read", scope: "app", version: 1 } as const;
const SETTINGS_CAPABILITY = { id: "app.settings.read", scope: "app", version: 1 } as const;
const SECTION_CAPABILITY = { id: "settings.section.view", scope: "app", version: 1 } as const;
const EXECUTION_CAPABILITY = { id: "settings.section.run", scope: "app", version: 1 } as const;
const MODELS_CAPABILITY = { id: "app.models.read", scope: "app", version: 1 } as const;
const GIT_SECTION_CAPABILITY = { id: "workspace.section.view", scope: "workspace", version: 1 } as const;
const GIT_RUN_CAPABILITY = { id: "workspace.section.run", scope: "workspace", version: 1 } as const;
const GIT_READ_CAPABILITY = { id: "workspace.git.read", scope: "workspace", version: 1 } as const;
const FILES_READ_CAPABILITY = { id: "workspace.files.read", scope: "workspace", version: 1 } as const;
const TODOS_READ_CAPABILITY = { id: "workspace.todos.read", scope: "workspace", version: 1 } as const;
const TODOS_COMPLETE_CAPABILITY = { id: "workspace.todos.complete", scope: "workspace", version: 1 } as const;
const AUTOMATIONS_READ_CAPABILITY = { id: "workspace.automations.read", scope: "workspace", version: 1 } as const;
const PROJECTS_READ_CAPABILITY = { id: "projects.read", scope: "workspace", version: 1 } as const;
/** 项目目录的显式分页（3.1）：公开目录已登记，但 `supported` 仍为 false。 */
const PROJECTS_LIST_CAPABILITY = { id: "projects.list", scope: "workspace", version: 1 } as const;
const SESSION_LIST_CAPABILITY = { id: "session.list", scope: "workspace", version: 1 } as const;
const SESSION_CREATE_CAPABILITY = { id: "session.create", scope: "workspace", version: 1 } as const;
const SESSION_RENAME_CAPABILITY = { id: "session.rename", scope: "session", version: 1 } as const;
const SESSION_UNREAD_CAPABILITY = { id: "session.unread", scope: "session", version: 1 } as const;
const SESSION_PIN_CAPABILITY = { id: "session.pin", scope: "session", version: 1 } as const;
const SESSION_ARCHIVE_CAPABILITY = { id: "session.archive", scope: "session", version: 1 } as const;
/** 删除与普通元数据写分开：需要归档状态与独立的确认字段。 */
const SESSION_DELETE_ARCHIVED_CAPABILITY = { id: "session.deleteArchived", scope: "session", version: 1 } as const;
const WRITE_CAPABILITY = { id: "app.settings.write", scope: "app", version: 1 } as const;
const SETTINGS_EVENT = "app.settings.changed";

const silentLogger = {
  child: () => silentLogger,
  debug: () => undefined,
  error: () => undefined,
  info: () => undefined,
  warn: () => undefined,
};

interface UiEntry {
  actions?: Record<string, unknown>[];
  capabilities?: string[];
  id: string;
  page?: { entry: string };
  renderer: "native" | "page";
  runner?: string;
  scope: "app" | "workspace";
  slot: string;
  subscriptions?: string[];
  title?: string;
  view?: Record<string, unknown>;
}

/** 可订阅设置事件的页面：同时声明读取能力与变更事件。 */
const BOARD_PAGE: UiEntry = {
  capabilities: [DISPLAY_CAPABILITY.id, SETTINGS_CAPABILITY.id],
  id: "board",
  page: { entry: "board/index.html" },
  renderer: "page",
  scope: "app",
  slot: "app.page",
  subscriptions: [SETTINGS_EVENT],
  title: "Board",
};

const SETTINGS_SECTION: UiEntry = {
  id: "section",
  slot: "settings.section",
  scope: "app",
  renderer: "native",
  capabilities: [SECTION_CAPABILITY.id, SETTINGS_CAPABILITY.id, WRITE_CAPABILITY.id, EXECUTION_CAPABILITY.id, MODELS_CAPABILITY.id],
  runner: "section/runner.mjs",
  subscriptions: [SETTINGS_EVENT],
  actions: [
    { id: "save", title: "Save", gesture: true, access: "write", requires: [WRITE_CAPABILITY.id] },
    { id: "read", title: "Read", gesture: true, access: "write", requires: [EXECUTION_CAPABILITY.id, SETTINGS_CAPABILITY.id] },
    { id: "models", title: "Models", gesture: true, access: "write", requires: [EXECUTION_CAPABILITY.id, MODELS_CAPABILITY.id] },
  ],
  view: { type: "form", fields: [{ id: "appearance.theme", title: "Theme" }], submitAction: "save" },
};

const PRIVATE_READ = { id: "plugin.settings.read", scope: "workspace", version: 1 } as const;
const PRIVATE_WRITE = { id: "plugin.settings.write", scope: "workspace", version: 1 } as const;

const GIT_SECTION: UiEntry = {
  id: "git-section",
  slot: "workspace.git.actions",
  scope: "workspace",
  renderer: "native",
  capabilities: [GIT_SECTION_CAPABILITY.id, GIT_RUN_CAPABILITY.id, GIT_READ_CAPABILITY.id],
  runner: "section/runner.mjs",
  actions: [{ id: "git", title: "Git", gesture: true, access: "write", requires: [GIT_RUN_CAPABILITY.id, GIT_READ_CAPABILITY.id] }],
  view: { type: "button", title: "Git", action: "git" },
};

const PRIVATE_STORAGE_SECTION: UiEntry = {
  id: "private-storage",
  slot: "workspace.git.actions",
  scope: "workspace",
  renderer: "native",
  capabilities: [GIT_SECTION_CAPABILITY.id, GIT_RUN_CAPABILITY.id, PRIVATE_READ.id, PRIVATE_WRITE.id],
  runner: "section/runner.mjs",
  actions: [PRIVATE_READ, PRIVATE_WRITE].map(({ id }) => ({
    id, title: id, gesture: true, access: "write", requires: [GIT_RUN_CAPABILITY.id, id],
  })),
  view: { type: "button", title: "Read", action: PRIVATE_READ.id },
};

const FILES_SECTION: UiEntry = {
  id: "files-section",
  slot: "workspace.files.actions",
  scope: "workspace",
  renderer: "native",
  capabilities: [GIT_SECTION_CAPABILITY.id, GIT_RUN_CAPABILITY.id, FILES_READ_CAPABILITY.id],
  subscriptions: ["workspace.changed"],
  runner: "section/runner.mjs",
  actions: [{ id: "files", title: "Files", gesture: true, access: "write", requires: [GIT_RUN_CAPABILITY.id, FILES_READ_CAPABILITY.id] }],
  view: { type: "button", title: "Files", action: "files" },
};

const TASK_SECTIONS: UiEntry[] = (["todos", "automations"] as const).map((id) => ({
  id,
  slot: `workspace.${id}.actions`,
  scope: "workspace",
  renderer: "native",
  capabilities: [GIT_SECTION_CAPABILITY.id, GIT_RUN_CAPABILITY.id, `workspace.${id}.read`],
  // 槽位与事件精确对应：待办声明待办事件，自动化声明自动化事件。
  subscriptions: [`workspace.${id}.changed`],
  runner: "section/runner.mjs",
  actions: [{ id, title: id, gesture: true, access: "write", requires: [GIT_RUN_CAPABILITY.id, `workspace.${id}.read`] }],
  view: { type: "button", title: id, action: id },
}));

/** 待办槽位故意只声明文件失效事件：事件由槽位决定，不能借邻居的声明拿到任务事件订阅。 */
const TODOS_WRONG_EVENT_SECTION: UiEntry = {
  id: "todos-wrong-event",
  slot: "workspace.todos.actions",
  scope: "workspace",
  renderer: "native",
  capabilities: [GIT_SECTION_CAPABILITY.id, GIT_RUN_CAPABILITY.id, TODOS_READ_CAPABILITY.id],
  subscriptions: ["workspace.changed"],
  runner: "section/runner.mjs",
  actions: [{ id: "todos", title: "todos", gesture: true, access: "write", requires: [GIT_RUN_CAPABILITY.id, TODOS_READ_CAPABILITY.id] }],
  view: { type: "button", title: "todos", action: "todos" },
};

/**
 * 待办完成的直接写动作：表单只提交一个显式 `todoId`，不经 runner，也不经 hostRead。
 * 贡献故意不声明 runner：写路径必须能独立于执行授权工作。
 */
const TODOS_COMPLETE_SECTION: UiEntry = {
  id: "todos-complete",
  slot: "workspace.todos.actions",
  scope: "workspace",
  renderer: "native",
  capabilities: [GIT_SECTION_CAPABILITY.id, GIT_RUN_CAPABILITY.id, TODOS_COMPLETE_CAPABILITY.id],
  actions: [{ id: "complete", title: "Complete", gesture: true, access: "write", requires: [GIT_RUN_CAPABILITY.id, TODOS_COMPLETE_CAPABILITY.id] }],
  view: { type: "form", fields: [{ id: "todoId", title: "Todo" }], submitAction: "complete" },
};

const PROJECT_SECTION: UiEntry = {
  id: "projects", slot: "project.row", scope: "workspace", renderer: "native", runner: "section/runner.mjs",
  capabilities: [GIT_SECTION_CAPABILITY.id, GIT_RUN_CAPABILITY.id, PROJECTS_READ_CAPABILITY.id],
  actions: [{ id: "projects", title: "Projects", gesture: true, access: "write", requires: [GIT_RUN_CAPABILITY.id, PROJECTS_READ_CAPABILITY.id] }],
  view: { type: "button", title: "Projects", action: "projects" },
};

/**
 * 项目目录行的变更订阅：声明 `projects.changed` 的贡献只配 `projects.read`。
 * 动作不带选择器（`projects.read` 的帧是严格空对象），停等由变更事件结束。
 */
const PROJECT_CHANGE_SECTION: UiEntry = {
  id: "projects-watch", slot: "project.row", scope: "workspace", renderer: "native", runner: "section/runner.mjs",
  capabilities: [GIT_SECTION_CAPABILITY.id, GIT_RUN_CAPABILITY.id, PROJECTS_READ_CAPABILITY.id],
  subscriptions: ["projects.changed"],
  actions: [{ id: "projects-watch", title: "Watch projects", gesture: true, access: "write", requires: [GIT_RUN_CAPABILITY.id, PROJECTS_READ_CAPABILITY.id] }],
  view: { type: "button", title: "Watch projects", action: "projects-watch" },
};

const SESSION_LIST_SECTION: UiEntry = {
  id: "session-list", slot: "session.row", scope: "workspace", renderer: "native", runner: "section/runner.mjs",
  capabilities: [GIT_SECTION_CAPABILITY.id, GIT_RUN_CAPABILITY.id, SESSION_LIST_CAPABILITY.id],
  actions: [{ id: "session-list", title: "Sessions", gesture: true, access: "write", requires: [GIT_RUN_CAPABILITY.id, SESSION_LIST_CAPABILITY.id] }],
  view: { type: "button", title: "Sessions", action: "session-list" },
};

/**
 * 项目目录菜单（`project.menu`）：槽位只配整份目录读（`projects.read`），成员目标只在打开时冻结。
 * 动作仍是严格空入参的一次有界读取，帧里没有成员、路径或身份。
 */
const PROJECT_MENU_SECTION: UiEntry = {
  id: "project-menu", slot: "project.menu", scope: "workspace", renderer: "native", runner: "section/runner.mjs",
  capabilities: [GIT_SECTION_CAPABILITY.id, GIT_RUN_CAPABILITY.id, PROJECTS_READ_CAPABILITY.id],
  actions: [{ id: "project-menu", title: "Project menu", gesture: true, access: "write", requires: [GIT_RUN_CAPABILITY.id, PROJECTS_READ_CAPABILITY.id] }],
  view: { type: "button", title: "Project menu", action: "project-menu" },
};

/**
 * 项目目录行的显式分页（`projects.list`）：选择器只带修订号与页位置。
 * 公开目录里 `projects.list` 仍是 `supported: false`，因此默认装配不注入分页读口。
 */
const PROJECT_PAGE_SECTION: UiEntry = {
  id: "projects-page", slot: "project.row", scope: "workspace", renderer: "native", runner: "section/runner.mjs",
  capabilities: [GIT_SECTION_CAPABILITY.id, GIT_RUN_CAPABILITY.id, PROJECTS_LIST_CAPABILITY.id],
  actions: [{ id: "projects-page", title: "Page projects", gesture: true, access: "write", requires: [GIT_RUN_CAPABILITY.id, PROJECTS_LIST_CAPABILITY.id] }],
  view: { type: "button", title: "Page projects", action: "projects-page" },
};

/**
 * 会话行的单会话写：`requires` 恰好是这一项会话能力，载荷只接受表单声明的字段（没有目标字段）。
 * 贡献故意不声明 runner：直接写必须能独立于执行授权工作。
 */
const SESSION_RENAME_SECTION: UiEntry = {
  id: "session-rename", slot: "session.row", scope: "workspace", renderer: "native",
  capabilities: [GIT_SECTION_CAPABILITY.id, SESSION_RENAME_CAPABILITY.id],
  actions: [{ id: "rename", title: "Rename", gesture: true, access: "write", requires: [SESSION_RENAME_CAPABILITY.id] }],
  view: { type: "form", fields: [{ id: "title", title: "Title" }], submitAction: "rename" },
};

const SESSION_CREATE_SECTION: UiEntry = {
  id: "session-create", slot: "workspace.automations.actions", scope: "workspace", renderer: "native",
  capabilities: [GIT_SECTION_CAPABILITY.id, GIT_RUN_CAPABILITY.id, SESSION_CREATE_CAPABILITY.id],
  actions: [
    { id: "create", title: "Create", gesture: true, access: "write", requires: [GIT_RUN_CAPABILITY.id, SESSION_CREATE_CAPABILITY.id] },
    { id: "create-default", title: "Create with default", gesture: true, access: "write", requires: [SESSION_CREATE_CAPABILITY.id, GIT_RUN_CAPABILITY.id] },
    { id: "missing-run", title: "Missing run", gesture: true, access: "write", requires: [SESSION_CREATE_CAPABILITY.id] },
  ],
  view: {
    type: "list",
    items: [
      { type: "form", fields: [{ id: "mode", title: "Mode" }], submitAction: "create" },
      { type: "button", title: "Create with default", action: "create-default" },
      { type: "button", title: "Missing run", action: "missing-run" },
    ],
  },
};

const SESSION_UNREAD_SECTION: UiEntry = {
  id: "session-unread", slot: "session.row", scope: "workspace", renderer: "native",
  capabilities: [GIT_SECTION_CAPABILITY.id, SESSION_UNREAD_CAPABILITY.id],
  actions: [{ id: "unread", title: "Unread", gesture: true, access: "write", requires: [SESSION_UNREAD_CAPABILITY.id] }],
  view: {
    type: "form",
    fields: [{ id: "unread", title: "Unread", type: "boolean" }, { id: "expectedUnreadAt", title: "Version", type: "number" }],
    submitAction: "unread",
  },
};

/** 声明多带一项能力：`requires` 不是恰好一项时这条写动作不成立（不许借读授权扩写范围）。 */
const SESSION_RENAME_EXTRA_SECTION: UiEntry = {
  id: "session-rename-extra", slot: "session.row", scope: "workspace", renderer: "native",
  capabilities: [GIT_SECTION_CAPABILITY.id, SESSION_RENAME_CAPABILITY.id, SESSION_LIST_CAPABILITY.id],
  actions: [{ id: "rename", title: "Rename", gesture: true, access: "write", requires: [SESSION_RENAME_CAPABILITY.id, SESSION_LIST_CAPABILITY.id] }],
  view: { type: "form", fields: [{ id: "title", title: "Title" }], submitAction: "rename" },
};

/**
 * 会话行的置顶/归档单写：一条贡献声明两个彼此独立的布尔动作，各自持有一项会话能力。
 * 载荷只接受表单声明的那一个布尔字段，没有目标字段。
 */
const SESSION_FLAGS_SECTION: UiEntry = {
  id: "session-flags", slot: "session.row", scope: "workspace", renderer: "native",
  capabilities: [GIT_SECTION_CAPABILITY.id, SESSION_PIN_CAPABILITY.id, SESSION_ARCHIVE_CAPABILITY.id],
  actions: [
    { id: "pin", title: "Pin", gesture: true, access: "write", requires: [SESSION_PIN_CAPABILITY.id] },
    { id: "archive", title: "Archive", gesture: true, access: "write", requires: [SESSION_ARCHIVE_CAPABILITY.id] },
  ],
  view: {
    type: "list",
    items: [
      { type: "form", fields: [{ id: "pinned", title: "Pinned", type: "boolean" }], submitAction: "pin" },
      { type: "form", fields: [{ id: "archived", title: "Archived", type: "boolean" }], submitAction: "archive" },
    ],
  },
};

/**
 * 会话行的删除已归档：不可撤销的写只接受**表单提交 + 具名确认勾选框**，且提交值必须是 `true`。
 * 同一贡献再声明一个同能力的按钮动作：按钮没有表单，必须在发帧前被拒绝（与误触分开）。
 */
const SESSION_DELETE_SECTION: UiEntry = {
  id: "session-delete", slot: "session.row", scope: "workspace", renderer: "native",
  capabilities: [GIT_SECTION_CAPABILITY.id, SESSION_DELETE_ARCHIVED_CAPABILITY.id],
  actions: [
    { id: "delete-archived", title: "Delete archived", gesture: true, access: "write", requires: [SESSION_DELETE_ARCHIVED_CAPABILITY.id] },
    { id: "delete-accidental", title: "Delete now", gesture: true, access: "write", requires: [SESSION_DELETE_ARCHIVED_CAPABILITY.id] },
  ],
  view: {
    type: "list",
    items: [
      { type: "button", title: "Delete now", action: "delete-accidental" },
      {
        type: "form",
        fields: [{ id: "confirmDelete", title: "Delete this archived session permanently", type: "boolean" }],
        submitAction: "delete-archived",
      },
    ],
  },
};

/**
 * 已安装插件详情的原生区块：只在自己的详情里展示，runner 动作只持有工作区执行授权。
 * 本切片的目录仍是 `supported: false`，因此这里只验证装配点与目标隔离，不宣告可用。
 */
const DETAIL_SECTION: UiEntry = {
  id: "detail-section",
  slot: "plugins.detail",
  scope: "workspace",
  renderer: "native",
  capabilities: [GIT_SECTION_CAPABILITY.id, GIT_RUN_CAPABILITY.id, FILES_READ_CAPABILITY.id],
  runner: "section/runner.mjs",
  actions: [
    { id: "detail", title: "Detail", gesture: true, access: "write", requires: [GIT_RUN_CAPABILITY.id] },
    // 追加读授权的动作不成立：详情没有可读口，执行也不能附带数据访问。
    { id: "detail-read", title: "Detail read", gesture: true, access: "write", requires: [GIT_RUN_CAPABILITY.id, FILES_READ_CAPABILITY.id] },
  ],
  view: { type: "button", title: "Detail", action: "detail" },
};

/** 另一个已安装插件的同名槽位贡献：目标隔离必须把它挡在 A 的详情之外。 */
const OTHER_DETAIL_SECTION: UiEntry = {
  id: "other-detail-section",
  slot: "plugins.detail",
  scope: "workspace",
  renderer: "native",
  capabilities: [GIT_SECTION_CAPABILITY.id],
  view: { type: "text", text: "Other plugin detail" },
};

/** 只声明展示授权：能打开、能读资源，但不能订阅设置。 */
const DISPLAY_ONLY_PAGE: UiEntry = {
  capabilities: [DISPLAY_CAPABILITY.id],
  id: "display-only",
  page: { entry: "display/index.html" },
  renderer: "page",
  scope: "app",
  slot: "app.page",
};

/** 声明读取能力但没有声明变更事件：同样不签发设置租约。 */
const READ_ONLY_PAGE: UiEntry = {
  capabilities: [DISPLAY_CAPABILITY.id, SETTINGS_CAPABILITY.id],
  id: "read-only",
  page: { entry: "read/index.html" },
  renderer: "page",
  scope: "app",
  slot: "app.page",
};

/** 声明齐全但用户只授予了展示能力：签发读取绑定必须失败。 */
const PENDING_PAGE: UiEntry = {
  capabilities: [DISPLAY_CAPABILITY.id, SETTINGS_CAPABILITY.id],
  id: "pending",
  page: { entry: "pending/index.html" },
  renderer: "page",
  scope: "app",
  slot: "app.page",
  subscriptions: [SETTINGS_EVENT],
};

const BOARD_HTML = "<!doctype html><title>board</title>\n";
const BOARD_FILES: Readonly<Record<string, string>> = {
  "board/index.html": BOARD_HTML,
  "display/index.html": "<!doctype html><title>display</title>\n",
  "pending/index.html": "<!doctype html><title>pending</title>\n",
  "read/index.html": "<!doctype html><title>read</title>\n",
};

const BOARD_VALUES = {
  "appearance.locale": "system",
  "appearance.theme": "dark",
  "notifications.task.enabled": true,
  "notifications.task.soundEnabled": false,
} as const;

function settingsEvent(revision: number): PluginHostPreferencesEvent {
  return {
    changed: ["appearance.theme"],
    contractVersion: 1,
    revision,
    values: { ...BOARD_VALUES },
  };
}

/** 私有写帧的唯一成功终态：完成后的那一行，形状与 `nativePlugin/completeWorkspaceTodo` 一致。 */
const COMPLETED_TODO_VIEW = {
  kind: "complete",
  todo: {
    attachmentCount: 0,
    createdAt: 1_700_000_000_000,
    id: "todo-1",
    status: "done",
    tags: [],
    title: "Todo",
    updatedAt: 1_700_000_001_000,
  },
} as const;

/** 可控写端口：记录本帧的取消信号，并由测试决定何时交付结果。 */
function blockedWritePort() {
  let entered!: () => void;
  const reached = new Promise<void>((resolve) => { entered = resolve; });
  const frames: Array<{ fail: (error: unknown) => void; finish: (value: unknown) => void }> = [];
  const signals: AbortSignal[] = [];
  return {
    fail(error: unknown) { frames.shift()?.fail(error); },
    finish(value: unknown) { frames.shift()?.finish(value); },
    reached,
    signals,
    write(_workspace: unknown, _todoId: string, signal: AbortSignal): Promise<unknown> {
      signals.push(signal);
      entered();
      return new Promise<unknown>((resolve, reject) => { frames.push({ fail: reject, finish: resolve }); });
    },
  };
}

interface Harness {
  authority: NativePluginRuntimeAuthority;
  client: NativePluginPageClientInput;
  instances: NativePluginPageInstances;
  otherClient: NativePluginPageClientInput;
  otherPluginId: string;
  otherWorkspacePath: string;
  pluginId: string;
  pluginStorage: string;
  workspacePath: string;
  detach: () => void;
  grantOther: (
    capabilities: readonly { id: string; scope: "app" | "workspace"; version: number }[],
  ) => Promise<void>;
  reattach: (generation: number) => void;
  regrant: (
    capabilities: readonly { id: string; scope: "app" | "workspace"; version: number }[],
  ) => Promise<void>;
  revoke: (capabilityId: string) => Promise<void>;
}

/** 拒绝回执只当稳定码断言：不把内部文案或路径当契约。 */
function outcomeCode(outcome: unknown): unknown {
  return (outcome as { code?: unknown } | undefined)?.code;
}

async function writeInstallTree(input: {
  entries: readonly UiEntry[];
  files: Readonly<Record<string, string>>;
  installPath: string;
  name: string;
}): Promise<void> {
  await mkdir(join(input.installPath, ".picode-plugin"), { recursive: true });
  await writeFile(
    join(input.installPath, ".picode-plugin", "plugin.json"),
    JSON.stringify({
      contributions: {
        entries: input.entries.map((entry) => ({ ...entry, kind: "ui", version: 1 })),
        schemaVersion: 1,
      },
      name: input.name,
      version: "1.0.0",
    }),
  );
  for (const [relativePath, content] of Object.entries(input.files)) {
    const target = join(input.installPath, relativePath);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

async function createHarness(root: string): Promise<Harness> {
  const workspacePath = join(root, "workspace");
  const otherWorkspacePath = join(root, "workspace-other");
  const env = {
    HOME: join(root, "home"),
    PI_CODING_AGENT_DIR: join(root, "agent"),
    USERPROFILE: join(root, "home"),
    ZCODE_DESKTOP_HOME_DIR: join(root, "home"),
    ZCODE_STORAGE_DIR: join(root, "store"),
  };
  await Promise.all([
    mkdir(env.HOME, { recursive: true }),
    mkdir(env.PI_CODING_AGENT_DIR, { recursive: true }),
    mkdir(workspacePath, { recursive: true }),
    mkdir(otherWorkspacePath, { recursive: true }),
  ]);
  const pluginStorage = resolveHostPluginStorageRoot({ env, workingDirectory: workspacePath });
  const pluginId = `${PLUGIN_NAME}@${MARKETPLACE}`;
  const deniedPluginId = `${DENIED_PLUGIN_NAME}@${MARKETPLACE}`;
  const installPath = join(root, "installs", PLUGIN_NAME);
  const deniedInstallPath = join(root, "installs", DENIED_PLUGIN_NAME);
  await Promise.all([
    writeInstallTree({
      entries: [BOARD_PAGE, DISPLAY_ONLY_PAGE, READ_ONLY_PAGE, SETTINGS_SECTION, GIT_SECTION, FILES_SECTION, DETAIL_SECTION, TODOS_COMPLETE_SECTION, PROJECT_SECTION, PROJECT_PAGE_SECTION, PROJECT_CHANGE_SECTION, SESSION_LIST_SECTION, PROJECT_MENU_SECTION, SESSION_CREATE_SECTION, SESSION_RENAME_SECTION, SESSION_UNREAD_SECTION, SESSION_FLAGS_SECTION, SESSION_DELETE_SECTION, SESSION_RENAME_EXTRA_SECTION, TODOS_WRONG_EVENT_SECTION, PRIVATE_STORAGE_SECTION, ...TASK_SECTIONS],
      files: {
        ...BOARD_FILES,
        "section/runner.mjs": `
          import { createInterface } from "node:readline";
          import { realpath } from "node:fs/promises";
          import { fileURLToPath } from "node:url";
          const send = (frame) => process.stdout.write(JSON.stringify({version:1, ...frame}) + String.fromCharCode(10));
          export async function main() {
            send({type:"ready",hostSettingsEvents:true,hostWorkspaceChangesEvents:true});
            let watching, seen = false;
            for await (const line of createInterface({input:process.stdin})) {
              const frame = JSON.parse(line);
              if (frame.type === "shutdown") return;
              if (frame.type === "call") {
                if (frame.action === "models" && frame.hostRead === true) {
                  send({type:"hostRead",id:frame.id,sequence:1,capability:"app.models.read",input:{}});
                } else if (frame.action === "plugin.settings.read" && frame.hostRead === true) {
                  send({type:"hostRead",id:frame.id,sequence:1,capability:frame.action,input:{}});
                } else if (frame.action === "plugin.settings.write" && frame.hostWrite === true) {
                  send({type:"hostWrite",id:frame.id,sequence:1,capability:frame.action,input:{set:{marker:"saved"}}});
                } else if (frame.action === "plugin.settings.read" || frame.action === "plugin.settings.write") {
                  send({type:"error",id:frame.id,code:"storage-port-unavailable",message:"Storage port unavailable"});
                } else if (frame.action === "git" && frame.hostRead === true) {
                  send({type:"hostRead",id:frame.id,sequence:1,capability:"workspace.git.read",input:{view:"status"}});
                } else if (frame.action === "files" && frame.hostRead === true) {
                  if (frame.input?.waitForChange) send(seen ? {type:"result",id:frame.id} : (watching = frame.id, {type:"hostRead",id:frame.id,sequence:1,capability:"workspace.files.read",input:{view:"list"}}));
                  else send({type:"hostRead",id:frame.id,sequence:1,capability:"workspace.files.read",input:{view:"list"}});
                } else if (["todos", "automations"].includes(frame.action) && frame.hostRead === true) {
                  const read = {type:"hostRead",id:frame.id,sequence:1,capability:"workspace."+frame.action+".read",input:{view:"list"}};
                  // 停等读：先发 hostRead，等本实例自己的变更事件到了再回 result。
                  if (frame.input?.waitForChange && !seen) { watching = frame.id; send(read); }
                  else send(read);
                } else if (frame.action === "projects" && frame.hostRead === true) {
                  send({type:"hostRead",id:frame.id,sequence:1,capability:"projects.read",input:frame.input ?? {}});
                } else if (frame.action === "projects-page" && frame.hostRead === true) {
                  send({type:"hostRead",id:frame.id,sequence:1,capability:"projects.list",input:frame.input});
                } else if (frame.action === "projects-watch" && frame.hostRead === true) {
                  // 停等读：先发空选择器的 projects.read，等本实例的目录变更事件到了再回 result。
                  if (seen) send({type:"result",id:frame.id});
                  else { watching = frame.id; send({type:"hostRead",id:frame.id,sequence:1,capability:"projects.read",input:{}}); }
                } else if (frame.action === "project-menu" && frame.hostRead === true) {
                  // 菜单贡献只读同一份已提交目录：帧里是严格空选择器，没有成员目标。
                  send({type:"hostRead",id:frame.id,sequence:1,capability:"projects.read",input:frame.input ?? {}});
                } else if (frame.action === "session-list" && frame.hostRead === true) {
                  send({type:"hostRead",id:frame.id,sequence:1,capability:"session.list",input:{kind:"timeline",offset:2,limit:1}});
                } else if (frame.action !== "git" && frame.action !== "files") send({type:"result",id:frame.id});
              }
              if (frame.type === "hostReadResult") {
                const valid = frame.status === "ok" && (frame.output?.view === "status" ||
                  frame.output?.status === "available" && frame.output?.view?.kind === "list" ||
                  Array.isArray(frame.output?.models) && typeof frame.output?.truncated === "boolean" ||
                  Array.isArray(frame.output?.projects) && typeof frame.output?.revision === "number" ||
                  frame.output?.status === "page" && Array.isArray(frame.output?.view?.projects) ||
                  frame.output?.status === "available" && frame.output?.view?.offset === 2 && Array.isArray(frame.output?.view?.items) ||
                  frame.output?.values?.marker === "saved");
                if (valid && frame.id === watching) continue;
                if (valid) send({type:"result",id:frame.id});
                else send({type:"error",id:frame.id,code:"read-unavailable",message:"Model projection unavailable"});
              }
              if (frame.type === "hostWriteResult") {
                if (frame.status === "ok") send({type:"result",id:frame.id});
                else send({type:"error",id:frame.id,code:"write-unavailable",message:"Storage unavailable"});
              }
              if (frame.type === "hostSettingsEvent") {
                send({type:"hostSettingsEventAck",id:frame.id,sequence:frame.sequence});
              }
              if (frame.type === "hostWorkspaceChangesEvent") {
                if (Object.keys(frame.payload).join() !== "revision" || frame.payload.revision !== 3) throw new Error("Unexpected workspace event");
                seen = true;
                send({type:"hostWorkspaceChangesEventAck",id:frame.id,sequence:frame.sequence});
                if (watching) { send({type:"result",id:watching}); watching = undefined; }
              }
            }
          }
          if (process.argv[1]?.endsWith(".mjs") && await realpath(process.argv[1]) === await realpath(fileURLToPath(import.meta.url))) await main();
        `,
      },
      installPath,
      name: PLUGIN_NAME,
    }),
    writeInstallTree({
      entries: [PENDING_PAGE, OTHER_DETAIL_SECTION],
      files: BOARD_FILES,
      installPath: deniedInstallPath,
      name: DENIED_PLUGIN_NAME,
    }),
  ]);
  const record = (
    id: string,
    name: string,
    path: string,
    generation: string,
  ): InstalledPluginRecord => ({
    id,
    installGeneration: generation,
    installPath: path,
    installedAt: new Date(0).toISOString(),
    marketplace: MARKETPLACE,
    name,
    scope: "user",
    source: { source: "url", type: "zip" },
    version: "1.0.0",
  });
  const records: InstalledPluginRecord[] = [
    record(pluginId, PLUGIN_NAME, installPath, "generation-1"),
    record(deniedPluginId, DENIED_PLUGIN_NAME, deniedInstallPath, "generation-1"),
  ];
  await mkdir(pluginStorage, { recursive: true });
  await writeFile(
    join(pluginStorage, "installed_plugins.json"),
    JSON.stringify({ plugins: records, version: 1 }),
  );
  await mkdir(join(workspacePath, ".PiCode"), { recursive: true });
  await writeFile(
    join(workspacePath, ".PiCode", "config.json"),
    JSON.stringify({ plugins: { enabledPlugins: { [pluginId]: true, [deniedPluginId]: true } } }),
  );

  const authority = new NativePluginRuntimeAuthority({
    env,
    logger: silentLogger as never,
    storageRoot: pluginStorage,
  });
  const grant = async (
    target: InstalledPluginRecord,
    capabilities: readonly {
      id: string;
      scope: "app" | "workspace" | "session" | "resource";
      version: number;
    }[],
  ): Promise<void> => {
    await grantPluginCapabilities({
      storageRoot: pluginStorage,
      target: {
        officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
        record: target,
        rootPath: target.installPath,
      },
      ui: {
        capabilities: [...capabilities],
        expectedInstallDigest: computePluginInstallDigest(target.installPath),
        expectedInstallIdentity: resolvePluginInstallIdentity(target),
        workspaceKey: workspacePath,
      },
    });
  };
  const boardRecord = records[0] as InstalledPluginRecord;
  const deniedRecord = records[1] as InstalledPluginRecord;
  const regrant = (capabilities: readonly { id: string; scope: "app" | "workspace"; version: number }[]) =>
    grant(boardRecord, capabilities);
  await regrant([DISPLAY_CAPABILITY, SETTINGS_CAPABILITY]);
  await grant(deniedRecord, [DISPLAY_CAPABILITY]);
  await authority.prepare({ workspaceKey: workspacePath, workspacePath });
  const attach = (connectionAttachmentId: string, path: string) =>
    authority.clientAttachments.attachClient({
      attachmentId: `${connectionAttachmentId}#${path}`,
      connectionGeneration: 1,
      kind: "desktop",
      profile: "desktop-continuous",
      workspaceKey: path,
    });
  attach("desktop-connection-1", workspacePath);
  attach("desktop-connection-2", otherWorkspacePath);
  const instances = new NativePluginPageInstances({ runtime: authority });

  return {
    authority,
    client: {
      connectionAttachmentId: "desktop-connection-1",
      connectionGeneration: 1,
      workspace: { workspacePath },
    },
    detach: () => {
      authority.clientAttachments.detachClient(`desktop-connection-1#${workspacePath}`, 1);
    },
    instances,
    otherClient: {
      connectionAttachmentId: "desktop-connection-2",
      connectionGeneration: 1,
      workspace: { workspacePath: otherWorkspacePath },
    },
    otherPluginId: deniedPluginId,
    otherWorkspacePath,
    pluginId,
    pluginStorage,
    reattach: (generation) => {
      authority.clientAttachments.attachClient({
        attachmentId: `desktop-connection-1#${workspacePath}`,
        connectionGeneration: generation,
        kind: "desktop",
        profile: "desktop-continuous",
        workspaceKey: workspacePath,
      });
    },
    regrant,
    grantOther: (capabilities) => grant(deniedRecord, capabilities),
    async revoke(capabilityId) {
      await revokePluginCapabilities({
        pluginId,
        storageRoot: pluginStorage,
        uiCapabilityIds: [capabilityId],
        workspaceKey: workspacePath,
      });
      await authority.revalidateRevokedGrants(pluginId, pluginStorage);
    },
    workspacePath,
  };
}

async function withHarness(run: (harness: Harness) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "picode-page-settings-"));
  let harness: Harness | undefined;
  try {
    harness = await createHarness(root);
    await run(harness);
  } finally {
    harness?.instances.dispose();
    await harness?.authority.dispose();
    await resetPluginInstallViews();
    await rm(root, { force: true, recursive: true });
  }
}

async function openPage(
  harness: Harness,
  contributionId: string,
  pluginId = harness.pluginId,
): Promise<NativePluginPageHandle> {
  const outcome = await harness.instances.open({
    ...harness.client,
    contributionId,
    pluginId,
  });
  assert.equal(outcome.status, "opened", JSON.stringify(outcome));
  return (outcome as { instance: NativePluginPageHandle }).instance;
}

function command(
  instanceId: string,
  rest:
    | { action: "subscribe" }
    | { action: "offer"; event: PluginHostPreferencesEvent }
    | { action: "ack"; sequence: number }
    | { action: "release" },
  client: NativePluginPageClientInput,
): NativePluginPageSettingsCommand {
  return { ...client, instanceId, ...rest } as NativePluginPageSettingsCommand;
}

function subscribe(
  harness: Harness,
  instance: Pick<NativePluginPageHandle, "instanceId">,
  client: NativePluginPageClientInput = harness.client,
) {
  return harness.instances.settings(command(instance.instanceId, { action: "subscribe" }, client));
}

function offer(
  harness: Harness,
  instance: Pick<NativePluginPageHandle, "instanceId">,
  revision: number,
  client: NativePluginPageClientInput = harness.client,
): NativePluginPageSettingsOutcome {
  return harness.instances.settings(
    command(instance.instanceId, { action: "offer", event: settingsEvent(revision) }, client),
  );
}

function ack(
  harness: Harness,
  instance: Pick<NativePluginPageHandle, "instanceId">,
  sequence: number,
  client: NativePluginPageClientInput = harness.client,
): NativePluginPageSettingsOutcome {
  return harness.instances.settings(
    command(instance.instanceId, { action: "ack", sequence }, client),
  );
}

function release(
  harness: Harness,
  instance: Pick<NativePluginPageHandle, "instanceId">,
  client: NativePluginPageClientInput = harness.client,
) {
  return harness.instances.settings(command(instance.instanceId, { action: "release" }, client));
}

test("projects authorized settings sections and consumes a write command only once", async () => {
  await withHarness(async (harness) => {
    const writes: unknown[] = [];
    const protocol = createProtocolNativePluginPage(() => harness.authority, {
      async writeHostPreferences(patch) {
        writes.push(patch);
        return true;
      },
    });
    try {
      const target = { ...harness.client, pluginId: harness.pluginId };
      const listing = { ...target, kind: "listSections" };
      assert.deepEqual(await protocol.request(listing), { status: "listedSections", sections: [] });
      await harness.regrant([DISPLAY_CAPABILITY, SECTION_CAPABILITY, SETTINGS_CAPABILITY, WRITE_CAPABILITY]);
      await harness.authority.invalidate([harness.pluginId]);
      const listed = await protocol.request(listing);
      assert.equal(listed.status, "listedSections");
      assert.equal(listed.sections.length, 1);
      const sectionTarget = { ...target, kind: "openSection", contributionId: "section" };
      const unavailable = await protocol.request(sectionTarget);
      assert.equal(unavailable.status, "openedSection");
      assert.deepEqual(unavailable.instance.allowedActions, []);
      const writeDenied = await protocol.request({ ...harness.client, kind: "invokeSection", instanceId: unavailable.instance.instanceId, actionId: "save", commandId: "c".repeat(32), input: { "appearance.theme": "light" } });
      assert.deepEqual(writeDenied, { status: "sectionAction", outcome: "rejected" });
      await protocol.request({ ...harness.client, kind: "close", instanceId: unavailable.instance.instanceId });
      const opened = await protocol.request({ ...sectionTarget, hostPreferencesWrite: true });
      assert.equal(opened.status, "openedSection");
      assert.deepEqual(opened.instance.allowedActions, ["save"]);
      const { instanceId } = opened.instance;
      assert.equal(Object.hasOwn(opened.instance, "token"), false);
      assert.deepEqual(protocol.settings({ ...harness.client, instanceId, action: "subscribe" }), { status: "subscribed" });
      const invoke = { ...harness.client, kind: "invokeSection", instanceId, commandId: "a".repeat(32), actionId: "save" };
      const rejected = { status: "sectionAction", outcome: "rejected" };
      assert.deepEqual(await protocol.request({ ...invoke, ...harness.otherClient, input: { "appearance.theme": "dark" } }), rejected);
      assert.deepEqual(await protocol.request({ ...invoke, input: { "appearance.locale": "en-US" } }), rejected);
      assert.deepEqual(await protocol.request({ ...invoke, input: { "appearance.theme": "dark" } }), { status: "sectionAction", outcome: "ok" });
      assert.deepEqual(await protocol.request({ ...invoke, input: { "appearance.theme": "dark" } }), { status: "sectionAction", outcome: "ok" });
      await harness.revoke(WRITE_CAPABILITY.id);
      assert.deepEqual(await protocol.request({ ...invoke, commandId: "b".repeat(32), input: { "appearance.theme": "light" } }), rejected);
      await harness.revoke(SETTINGS_CAPABILITY.id);
      assert.deepEqual(protocol.settings({ ...harness.client, instanceId, action: "subscribe" }), { status: "unavailable" });
      assert.deepEqual(writes, [{ "appearance.theme": "dark" }]);
    } finally {
      protocol.dispose();
    }
  });
});

/**
 * 64 次接纳额度是实例级的硬上限：保留完整重放拒绝，不做环形淘汰。
 * 回执与重开快照给出 `renewRequired`，客户端只能显式关闭重开；旧实例的命令不会落到新实例上。
 */
test("renews an exhausted settings section instance instead of reusing it", async () => {
  await withHarness(async (harness) => {
    const writes: unknown[] = [];
    const protocol = createProtocolNativePluginPage(() => harness.authority, {
      async writeHostPreferences(patch) {
        writes.push(patch);
        return true;
      },
    });
    try {
      const listing = { ...harness.client, kind: "listSections", pluginId: harness.pluginId };
      // 区块目录的刷新入口同时完成当前工作区装配；随后的 openSection 不再重复等待。
      await protocol.request(listing);
      await harness.regrant([
        DISPLAY_CAPABILITY,
        SECTION_CAPABILITY,
        SETTINGS_CAPABILITY,
        WRITE_CAPABILITY,
      ]);
      await harness.authority.invalidate([harness.pluginId]);
      const listed = await protocol.request(listing);
      assert.equal(listed.status, "listedSections");
      assert.equal(listed.sections.length, 1);
      const open = {
        ...harness.client,
        contributionId: "section",
        hostPreferencesWrite: true,
        kind: "openSection",
        pluginId: harness.pluginId,
      } as const;
      const opened = await protocol.request(open);
      assert.equal(opened.status, "openedSection");
      assert.deepEqual(opened.instance.allowedActions, ["save"]);
      const { instanceId } = opened.instance;
      const invoke = (commandId: string, target = instanceId) => protocol.request({
        ...harness.client,
        actionId: "save",
        commandId,
        input: { "appearance.theme": "dark" },
        instanceId: target,
        kind: "invokeSection",
      });
      const command = (index: number) => index.toString(16).padStart(32, "0");
      // 前 63 次只回状态，第 64 次自己的结果回执就带上续期信号。
      for (let index = 0; index < 63; index += 1) {
        assert.deepEqual(await invoke(command(index)), { outcome: "ok", status: "sectionAction" });
      }
      assert.deepEqual(await invoke(command(63)), {
        outcome: "ok",
        renewRequired: true,
        status: "sectionAction",
      });
      // 额度满后实例保持只读：不执行，也不淘汰已记录的命令。
      assert.deepEqual(await invoke("f".repeat(32)), {
        outcome: "rejected",
        renewRequired: true,
        status: "sectionAction",
      });
      assert.deepEqual(await invoke(command(0)), { outcome: "ok", status: "sectionAction" });
      assert.deepEqual(await invoke(command(63)), { outcome: "ok", renewRequired: true, status: "sectionAction" });
      assert.equal(writes.length, 64);
      // 重复打开命中额度用尽的实例时，首帧快照也声明需要续期。
      const reused = await protocol.request(open);
      assert.equal(reused.status, "openedSection");
      assert.equal(reused.instance.instanceId, instanceId);
      assert.equal(reused.instance.renewRequired, true);
      // 客户端显式重开：先用现有 close 路由摘除旧实例，再打开得到新实例 ID。
      assert.deepEqual(
        await protocol.request({ ...harness.client, instanceId, kind: "close" }),
        { status: "closed" },
      );
      const renewed = await protocol.request(open);
      assert.equal(renewed.status, "openedSection");
      assert.notEqual(renewed.instance.instanceId, instanceId);
      assert.deepEqual(renewed.instance.allowedActions, ["save"]);
      assert.equal(Object.hasOwn(renewed.instance, "renewRequired"), false);
      // 旧实例的命令不会在新实例上执行，新实例从自己的额度重新计数。
      assert.deepEqual(await invoke("e".repeat(32)), { outcome: "rejected", status: "sectionAction" });
      assert.deepEqual(await invoke("d".repeat(32), renewed.instance.instanceId), {
        outcome: "ok",
        status: "sectionAction",
      });
      assert.equal(writes.length, 65);
    } finally {
      protocol.dispose();
    }
  });
});

test("discovers workspace sections by slot and preserves attachment isolation", async () => {
  await withHarness(async (harness) => {
    const protocol = createProtocolNativePluginPage(() => harness.authority);
    const slot = "workspace.git.actions";
    const list = { ...harness.client, kind: "listSections", slot };
    const open = { ...harness.client, kind: "openSection", slot, pluginId: harness.pluginId, contributionId: "git-section" };
    try {
      assert.deepEqual(await protocol.request(list), { status: "listedSections", sections: [] });
      await harness.regrant([GIT_SECTION_CAPABILITY]);
      const result = await protocol.request(list);
      assert.equal(result.status, "listedSections");
      assert.deepEqual(result.sections.map(({ contributionId }) => contributionId).sort(), ["git-section", "private-storage"]);
      const withoutSlot = await protocol.request({ ...open, slot: undefined });
      assert.equal(withoutSlot.status, "error");
      const opened = await protocol.request(open);
      assert.equal(opened.status, "openedSection");
      assert.equal(opened.instance.settingsEvents, false);
      assert.deepEqual(opened.instance.allowedActions, []);
      const close = { kind: "close", instanceId: opened.instance.instanceId };
      assert.equal((await protocol.request({ ...harness.otherClient, ...close })).status, "error");
      assert.equal((await protocol.request({ ...harness.client, ...close })).status, "closed");
    } finally {
      await protocol.dispose();
    }
  });
});

test("runs a scoped Git read using the workspace opened by the attachment", async () => {
  await withHarness(async (harness) => {
    const reads: unknown[] = [];
    const protocol = createProtocolNativePluginPage(() => harness.authority, {
      async readWorkspaceGit(workspace, input) {
        reads.push({ workspace, input });
        return { view: "status" };
      },
    });
    const open = { ...harness.client, kind: "openSection", slot: "workspace.git.actions", pluginId: harness.pluginId, contributionId: "git-section" };
    try {
      await harness.regrant([GIT_SECTION_CAPABILITY, GIT_RUN_CAPABILITY, GIT_READ_CAPABILITY]);
      const opened = await protocol.request(open);
      assert.equal(opened.status, "openedSection");
      assert.deepEqual(opened.instance.allowedActions, ["git"]);
      const invoke = { ...harness.client, kind: "invokeSection", instanceId: opened.instance.instanceId, actionId: "git", commandId: "f".repeat(32) };
      assert.deepEqual(await protocol.request({ ...invoke, ...harness.otherClient }), { status: "sectionAction", outcome: "rejected" });
      assert.deepEqual(await protocol.request(invoke), { status: "sectionAction", outcome: "ok" });
      assert.deepEqual(reads, [{ workspace: harness.client.workspace, input: { view: "status" } }]);
      await harness.revoke(GIT_READ_CAPABILITY.id);
      assert.deepEqual(await protocol.request({ ...invoke, commandId: "a".repeat(32) }), { status: "sectionAction", outcome: "rejected" });
    } finally {
      await protocol.dispose();
    }
  });
});

test("authorizes each private storage action in the workspace section", async () => {
  await withHarness(async (harness) => {
    await harness.regrant([GIT_SECTION_CAPABILITY, GIT_RUN_CAPABILITY, PRIVATE_READ, PRIVATE_WRITE]);
    const request = {
      ...harness.client, kind: "openSection", slot: "workspace.git.actions",
      pluginId: harness.pluginId, contributionId: "private-storage",
    };
    const disabled = createProtocolNativePluginPage(() => harness.authority);
    try {
      const result = await disabled.request(request);
      assert.equal(result.status, "openedSection");
      assert.deepEqual(result.instance.allowedActions, []);
    } finally {
      await disabled.dispose();
    }
    const enabled = createProtocolNativePluginPage(() => harness.authority, {
      capabilitySupported: (id) => id === PRIVATE_READ.id || id === PRIVATE_WRITE.id || getPluginUiCapability(id)?.supported === true,
    });
    try {
      const result = await enabled.request(request);
      assert.equal(result.status, "openedSection");
      assert.deepEqual(result.instance.allowedActions, [PRIVATE_READ.id, PRIVATE_WRITE.id]);
      for (const [actionId, commandId] of [[PRIVATE_WRITE.id, "a".repeat(32)], [PRIVATE_READ.id, "b".repeat(32)]]) {
        assert.deepEqual(await enabled.request({
          ...harness.client, kind: "invokeSection", instanceId: result.instance.instanceId, actionId, commandId,
        }), { status: "sectionAction", outcome: "ok" });
      }
      await harness.revoke(PRIVATE_WRITE.id);
      const readOnly = await enabled.request(request);
      assert.equal(readOnly.status, "openedSection");
      assert.deepEqual(readOnly.instance.allowedActions, [PRIVATE_READ.id]);
    } finally {
      await enabled.dispose();
    }
  });
});

test("dispatches file reads only from the file section with its independent grant", async () => {
  await withHarness(async (harness) => {
    const reads: unknown[] = [];
    const protocol = createProtocolNativePluginPage(() => harness.authority, {
      async readWorkspaceFiles(workspace, input) {
        reads.push({ workspace, input });
        return { status: "available", view: { kind: "list", path: "", query: null, entries: [], scanned: 0, truncated: false, nextCursor: null } };
      },
    });
    try {
      await harness.regrant([GIT_SECTION_CAPABILITY, GIT_RUN_CAPABILITY, FILES_READ_CAPABILITY]);
      const slot = "workspace.files.actions";
      const list = await protocol.request({ ...harness.client, kind: "listSections", slot });
      assert.equal(list.status, "listedSections");
      assert.deepEqual(list.sections.map(({ contributionId }) => contributionId), ["files-section"]);
      const open = { ...harness.client, kind: "openSection", slot, pluginId: harness.pluginId, contributionId: "files-section" };
      assert.equal((await protocol.request({ ...open, slot: "workspace.git.actions" })).status, "error");
      const opened = await protocol.request(open);
      assert.equal(opened.status, "openedSection");
      assert.deepEqual(opened.instance.allowedActions, ["files"]);
      const invoke = { ...harness.client, kind: "invokeSection", instanceId: opened.instance.instanceId, actionId: "files", commandId: "d".repeat(32) };
      assert.deepEqual(await protocol.request(invoke), { status: "sectionAction", outcome: "ok" });
      await harness.revoke(FILES_READ_CAPABILITY.id);
      assert.deepEqual(await protocol.request({ ...invoke, commandId: "e".repeat(32) }), { status: "sectionAction", outcome: "rejected" });
      assert.deepEqual(reads, [{ workspace: harness.client.workspace, input: { view: "list" } }]);
    } finally {
      await protocol.dispose();
    }
  });
});

test("opens the workspace watcher only for an authorized action and releases it on revoke", async () => {
  await withHarness(async (harness) => {
    const frames: string[] = [];
    let deliver!: () => void;
    const changed = new Promise<{ status: "changed"; revision: number }>((resolve) => {
      deliver = () => resolve({ status: "changed", revision: 3 });
    });
    let readStarted!: () => void;
    const readReached = new Promise<void>((resolve) => { readStarted = resolve; });
    let releaseSeen!: () => void;
    const released = new Promise<void>((resolve) => { releaseSeen = resolve; });
    const protocol = createProtocolNativePluginPage(() => harness.authority, {
      async readWorkspaceFiles() {
        readStarted();
        return { status: "available", view: { kind: "list", path: "", query: null, entries: [], scanned: 0, truncated: false, nextCursor: null } };
      },
      async workspaceChanges(request, signal) {
        assert.deepEqual(request.workspace, harness.client.workspace);
        frames.push(request.step);
        if (request.step === "subscribe") return { status: "subscribed", subscriptionId: "wc-fixture" };
        if (request.step === "release") { releaseSeen(); return { status: "released" }; }
        return frames.length === 2 ? changed : new Promise((resolve) => {
          signal.addEventListener("abort", () => resolve({ status: "released" }), { once: true });
        });
      },
    });
    try {
      await harness.regrant([GIT_SECTION_CAPABILITY, GIT_RUN_CAPABILITY]);
      const open = { ...harness.client, kind: "openSection", slot: "workspace.files.actions", pluginId: harness.pluginId, contributionId: "files-section" };
      const denied = await protocol.request(open);
      assert.equal(denied.status, "openedSection");
      assert.deepEqual(denied.instance.allowedActions, []);
      assert.deepEqual(frames, []);
      await harness.regrant([GIT_SECTION_CAPABILITY, GIT_RUN_CAPABILITY, FILES_READ_CAPABILITY]);
      const opened = await protocol.request(open);
      assert.equal(opened.status, "openedSection");
      assert.deepEqual(frames, []);
      const request = protocol.request({ ...harness.client, kind: "invokeSection", instanceId: opened.instance.instanceId, actionId: "files", commandId: "b".repeat(32), input: { waitForChange: true } });
      await readReached;
      deliver();
      assert.deepEqual(await request, { status: "sectionAction", outcome: "ok" });
      await harness.revoke(FILES_READ_CAPABILITY.id);
      await released;
      assert.deepEqual(frames, ["subscribe", "next", "next", "release"]);
    } finally {
      await protocol.dispose();
    }
  });
});

test("routes task views through only the workspace section's independently granted reader", async () => {
  await withHarness(async (harness) => {
    const reads: unknown[] = [];
    const protocol = createProtocolNativePluginPage(() => harness.authority, {
      workspaceTaskReaders: Object.fromEntries([TODOS_READ_CAPABILITY.id, AUTOMATIONS_READ_CAPABILITY.id].map((id) => [id,
        async (workspace: unknown, input: unknown) => {
          reads.push({ id, workspace, input });
          return { status: "available", view: { kind: "list", total: 0, items: [], truncated: false } };
        },
      ])),
    });
    try {
      await harness.regrant([GIT_SECTION_CAPABILITY, GIT_RUN_CAPABILITY, TODOS_READ_CAPABILITY]);
      const open = (id: "todos" | "automations") => protocol.request({
        ...harness.client, kind: "openSection", slot: `workspace.${id}.actions`, pluginId: harness.pluginId, contributionId: id,
      });
      const todos = await open("todos");
      assert.equal(todos.status, "openedSection");
      assert.deepEqual(todos.instance.allowedActions, ["todos"]);
      const blocked = await open("automations");
      assert.equal(blocked.status, "openedSection");
      assert.deepEqual(blocked.instance.allowedActions, []);
      const invoke = (id: string, actionId: string) => protocol.request({
        ...harness.client, kind: "invokeSection", instanceId: id, actionId, commandId: "a".repeat(32),
      });
      assert.deepEqual(await invoke(blocked.instance.instanceId, "automations"), { status: "sectionAction", outcome: "rejected" });
      assert.deepEqual(await invoke(todos.instance.instanceId, "todos"), { status: "sectionAction", outcome: "ok" });
      await harness.regrant([GIT_SECTION_CAPABILITY, GIT_RUN_CAPABILITY, AUTOMATIONS_READ_CAPABILITY]);
      const automations = await open("automations");
      assert.equal(automations.status, "openedSection");
      assert.deepEqual(await invoke(automations.instance.instanceId, "automations"), { status: "sectionAction", outcome: "ok" });
      assert.deepEqual(reads, [TODOS_READ_CAPABILITY.id, AUTOMATIONS_READ_CAPABILITY.id].map((id) => ({
        id, workspace: harness.client.workspace, input: { view: "list" },
      })));
    } finally {
      await protocol.dispose();
    }
  });
});

/**
 * 直接写帧（`workspace.todos.complete`）：一次调用只写一次。
 *
 * 覆盖 `docs/specs/picode-native-plugin-task-services.md` 的 CLI 接线：归属、`commandId` 一次性
 * 去重与写授权复核都在发帧前完成，载荷正好是表单声明的 `todoId`，不经过 runner 也不读 hostRead。
 */
test("completes a workspace todo through the direct write frame once per commandId", async () => {
  await withHarness(async (harness) => {
    const writes: Array<{ todoId: string; workspace: unknown }> = [];
    const protocol = createProtocolNativePluginPage(() => harness.authority, {
      async writeWorkspaceTodo(workspace, todoId) {
        writes.push({ todoId, workspace });
        return { status: "completed", view: COMPLETED_TODO_VIEW };
      },
    });
    const open = { ...harness.client, kind: "openSection", slot: "workspace.todos.actions", pluginId: harness.pluginId, contributionId: "todos-complete" };
    const rejected = { status: "sectionAction", outcome: "rejected" };
    try {
      // 完成动作是独立的一条 write 授权，与读授权并列发布。
      assert.equal(getPluginUiCapability(TODOS_COMPLETE_CAPABILITY.id)?.access, "write");
      assert.equal(getPluginUiCapability(TODOS_COMPLETE_CAPABILITY.id)?.scope, "workspace");
      // 读授权不得顺带让完成动作可用：没有写授权时区块能打开，但可用动作为空。
      await harness.regrant([GIT_SECTION_CAPABILITY, GIT_RUN_CAPABILITY, TODOS_READ_CAPABILITY]);
      const denied = await protocol.request(open);
      assert.equal(denied.status, "openedSection");
      assert.deepEqual(denied.instance.allowedActions, []);
      await harness.regrant([GIT_SECTION_CAPABILITY, GIT_RUN_CAPABILITY, TODOS_COMPLETE_CAPABILITY]);
      const opened = await protocol.request(open);
      assert.equal(opened.status, "openedSection");
      // 贡献没有 runner：直接写不依赖执行授权，也不占用 runner 子进程。
      assert.deepEqual(opened.instance.allowedActions, ["complete"]);
      const invoke = { ...harness.client, kind: "invokeSection", instanceId: opened.instance.instanceId, actionId: "complete", commandId: "1".repeat(32) };
      // 归属：别的连接（另一个工作区的附件）提交不到这个实例。
      assert.deepEqual(await protocol.request({ ...invoke, ...harness.otherClient, input: { todoId: "todo-1" } }), rejected);
      // 载荷：正好一个表单声明的 `todoId`；缺、多、类型不对都不进入写帧，也不消耗 commandId。
      for (const input of [undefined, {}, { id: "todo-1" }, { title: "Todo", todoId: "todo-1" }, { todoId: 1 }, { todoId: "" }, "todo-1"]) {
        assert.deepEqual(await protocol.request({ ...invoke, input }), rejected, JSON.stringify(input));
      }
      assert.deepEqual(writes, []);
      assert.deepEqual(await protocol.request({ ...invoke, input: { todoId: "todo-1" } }), { status: "sectionAction", outcome: "ok" });
      // `commandId` 在副作用之前消费：重放同一帧不再写第二次。
      const second = { ...invoke, commandId: "2".repeat(32), input: { todoId: "todo-2" } };
      assert.deepEqual(await protocol.request(second), { status: "sectionAction", outcome: "ok" });
      assert.deepEqual(await protocol.request(second), { status: "sectionAction", outcome: "ok" });
      assert.deepEqual(writes, [
        { todoId: "todo-1", workspace: harness.client.workspace },
        { todoId: "todo-2", workspace: harness.client.workspace },
      ]);
      // 撤权后同一实例不再提交，也不产生新的写帧。
      await harness.revoke(TODOS_COMPLETE_CAPABILITY.id);
      assert.deepEqual(await protocol.request({ ...invoke, commandId: "3".repeat(32), input: { todoId: "todo-3" } }), rejected);
      assert.equal(writes.length, 2);
    } finally {
      await protocol.dispose();
    }
  });
});

test("aborts an in-flight todo write when its grant is revoked", async () => {
  await withHarness(async (harness) => {
    const port = blockedWritePort();
    const protocol = createProtocolNativePluginPage(() => harness.authority, { writeWorkspaceTodo: port.write });
    try {
      await harness.regrant([GIT_SECTION_CAPABILITY, GIT_RUN_CAPABILITY, TODOS_COMPLETE_CAPABILITY]);
      const opened = await protocol.request({ ...harness.client, kind: "openSection", slot: "workspace.todos.actions", pluginId: harness.pluginId, contributionId: "todos-complete" });
      assert.equal(opened.status, "openedSection", JSON.stringify(opened));
      const pending = protocol.request({ ...harness.client, kind: "invokeSection", instanceId: opened.instance.instanceId, actionId: "complete", commandId: "a".repeat(32), input: { todoId: "todo-1" } });
      await port.reached;
      await harness.revoke(TODOS_COMPLETE_CAPABILITY.id);
      // 撤权立刻取消在途写帧：CLI 不再等这一次往返。
      assert.equal(port.signals.length, 1);
      assert.equal(port.signals[0]?.aborted, true);
      port.fail(new Error("Aborted"));
      assert.deepEqual(await pending, { status: "sectionAction", outcome: "rejected" });
      assert.equal(port.signals.length, 1);
    } finally {
      await protocol.dispose();
    }
  });
});

test("drops an in-flight todo write when the attachment detaches", async () => {
  await withHarness(async (harness) => {
    const port = blockedWritePort();
    const protocol = createProtocolNativePluginPage(() => harness.authority, { writeWorkspaceTodo: port.write });
    try {
      await harness.regrant([GIT_SECTION_CAPABILITY, GIT_RUN_CAPABILITY, TODOS_COMPLETE_CAPABILITY]);
      const opened = await protocol.request({ ...harness.client, kind: "openSection", slot: "workspace.todos.actions", pluginId: harness.pluginId, contributionId: "todos-complete" });
      assert.equal(opened.status, "openedSection", JSON.stringify(opened));
      const pending = protocol.request({ ...harness.client, kind: "invokeSection", instanceId: opened.instance.instanceId, actionId: "complete", commandId: "b".repeat(32), input: { todoId: "todo-1" } });
      await port.reached;
      harness.detach();
      assert.equal(port.signals[0]?.aborted, true);
      // 端口即使无视取消信号，回执前的绑定复核也会丢弃这次结果，不补发第二帧。
      port.finish({ status: "completed", view: COMPLETED_TODO_VIEW });
      assert.deepEqual(await pending, { status: "sectionAction", outcome: "rejected" });
      assert.equal(port.signals.length, 1);
    } finally {
      await protocol.dispose();
    }
  });
});

test("reads projects only from the authorized project row with an empty selector", async () => {
  await withHarness(async (harness) => {
    let reads = 0;
    const protocol = createProtocolNativePluginPage(() => harness.authority, {
      async readProjects() { reads++; return { projects: [], revision: 1, truncated: false }; },
    });
    try {
      const open = { ...harness.client, kind: "openSection", slot: "project.row", pluginId: harness.pluginId, contributionId: "projects" };
      await harness.regrant([GIT_SECTION_CAPABILITY, GIT_RUN_CAPABILITY]);
      const denied = await protocol.request(open);
      assert.equal(denied.status, "openedSection");
      assert.deepEqual(denied.instance.allowedActions, []);
      await harness.regrant([GIT_SECTION_CAPABILITY, GIT_RUN_CAPABILITY, PROJECTS_READ_CAPABILITY]);
      const opened = await protocol.request(open);
      assert.equal(opened.status, "openedSection");
      assert.deepEqual(opened.instance.allowedActions, ["projects"]);
      const invoke = { ...harness.client, kind: "invokeSection", instanceId: opened.instance.instanceId, actionId: "projects" };
      assert.deepEqual(await protocol.request({ ...invoke, commandId: "b".repeat(32), input: { workspacePath: "/ignored" } }), { status: "sectionAction", outcome: "error" });
      assert.equal(reads, 0);
      assert.deepEqual(await protocol.request({ ...invoke, commandId: "c".repeat(32) }), { status: "sectionAction", outcome: "ok" });
      assert.equal(reads, 1);
      await harness.revoke(PROJECTS_READ_CAPABILITY.id);
      assert.deepEqual(await protocol.request({ ...invoke, commandId: "d".repeat(32) }), { status: "sectionAction", outcome: "rejected" });
      assert.equal(reads, 1);
    } finally {
      await protocol.dispose();
    }
  });
});

test("does not wire the project page read when the catalog marks it unsupported", async () => {
  await withHarness(async (harness) => {
    let pages = 0;
    const protocol = createProtocolNativePluginPage(() => harness.authority, {
      capabilitySupported: (id) => id !== PROJECTS_LIST_CAPABILITY.id && getPluginUiCapability(id)?.supported === true,
      async readProjectsPage() {
        pages++;
        return { status: "page", view: { hasMore: false, offset: 0, projects: [], revision: 3 } };
      },
    });
    try {
      await harness.regrant([GIT_SECTION_CAPABILITY, GIT_RUN_CAPABILITY, PROJECTS_LIST_CAPABILITY]);
      const open = { ...harness.client, kind: "openSection", slot: "project.row", pluginId: harness.pluginId, contributionId: "projects-page" };
      const opened = await protocol.request(open);
      assert.equal(opened.status, "openedSection");
      // 授权已批准也不能绕过公开目录的 `supported: false`：动作不可用，读口不被调用。
      assert.deepEqual(opened.instance.allowedActions, []);
      const invoke = await protocol.request({
        ...harness.client,
        actionId: "projects-page",
        commandId: "e".repeat(32),
        input: { offset: 0, revision: 3 },
        instanceId: opened.instance.instanceId,
        kind: "invokeSection",
      });
      assert.deepEqual(invoke, { outcome: "rejected", status: "sectionAction" });
      assert.equal(pages, 0);
    } finally {
      await protocol.dispose();
    }
  });
});

test("forwards the explicit page selector once the catalog declares projects.list", async () => {
  await withHarness(async (harness) => {
    const pages: unknown[] = [];
    const protocol = createProtocolNativePluginPage(() => harness.authority, {
      async readProjectsPage(page) {
        pages.push(page);
        return { status: "page", view: { hasMore: true, nextOffset: 1, offset: 0, projects: [{ kind: "local", memberId: "member-alpha" }], revision: 3 } };
      },
    });
    try {
      await harness.regrant([GIT_SECTION_CAPABILITY, GIT_RUN_CAPABILITY, PROJECTS_LIST_CAPABILITY]);
      const opened = await protocol.request({
        ...harness.client, contributionId: "projects-page", kind: "openSection", pluginId: harness.pluginId, slot: "project.row",
      });
      assert.equal(opened.status, "openedSection");
      assert.deepEqual(opened.instance.allowedActions, ["projects-page"]);
      const invoke = { ...harness.client, actionId: "projects-page", instanceId: opened.instance.instanceId, kind: "invokeSection" };
      // 选择器只选修订号与页位置：本来就不带工作区、附件、成员或路径。
      assert.deepEqual(
        await protocol.request({ ...invoke, commandId: "f".repeat(32), input: { offset: 0, revision: 3 } }),
        { outcome: "ok", status: "sectionAction" },
      );
      assert.deepEqual(pages, [{ offset: 0, revision: 3 }]);
      // 多带目标字段的伪造选择器不进入读口，也不发帧。
      assert.deepEqual(
        await protocol.request({ ...invoke, commandId: "a".repeat(32), input: { memberId: "member-alpha", offset: 0, revision: 3 } }),
        { outcome: "error", status: "sectionAction" },
      );
      assert.equal(pages.length, 1);
    } finally {
      await protocol.dispose();
    }
  });
});

test("subscribes the project row to the project catalog change event", async () => {
  await withHarness(async (harness) => {
    const port = changePort();
    let reads = 0;
    const protocol = createProtocolNativePluginPage(() => harness.authority, {
      workspaceChanges: port.request,
      async readProjects() { reads++; return { projects: [], revision: 1, truncated: false }; },
    });
    try {
      await harness.regrant([GIT_SECTION_CAPABILITY, GIT_RUN_CAPABILITY, PROJECTS_READ_CAPABILITY]);
      const opened = await protocol.request({
        ...harness.client, contributionId: "projects-watch", kind: "openSection", pluginId: harness.pluginId, slot: "project.row",
      });
      assert.equal(opened.status, "openedSection", JSON.stringify(opened));
      const pending = protocol.request({
        ...harness.client,
        actionId: "projects-watch",
        commandId: randomBytes(16).toString("hex"),
        instanceId: opened.instance.instanceId,
        kind: "invokeSection",
      });
      await until(() => port.inFlight.length === 1, "project catalog change receive");
      // 目录行只订阅目录事件，且用本次附件认证过的工作区。
      assert.deepEqual(port.events("subscribe"), ["projects.changed"]);
      for (const request of port.requests) assert.deepEqual(request.workspace, harness.client.workspace);
      // 空选择器的读取不受影响，停等只由目录变更结束。
      await until(() => reads === 1, "project catalog read");
      port.deliver("projects.changed", 3);
      assert.deepEqual(await pending, { outcome: "ok", status: "sectionAction" });
    } finally {
      await protocol.dispose();
    }
  });
});

test("binds session.list to the workspace of the session row", async () => {
  await withHarness(async (harness) => {
    const reads: unknown[] = [];
    const protocol = createProtocolNativePluginPage(() => harness.authority, {
      async readSessionList(workspace, input) {
        reads.push({ workspace, input });
        return { status: "available", view: { kind: "timeline", items: [], offset: 2, total: 0, hasMore: false } };
      },
    });
    try {
      await harness.regrant([GIT_SECTION_CAPABILITY, GIT_RUN_CAPABILITY, SESSION_LIST_CAPABILITY]);
      const opened = await protocol.request({ ...harness.client, kind: "openSection", slot: "session.row", pluginId: harness.pluginId, contributionId: "session-list" });
      assert.equal(opened.status, "openedSection");
      assert.deepEqual(opened.instance.allowedActions, ["session-list"]);
      assert.deepEqual(await protocol.request({ ...harness.client, kind: "invokeSection", instanceId: opened.instance.instanceId, actionId: "session-list", commandId: "e".repeat(32) }), { status: "sectionAction", outcome: "ok" });
      assert.deepEqual(reads, [{ workspace: harness.client.workspace, input: { kind: "timeline", offset: 2, limit: 1 } }]);
    } finally {
      await protocol.dispose();
    }
  });
});

test("freezes the selected session on the session row only with an exact active workspace lease", async () => {
  await withHarness(async (harness) => {
    const reads: unknown[] = [];
    const protocol = createProtocolNativePluginPage(() => harness.authority, {
      async readSessionList(workspace, input) {
        reads.push({ workspace, input });
        return { status: "available", view: { kind: "timeline", items: [], offset: 2, total: 0, hasMore: false } };
      },
    });
    const open = (sessionId?: string) => ({
      ...harness.client,
      kind: "openSection" as const,
      slot: "session.row" as const,
      pluginId: harness.pluginId,
      contributionId: "session-list",
      ...(sessionId === undefined ? {} : { sessionId }),
    });
    try {
      await harness.regrant([GIT_SECTION_CAPABILITY, GIT_RUN_CAPABILITY, SESSION_LIST_CAPABILITY]);
      // 没有活动租约：带目标的打开一律拒绝，不签发只带部分目标的实例。
      assert.equal(outcomeCode(await protocol.request(open("session-1"))), "plugin_page_instance_detached");
      // 同一会话的租约登记在另一个工作区 key 上：工作区身份不匹配，同样不签发。
      const otherWorkspaceRelease = harness.authority.openSessionScope({
        reason: "open",
        sessionId: "session-1",
        workspaceKey: harness.otherWorkspacePath,
        workspacePath: harness.otherWorkspacePath,
      });
      assert.equal(outcomeCode(await protocol.request(open("session-1"))), "plugin_page_instance_detached");
      otherWorkspaceRelease?.();

      const release = harness.authority.openSessionScope({
        reason: "open",
        sessionId: "session-1",
        workspaceKey: harness.workspacePath,
        workspacePath: harness.workspacePath,
      });
      const frozen = await protocol.request(open("session-1"));
      assert.equal(frozen.status, "openedSection");
      // 同一选中行重复打开复用实例；动作帧与输入不带目标，读取仍只绑定工作区。
      const again = await protocol.request(open("session-1"));
      assert.equal(again.status, "openedSection");
      assert.equal(again.instance.instanceId, frozen.instance.instanceId);
      assert.deepEqual(await protocol.request({
        ...harness.client,
        kind: "invokeSection",
        instanceId: frozen.instance.instanceId,
        actionId: "session-list",
        commandId: "f".repeat(32),
        input: { sessionId: "session-2" },
      }), { status: "sectionAction", outcome: "ok" });
      assert.deepEqual(reads, [{ workspace: harness.client.workspace, input: { kind: "timeline", offset: 2, limit: 1 } }]);

      // 旧的只展示打开不会拿到带目标的实例：换了目标就重新签发，不并行留两份。
      const displayOnly = await protocol.request(open());
      assert.equal(displayOnly.status, "openedSection");
      assert.notEqual(displayOnly.instance.instanceId, frozen.instance.instanceId);
      const secondRelease = harness.authority.openSessionScope({
        reason: "open",
        sessionId: "session-2",
        workspaceKey: harness.workspacePath,
        workspacePath: harness.workspacePath,
      });
      const second = await protocol.request(open("session-2"));
      assert.equal(second.status, "openedSection");
      assert.notEqual(second.instance.instanceId, displayOnly.instance.instanceId);
      const frozenAgain = await protocol.request(open("session-1"));
      assert.equal(frozenAgain.status, "openedSection");

      // 会话 owner 结束：只摘除冻结该会话的实例，其它会话的租约不受影响。
      release?.();
      assert.deepEqual(await protocol.request({
        ...harness.client,
        kind: "invokeSection",
        instanceId: frozenAgain.instance.instanceId,
        actionId: "session-list",
        commandId: "a".repeat(32),
      }), { status: "sectionAction", outcome: "rejected" });
      assert.equal(outcomeCode(await protocol.request(open("session-1"))), "plugin_page_instance_detached");
      const reopenedSecond = await protocol.request(open("session-2"));
      assert.equal(reopenedSecond.status, "openedSection");
      secondRelease?.();
    } finally {
      await protocol.dispose();
    }
  });
});

test("rejects a selected session outside a session row open and keeps command frames target-free", async () => {
  await withHarness(async (harness) => {
    await harness.regrant([GIT_SECTION_CAPABILITY, GIT_RUN_CAPABILITY, SESSION_LIST_CAPABILITY]);
    const protocol = createProtocolNativePluginPage(() => harness.authority);
    const release = harness.authority.openSessionScope({
      reason: "open",
      sessionId: "session-1",
      workspaceKey: harness.workspacePath,
      workspacePath: harness.workspacePath,
    });
    try {
      const wrongSlot = {
        ...harness.client,
        kind: "openSection",
        slot: "workspace.git.actions",
        pluginId: harness.pluginId,
        contributionId: "git-section",
        sessionId: "session-1",
      };
      assert.equal(outcomeCode(await protocol.request(wrongSlot)), "plugin_page_instance_invalid");
      // 直接调用实例注册表也做同一层槽位检查，不依赖上层 schema。
      assert.equal(outcomeCode(await harness.instances.openSection({
        ...harness.client,
        slot: "workspace.git.actions",
        pluginId: harness.pluginId,
        contributionId: "git-section",
        sessionId: "session-1",
      })), "plugin_page_instance_invalid");
      const opened = await protocol.request({
        ...harness.client,
        kind: "openSection",
        slot: "session.row",
        pluginId: harness.pluginId,
        contributionId: "session-list",
        sessionId: "session-1",
      });
      assert.equal(opened.status, "openedSection");
      // 动作帧不能携带目标：多一个 sessionId 就整帧拒绝。
      assert.equal(outcomeCode(await protocol.request({
        ...harness.client,
        kind: "invokeSection",
        instanceId: opened.instance.instanceId,
        actionId: "session-list",
        commandId: "b".repeat(32),
        sessionId: "session-1",
      })), "plugin_page_instance_invalid");
    } finally {
      release?.();
      await protocol.dispose();
    }
  });
});

test("freezes the selected project member on the project menu and keeps frames target-free", async () => {
  await withHarness(async (harness) => {
    let reads = 0;
    const protocol = createProtocolNativePluginPage(() => harness.authority, {
      async readProjects() {
        reads += 1;
        return { projects: [{ memberId: "member-alpha", kind: "local" }], revision: 1, truncated: false };
      },
    });
    const open = (memberId?: string) => ({
      ...harness.client,
      kind: "openSection" as const,
      slot: "project.menu" as const,
      pluginId: harness.pluginId,
      contributionId: "project-menu",
      ...(memberId === undefined ? {} : { memberId }),
    });
    try {
      await harness.regrant([GIT_SECTION_CAPABILITY, GIT_RUN_CAPABILITY, PROJECTS_READ_CAPABILITY]);
      // 旧客户端不带成员目标仍然有效：打开的是不带目标的菜单贡献实例。
      const displayOnly = await protocol.request(open());
      assert.equal(displayOnly.status, "openedSection");
      assert.deepEqual(displayOnly.instance.allowedActions, ["project-menu"]);
      // 冻结成员后才签发实例：与不带目标的打开不是同一个实例。
      const frozen = await protocol.request(open("member-alpha"));
      assert.equal(frozen.status, "openedSection");
      assert.notEqual(frozen.instance.instanceId, displayOnly.instance.instanceId);
      // 同一成员重复打开复用实例。
      const again = await protocol.request(open("member-alpha"));
      assert.equal(again.instance.instanceId, frozen.instance.instanceId);
      // 动作帧与输入不带目标：读帧仍是严格空选择器，插件看不到成员。
      assert.deepEqual(await protocol.request({
        ...harness.client,
        actionId: "project-menu",
        commandId: "c".repeat(32),
        instanceId: frozen.instance.instanceId,
        kind: "invokeSection",
      }), { status: "sectionAction", outcome: "ok" });
      assert.equal(reads, 1);
      // 换成员重新签发：旧实例不再复用，也不再接受动作。
      const second = await protocol.request(open("member-beta"));
      assert.equal(second.status, "openedSection");
      assert.notEqual(second.instance.instanceId, frozen.instance.instanceId);
      assert.deepEqual(await protocol.request({
        ...harness.client,
        actionId: "project-menu",
        commandId: "d".repeat(32),
        instanceId: frozen.instance.instanceId,
        kind: "invokeSection",
      }), { status: "sectionAction", outcome: "rejected" });
      assert.equal(reads, 1);
    } finally {
      await protocol.dispose();
    }
  });
});

test("rejects a selected project member outside a project menu open", async () => {
  await withHarness(async (harness) => {
    await harness.regrant([GIT_SECTION_CAPABILITY, GIT_RUN_CAPABILITY, PROJECTS_READ_CAPABILITY]);
    const protocol = createProtocolNativePluginPage(() => harness.authority);
    const open = (memberId: string, slot: "project.menu" | "project.row" = "project.menu") => ({
      ...harness.client,
      kind: "openSection" as const,
      slot,
      pluginId: harness.pluginId,
      contributionId: slot === "project.menu" ? "project-menu" : "projects",
      memberId,
    });
    try {
      // 别的槽位带成员目标整帧拒绝，不降级成不带目标的打开。
      assert.equal(outcomeCode(await protocol.request(open("member-alpha", "project.row"))), "plugin_page_instance_invalid");
      // 直接调用实例注册表也做同一层槽位检查，不依赖上层 schema。
      assert.equal(outcomeCode(await harness.instances.openSection(open("member-alpha", "project.row"))), "plugin_page_instance_invalid");
      // 空白值与超长值都拒绝。
      assert.equal(outcomeCode(await protocol.request(open("   "))), "plugin_page_instance_invalid");
      assert.equal(
        outcomeCode(await protocol.request(open("m".repeat(NATIVE_PLUGIN_PROJECTS_LIMITS.maxMemberIdChars + 1)))),
        "plugin_page_instance_invalid",
      );
      // 独立页面不能携带成员目标。
      assert.equal(outcomeCode(await protocol.request({
        ...harness.client, contributionId: "board", kind: "open", memberId: "member-alpha", pluginId: harness.pluginId,
      })), "plugin_page_instance_invalid");
      const opened = await protocol.request(open("member-alpha"));
      assert.equal(opened.status, "openedSection");
      // 动作帧带上目标同样整帧拒绝。
      assert.equal(outcomeCode(await protocol.request({
        ...harness.client,
        actionId: "project-menu",
        commandId: "e".repeat(32),
        instanceId: opened.instance.instanceId,
        kind: "invokeSection",
        memberId: "member-alpha",
      })), "plugin_page_instance_invalid");
    } finally {
      await protocol.dispose();
    }
  });
});

test("reads public model information with a grant independent of the settings lease", async () => {
  await withHarness(async (harness) => {
    await harness.revoke(SETTINGS_CAPABILITY.id);
    await harness.regrant([DISPLAY_CAPABILITY, SECTION_CAPABILITY, EXECUTION_CAPABILITY, MODELS_CAPABILITY]);
    const protocol = createProtocolNativePluginPage(() => harness.authority);
    try {
      const opened = await protocol.request({ ...harness.client, pluginId: harness.pluginId, contributionId: "section", kind: "openSection" });
      assert.equal(opened.status, "openedSection");
      assert.deepEqual(opened.instance.allowedActions, ["models"]);
      const target = { ...harness.client, instanceId: opened.instance.instanceId };
      assert.equal(protocol.settings({ ...target, action: "subscribe" }).status, "unavailable");
      const invoke = { ...target, kind: "invokeSection", actionId: "models", commandId: "d".repeat(32) };
      assert.deepEqual(await protocol.request(invoke), { status: "sectionAction", outcome: "ok" });
      await harness.revoke(MODELS_CAPABILITY.id);
      assert.deepEqual(await protocol.request({ ...invoke, commandId: "e".repeat(32) }), { status: "sectionAction", outcome: "rejected" });
    } finally {
      await protocol.dispose();
    }
  });
});

test("revokes a live section runner and issues a fresh read lease under the remaining grant", async () => {
  await withHarness(async (harness) => {
    const grants = [DISPLAY_CAPABILITY, SECTION_CAPABILITY, SETTINGS_CAPABILITY, EXECUTION_CAPABILITY];
    await harness.regrant(grants);
    const protocol = createProtocolNativePluginPage(() => harness.authority);
    try {
      const target = { ...harness.client, pluginId: harness.pluginId, contributionId: "section" };
      const opened = await protocol.request({ ...target, kind: "openSection" });
      assert.equal(opened.status, "openedSection");
      assert.deepEqual(opened.instance.allowedActions, ["read"]);
      const { instanceId } = opened.instance;
      const settings = { ...harness.client, instanceId };
      const invoke = { ...settings, kind: "invokeSection", actionId: "read", commandId: "a".repeat(32) };
      assert.deepEqual(await protocol.request(invoke), { status: "sectionAction", outcome: "ok" });
      assert.equal(protocol.settings({ ...settings, action: "subscribe" }).status, "subscribed");
      assert.equal(protocol.settings({ ...settings, action: "offer", event: settingsEvent(1) }).status, "delivery");
      await harness.revoke(EXECUTION_CAPABILITY.id);
      assert.deepEqual(await protocol.request({ ...invoke, commandId: "b".repeat(32) }), { status: "sectionAction", outcome: "rejected" });
      assert.equal(protocol.settings({ ...settings, action: "ack", sequence: 1 }).status, "unavailable");
      const readOnly = await protocol.request({ ...target, kind: "openSection" });
      assert.equal(readOnly.status, "openedSection");
      assert.notEqual(readOnly.instance.instanceId, instanceId);
      assert.deepEqual(readOnly.instance.allowedActions, []);
      const readOnlySettings = { ...settings, instanceId: readOnly.instance.instanceId };
      assert.equal(protocol.settings({ ...readOnlySettings, action: "subscribe" }).status, "subscribed");
      assert.equal(protocol.settings({ ...readOnlySettings, action: "offer", event: settingsEvent(2) }).status, "delivery");
      await harness.revoke(SETTINGS_CAPABILITY.id);
      assert.equal(protocol.settings({ ...readOnlySettings, action: "subscribe" }).status, "unavailable");
      await harness.regrant(grants);
      const reopened = await protocol.request({ ...target, kind: "openSection" });
      assert.equal(reopened.status, "openedSection");
      assert.notEqual(reopened.instance.instanceId, instanceId);
      assert.equal(protocol.settings({ ...settings, instanceId: reopened.instance.instanceId, action: "subscribe" }).status, "subscribed");
    } finally {
      await protocol.dispose();
    }
  });
});

test("subscribes only for a live page that declares read and changed and holds the grant", async () => {
  await withHarness(async (harness) => {
    const board = await openPage(harness, "board");
    assert.deepEqual(subscribe(harness, board), { status: "subscribed" });
    // 重复订阅沿用同一份租约，不重签绑定，也不清空队列。
    assert.deepEqual(subscribe(harness, board), { status: "subscribed" });

    for (const contributionId of ["display-only", "read-only"]) {
      const page = await openPage(harness, contributionId);
      assert.deepEqual(subscribe(harness, page), { status: "unavailable" }, contributionId);
      assert.deepEqual(offer(harness, page, 1), { status: "unavailable" }, contributionId);
    }

    // 声明齐全但只授予展示能力：读取绑定签发失败，租约不开启。
    const denied = await openPage(harness, "pending", `${DENIED_PLUGIN_NAME}@${MARKETPLACE}`);
    assert.deepEqual(subscribe(harness, denied), { status: "unavailable" });
  });
});

test("keeps one frame in flight and only the latest pending snapshot", async () => {
  await withHarness(async (harness) => {
    const board = await openPage(harness, "board");
    subscribe(harness, board);

    assert.deepEqual(offer(harness, board, 1), {
      payload: settingsEvent(1),
      sequence: 1,
      status: "delivery",
    });
    // 在途期间只保留最新一份：修订 2 先排队，修订 3 替换它，旧修订直接丢弃。
    assert.deepEqual(offer(harness, board, 2), { status: "idle" });
    assert.deepEqual(offer(harness, board, 3), { status: "idle" });
    assert.deepEqual(offer(harness, board, 1), { status: "idle" });

    // ACK 释放槽位后才放行排队快照；序号按租约单调分配。
    assert.deepEqual(ack(harness, board, 1), {
      payload: settingsEvent(3),
      sequence: 2,
      status: "delivery",
    });
    assert.deepEqual(offer(harness, board, 4), { status: "idle" });
    assert.deepEqual(ack(harness, board, 2), {
      payload: settingsEvent(4),
      sequence: 3,
      status: "delivery",
    });
    assert.deepEqual(ack(harness, board, 3), { status: "idle" });
    // 重复 ACK 与空队列都是 no-op，不下发任何帧。
    assert.deepEqual(ack(harness, board, 3), { status: "idle" });
  });
});

test("delivers the first revision zero snapshot and drops later stale revisions", async () => {
  await withHarness(async (harness) => {
    const board = await openPage(harness, "board");
    subscribe(harness, board);

    // 修订号从 0 开始也算有效首帧：起始水位是 -1，不是 0。
    assert.deepEqual(offer(harness, board, 0), {
      payload: settingsEvent(0),
      sequence: 1,
      status: "delivery",
    });
    assert.deepEqual(offer(harness, board, 0), { status: "idle" });
    assert.deepEqual(ack(harness, board, 1), { status: "idle" });
  });
});

test("ignores a wrong acknowledgement without releasing the in-flight slot", async () => {
  await withHarness(async (harness) => {
    const board = await openPage(harness, "board");
    subscribe(harness, board);
    offer(harness, board, 1);
    offer(harness, board, 2);

    // 错序 ACK（含比在途小的旧序号，如别的实例/别代租约的 1 或 2）不推进队列，
    // 也不清掉在途与待发帧。非正序号在共享 schema 层就被拒，不进入注册表。
    for (const sequence of [2, 99]) {
      assert.deepEqual(ack(harness, board, sequence), { status: "idle" }, `${sequence}`);
    }
    assert.deepEqual(ack(harness, board, 1), {
      payload: settingsEvent(2),
      sequence: 2,
      status: "delivery",
    });
  });
});

test("releases the lease once and never opens a second one on the same instance", async () => {
  await withHarness(async (harness) => {
    const board = await openPage(harness, "board");
    subscribe(harness, board);
    offer(harness, board, 1);
    assert.deepEqual(release(harness, board), { status: "idle" });
    // 释放幂等；但同一实例不再签发第二份租约，旧 ACK 没有新槽位可释放。
    assert.deepEqual(release(harness, board), { status: "idle" });
    assert.deepEqual(subscribe(harness, board), { status: "unavailable" });
    assert.deepEqual(offer(harness, board, 2), { status: "unavailable" });
    assert.deepEqual(ack(harness, board, 1), { status: "unavailable" });

    // 重新打开同一贡献仍然是同一实例（展示绑定仍有效）：设置租约不会复活。
    const again = await openPage(harness, "board");
    assert.equal(again.instanceId, board.instanceId);
    assert.deepEqual(subscribe(harness, again), { status: "unavailable" });
  });
});

test("terminates the lease when the read grant is revoked and never reopens it", async () => {
  await withHarness(async (harness) => {
    const board = await openPage(harness, "board");
    subscribe(harness, board);
    offer(harness, board, 1);
    offer(harness, board, 2);

    // 只撤读取授权。成形状授权的代次按安装记录结算，同一插件的展示绑定也会失效：
    // 已显示在页面里的文档由插件自己管理，但新的资源读取与设置交付都不再放行。
    await harness.revoke(SETTINGS_CAPABILITY.id);
    assert.equal(
      (
        await harness.instances.read({
          instanceId: board.instanceId,
          relativePath: "board/index.html",
          token: board.token,
        })
      ).status,
      "error",
    );

    // 在途 ACK 的放行复核失败：不交付排队帧，租约终止。
    assert.deepEqual(ack(harness, board, 1), { status: "unavailable" });
    assert.deepEqual(offer(harness, board, 3), { status: "unavailable" });
    assert.deepEqual(subscribe(harness, board), { status: "unavailable" });
    // 重新授权也不复活同一实例的租约。
    await harness.regrant([DISPLAY_CAPABILITY, SETTINGS_CAPABILITY]);
    assert.deepEqual(subscribe(harness, board), { status: "unavailable" });
  });
});

test("rejects settings frames for another connection, workspace, instance or scope", async () => {
  await withHarness(async (harness) => {
    const board = await openPage(harness, "board");
    subscribe(harness, board);
    offer(harness, board, 1);

    const sameWorkspaceOtherConnection = {
      ...harness.client,
      connectionAttachmentId: "unknown-connection",
    };
    const staleGeneration = { ...harness.client, connectionGeneration: 2 };
    const remote = {
      ...harness.client,
      workspace: { remoteSessionId: "remote-1", workspacePath: harness.workspacePath },
    };

    for (const client of [
      sameWorkspaceOtherConnection,
      staleGeneration,
      remote,
      harness.otherClient,
    ]) {
      assert.deepEqual(subscribe(harness, board, client), { status: "unavailable" });
      assert.deepEqual(offer(harness, board, 2, client), { status: "unavailable" });
      assert.deepEqual(ack(harness, board, 1, client), { status: "unavailable" });
      assert.deepEqual(release(harness, board, client), { status: "unavailable" });
    }
    // 未知实例 ID 与别的实例都不能借用这份租约。
    const unknown = { instanceId: "00000000-0000-0000-0000-000000000000" };
    assert.deepEqual(subscribe(harness, unknown), { status: "unavailable" });
    assert.deepEqual(ack(harness, unknown, 1), { status: "unavailable" });
    // 合法连接的在途帧不受上述拒绝影响。
    assert.deepEqual(ack(harness, board, 1), { status: "idle" });
  });
});

test("tears the lease down on close and detach and never accepts an old ACK in a new instance", async () => {
  await withHarness(async (harness) => {
    const first = await openPage(harness, "board");
    subscribe(harness, first);
    offer(harness, first, 1);

    assert.deepEqual(harness.instances.close({ ...harness.client, instanceId: first.instanceId }), {
      status: "closed",
    });
    assert.deepEqual(ack(harness, first, 1), { status: "unavailable" });
    assert.deepEqual(subscribe(harness, first), { status: "unavailable" });

    // 关闭后重新打开是新实例、新租约；旧实例的 ACK 仍按未知实例拒绝。
    const second = await openPage(harness, "board");
    assert.notEqual(second.instanceId, first.instanceId);
    assert.notEqual(second.token, first.token);
    assert.deepEqual(subscribe(harness, second), { status: "subscribed" });
    assert.deepEqual(offer(harness, second, 2), {
      payload: settingsEvent(2),
      sequence: 1,
      status: "delivery",
    });
    assert.deepEqual(ack(harness, first, 1), { status: "unavailable" });
    assert.deepEqual(ack(harness, second, 1), { status: "idle" });

    // 附件 detach 回收全部实例：同一连接重连后必须重开页面与租约。
    offer(harness, second, 3);
    harness.detach();
    assert.deepEqual(ack(harness, second, 1), { status: "unavailable" });
    harness.reattach(2);
    assert.deepEqual(offer(harness, second, 4), { status: "unavailable" });

    const third = await harness.instances.open({
      ...harness.client,
      connectionGeneration: 2,
      contributionId: "board",
      pluginId: harness.pluginId,
    });
    assert.equal(third.status, "opened", JSON.stringify(third));
    const reopened = (third as { instance: NativePluginPageHandle }).instance;
    const reconnected = { ...harness.client, connectionGeneration: 2 };
    assert.deepEqual(subscribe(harness, reopened, reconnected), { status: "subscribed" });
    assert.deepEqual(ack(harness, second, 2), { status: "unavailable" });
    assert.deepEqual(ack(harness, reopened, 1, reconnected), { status: "idle" });
  });
});

test("routes settings frames through the shared page registry and rejects malformed payloads", async () => {
  await withHarness(async (harness) => {
    const page = createProtocolNativePluginPage(() => harness.authority);
    try {
      const opened = await page.request({
        ...harness.client,
        contributionId: "board",
        kind: "open",
        pluginId: harness.pluginId,
      });
      assert.equal(opened.status, "opened", JSON.stringify(opened));
      const instanceId = (opened as { instance: NativePluginPageHandle }).instance.instanceId;

      assert.deepEqual(page.settings({ ...harness.client, action: "subscribe", instanceId }), {
        status: "subscribed",
      });
      // 额外字段、非法序号与畸形事件都不能进入注册表。
      for (const payload of [
        { ...harness.client, action: "subscribe", extra: true, instanceId },
        { ...harness.client, action: "ack", instanceId, sequence: 0 },
        {
          ...harness.client,
          action: "offer",
          instanceId,
          event: { ...settingsEvent(1), extra: 1 },
        },
        {
          ...harness.client,
          action: "offer",
          instanceId,
          event: { ...settingsEvent(1), revision: -1 },
        },
      ]) {
        const outcome = page.settings(payload);
        assert.equal(outcome.status, "error", JSON.stringify(payload));
      }
      page.dispose();
      assert.deepEqual(page.settings({ ...harness.client, action: "subscribe", instanceId }), {
        status: "unavailable",
      });
    } finally {
      page.dispose();
    }
  });
});

/**
 * 真实帧 schema 的假端口：每个 step 都先按 `@picode/shared` 的严格 schema 解析再应答，
 * 所以测试里发出的就是真实私有帧，而不是测试自造的形状。
 */
function changePort() {
  const requests: ZCodeNativePluginWorkspaceChangesParams[] = [];
  const subscriptions: Array<{ event: string; id: string }> = [];
  const inFlight: Array<{
    event: string;
    settle(result: ZCodeNativePluginWorkspaceChangesResult): void;
  }> = [];
  let issued = 0;
  const eventOf = (request: ZCodeNativePluginWorkspaceChangesParams) =>
    request.event ?? "workspace.changed";
  const drop = (entry: (typeof inFlight)[number]) => {
    const index = inFlight.indexOf(entry);
    if (index !== -1) inFlight.splice(index, 1);
  };
  return {
    requests,
    subscriptions,
    inFlight,
    events(step: ZCodeNativePluginWorkspaceChangesParams["step"]) {
      return requests.filter((request) => request.step === step).map(eventOf);
    },
    /** 只交付给指定事件当前在途的那一次接收。 */
    deliver(event: string, revision: number): void {
      const entry = inFlight.find((candidate) => candidate.event === event);
      assert.ok(entry, `no in-flight receive for ${event}`);
      drop(entry);
      entry.settle({ status: "changed", revision });
    },
    async request(raw: unknown, signal: AbortSignal): Promise<ZCodeNativePluginWorkspaceChangesResult> {
      const request = zcodeNativePluginWorkspaceChangesParamsSchema.parse(raw);
      requests.push(request);
      if (request.step === "subscribe") {
        const id = `wc-${(issued += 1)}`;
        subscriptions.push({ event: eventOf(request), id });
        return { status: "subscribed", subscriptionId: id };
      }
      if (request.step === "release") return { status: "released" };
      return new Promise((resolve) => {
        const entry = { event: eventOf(request), settle: resolve };
        inFlight.push(entry);
        signal.addEventListener("abort", () => {
          drop(entry);
          resolve({ status: "released" });
        }, { once: true });
      });
    },
  };
}

/** 真实子进程是异步的：等到条件成立再断言，避免用固定 sleep 掩盖时序。 */
async function until(predicate: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`timed out waiting for ${label}`);
}

function taskReaders() {
  return Object.fromEntries([TODOS_READ_CAPABILITY.id, AUTOMATIONS_READ_CAPABILITY.id].map((id) => [id,
    async (workspace: unknown, input: unknown) => ({ workspace, input, status: "available",
      view: { items: [], kind: "list", total: 0, truncated: false } }),
  ]));
}

test("subscribes each task section to its own change event and read grant", async () => {
  await withHarness(async (harness) => {
    const port = changePort();
    const protocol = createProtocolNativePluginPage(() => harness.authority, {
      workspaceChanges: port.request,
      workspaceTaskReaders: taskReaders(),
    });
    try {
      await harness.regrant([GIT_SECTION_CAPABILITY, GIT_RUN_CAPABILITY, TODOS_READ_CAPABILITY, AUTOMATIONS_READ_CAPABILITY]);
      const open = async (id: "todos" | "automations") => {
        const opened = await protocol.request({
          ...harness.client, contributionId: id, kind: "openSection", pluginId: harness.pluginId, slot: `workspace.${id}.actions`,
        });
        assert.equal(opened.status, "openedSection", JSON.stringify(opened));
        return opened.instance.instanceId;
      };
      const invoke = (instanceId: string, actionId: string) => protocol.request({
        ...harness.client,
        actionId,
        commandId: randomBytes(16).toString("hex"),
        input: { waitForChange: true },
        instanceId,
        kind: "invokeSection",
      });
      const todos = await open("todos");
      const automations = await open("automations");
      const todosAction = invoke(todos, "todos");
      const automationsAction = invoke(automations, "automations");
      await until(() => port.events("subscribe").length === 2, "two task change subscriptions");
      // 每个槽位只订阅自己的事件，且都用本次附件认证过的工作区。
      assert.deepEqual([...port.events("subscribe")].sort(), [
        "workspace.automations.changed",
        "workspace.todos.changed",
      ]);
      for (const request of port.requests) assert.deepEqual(request.workspace, harness.client.workspace);

      // 只交付自动化事件：待办那次接收仍在停等，收不到别人的失效。
      port.deliver("workspace.automations.changed", 3);
      assert.deepEqual(await automationsAction, { outcome: "ok", status: "sectionAction" });
      // 交付后自动化那份立即再停等一次；待办那份仍只停在自己的事件上。
      assert.deepEqual([...new Set(port.events("next"))].sort(), [
        "workspace.automations.changed",
        "workspace.todos.changed",
      ]);
      assert.deepEqual(port.events("next").filter((event) => event === "workspace.todos.changed"), [
        "workspace.todos.changed",
      ]);
      port.deliver("workspace.todos.changed", 3);
      assert.deepEqual(await todosAction, { outcome: "ok", status: "sectionAction" });

      // 每次 next/release 都用自己那份订阅的编号：事件与编号不串。
      const pairs = new Map(port.subscriptions.map(({ event, id }) => [id, event]));
      for (const request of port.requests) {
        if (request.step === "subscribe") continue;
        assert.equal(pairs.get(request.subscriptionId), request.event, JSON.stringify(request));
      }
    } finally {
      await protocol.dispose();
    }
  });
});

test("stops task change subscriptions on revoke and never reopens them", async () => {
  await withHarness(async (harness) => {
    const port = changePort();
    const protocol = createProtocolNativePluginPage(() => harness.authority, {
      workspaceChanges: port.request,
      workspaceTaskReaders: taskReaders(),
    });
    try {
      await harness.regrant([GIT_SECTION_CAPABILITY, GIT_RUN_CAPABILITY, TODOS_READ_CAPABILITY, AUTOMATIONS_READ_CAPABILITY]);
      const invoke = (instanceId: string, actionId: string) => protocol.request({
        ...harness.client,
        actionId,
        commandId: randomBytes(16).toString("hex"),
        input: { waitForChange: true },
        instanceId,
        kind: "invokeSection",
      });
      const openSection = async (id: "todos" | "automations") => {
        const opened = await protocol.request({
          ...harness.client, contributionId: id, kind: "openSection", pluginId: harness.pluginId, slot: `workspace.${id}.actions`,
        });
        assert.equal(opened.status, "openedSection");
        return opened.instance.instanceId;
      };
      const todos = await openSection("todos");
      const automations = await openSection("automations");
      const todosAction = invoke(todos, "todos");
      const automationsAction = invoke(automations, "automations");
      await until(() => port.events("subscribe").length === 2, "two subscriptions");

      // 撤权使本插件的绑定失效：两个区块各自收到一次 release，不再有新的停等或订阅。
      await harness.revoke(TODOS_READ_CAPABILITY.id);
      await until(() => port.events("release").length === 2, "release on revoke");
      assert.deepEqual([...port.events("release")].sort(), [
        "workspace.automations.changed",
        "workspace.todos.changed",
      ]);
      assert.equal((await todosAction).status, "sectionAction");
      assert.equal((await automationsAction).status, "sectionAction");
      assert.deepEqual(port.inFlight, []);
      const requestsAfterRevoke = port.requests.length;
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(port.requests.length, requestsAfterRevoke);
    } finally {
      await protocol.dispose();
    }
  });
});

test("stops task change subscriptions on close and on attachment detach", async () => {
  await withHarness(async (harness) => {
    const port = changePort();
    const protocol = createProtocolNativePluginPage(() => harness.authority, {
      workspaceChanges: port.request,
      workspaceTaskReaders: taskReaders(),
    });
    try {
      await harness.regrant([GIT_SECTION_CAPABILITY, GIT_RUN_CAPABILITY, TODOS_READ_CAPABILITY]);
      const open = () => protocol.request({
        ...harness.client, contributionId: "todos", kind: "openSection", pluginId: harness.pluginId, slot: "workspace.todos.actions",
      });
      const invoke = (instanceId: string) => protocol.request({
        ...harness.client,
        actionId: "todos",
        commandId: randomBytes(16).toString("hex"),
        input: { waitForChange: true },
        instanceId,
        kind: "invokeSection",
      });
      const first = await open();
      assert.equal(first.status, "openedSection");
      const firstAction = invoke(first.instance.instanceId);
      await until(() => port.events("subscribe").length === 1, "close subscription");
      assert.deepEqual(await protocol.request({ ...harness.client, instanceId: first.instance.instanceId, kind: "close" }), { status: "closed" });
      await until(() => port.events("release").length === 1, "release on close");
      assert.equal((await firstAction).status, "sectionAction");

      const second = await open();
      assert.equal(second.status, "openedSection");
      const secondAction = invoke(second.instance.instanceId);
      await until(() => port.events("subscribe").length === 2, "detach subscription");
      harness.detach();
      await until(() => port.events("release").length === 2, "release on detach");
      assert.deepEqual(port.events("release"), ["workspace.todos.changed", "workspace.todos.changed"]);
      assert.equal((await secondAction).status, "sectionAction");
      // 断开之后不再有新的订阅或停等。
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(port.events("subscribe").length, 2);
      assert.deepEqual(port.inFlight, []);
    } finally {
      await protocol.dispose();
    }
  });
});

test("never subscribes a task change event outside its slot or without its read grant", async () => {
  await withHarness(async (harness) => {
    const port = changePort();
    const protocol = createProtocolNativePluginPage(() => harness.authority, {
      workspaceChanges: port.request,
      workspaceTaskReaders: taskReaders(),
    });
    try {
      // 待办槽位只声明 `workspace.changed`：槽位与事件不匹配时不建立任务事件订阅。
      await harness.regrant([GIT_SECTION_CAPABILITY, GIT_RUN_CAPABILITY, TODOS_READ_CAPABILITY]);
      const open = (contributionId: string) => protocol.request({
        ...harness.client, contributionId, kind: "openSection", pluginId: harness.pluginId, slot: "workspace.todos.actions",
      });
      const wrong = await open("todos-wrong-event");
      assert.equal(wrong.status, "openedSection");
      assert.deepEqual(wrong.instance.allowedActions, ["todos"]);
      assert.deepEqual(await protocol.request({
        ...harness.client,
        actionId: "todos",
        commandId: randomBytes(16).toString("hex"),
        instanceId: wrong.instance.instanceId,
        kind: "invokeSection",
      }), { outcome: "ok", status: "sectionAction" });
      await new Promise((resolve) => setTimeout(resolve, 150));
      assert.deepEqual(port.requests, []);

      // 没有本槽位读取授权时动作也不可用：不启动 runner，更不建订阅。
      await harness.revoke(TODOS_READ_CAPABILITY.id);
      const denied = await open("todos");
      assert.equal(denied.status, "openedSection");
      assert.deepEqual(denied.instance.allowedActions, []);
      assert.deepEqual(await protocol.request({
        ...harness.client,
        actionId: "todos",
        commandId: randomBytes(16).toString("hex"),
        instanceId: denied.instance.instanceId,
        kind: "invokeSection",
      }), { outcome: "rejected", status: "sectionAction" });
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.deepEqual(port.requests, []);
    } finally {
      await protocol.dispose();
    }
});
});

/** 私有写帧的 Host 回执：与 `zcodeNativePluginSessionMetadataWriteResultSchema` 同形（省略无关字段）。 */
function sessionWriteReceipt(status: "ok" | "stale" = "ok") {
  return {
    replayed: false,
    retryable: false,
    session: {
      createdAt: 1_700_000_000_000,
      sessionId: "session-1",
      title: "标题",
      titleRevision: 1,
      updatedAt: 1_700_000_001_000,
    },
    status,
  };
}

type SessionWriteCall = {
  request: NativePluginSessionMetadataWriteRequest;
  workspace: NativePluginPageClientInput["workspace"];
};

/**
 * 删除已归档的 Host 回执：与 `zcodeNativePluginSessionDeletionResultSchema` 同形。
 * 删除成功不带任何会话元数据，只回有界删除投影。
 */
function sessionDeletionReceipt(status: "deleted" | "conflict" | "unknown" = "deleted") {
  if (status === "unknown") return { retryable: false, status } as const;
  if (status === "conflict") {
    return {
      code: "task-state-conflict",
      deletion: { outcome: "conflict", sessionId: "session-1" },
      retryable: true,
      status,
    } as const;
  }
  return {
    deletion: { outcome: "deleted", sessionId: "session-1" },
    retryable: true,
    status,
  } as const;
}

test("creates from an authorized workspace section with no selected session or domain read", async () => {
  await withHarness(async (harness) => {
    const writes: SessionWriteCall[] = [];
    const protocol = createProtocolNativePluginPage(() => harness.authority, {
      async writeSessionMetadata(workspace, request) {
        writes.push({ request, workspace });
        return sessionWriteReceipt();
      },
    });
    const open = {
      ...harness.client, contributionId: "session-create", kind: "openSection",
      pluginId: harness.pluginId, slot: "workspace.automations.actions",
    };
    const ok = { status: "sectionAction", outcome: "ok", receipt: { status: "ok" } };
    const rejected = { status: "sectionAction", outcome: "rejected" };
    try {
      await harness.regrant([GIT_SECTION_CAPABILITY, SESSION_CREATE_CAPABILITY]);
      const denied = await protocol.request(open);
      assert.equal(denied.status, "openedSection");
      assert.deepEqual(denied.instance.allowedActions, []);
      const invoke = {
        ...harness.client, actionId: "create", commandId: "1".repeat(32),
        instanceId: denied.instance.instanceId, kind: "invokeSection",
      };
      assert.deepEqual(await protocol.request({ ...invoke, input: { mode: "plan" } }), rejected);
      await harness.regrant([GIT_SECTION_CAPABILITY, GIT_RUN_CAPABILITY, SESSION_CREATE_CAPABILITY]);
      const opened = await protocol.request(open);
      assert.equal(opened.status, "openedSection", JSON.stringify(opened));
      assert.deepEqual(opened.instance.allowedActions, ["create", "create-default"]);
      const submit = { ...invoke, instanceId: opened.instance.instanceId };
      assert.deepEqual(await protocol.request({ ...submit, ...harness.otherClient, input: {} }), rejected);
      assert.deepEqual(await protocol.request({ ...submit, actionId: "missing-run", input: {} }), rejected);
      for (const input of [{ title: "injected" }, { workspacePath: "/other" }, { sessionId: "other" }, { mode: "bogus" }]) {
        assert.deepEqual(await protocol.request({ ...submit, input }), rejected);
      }
      assert.deepEqual(await protocol.request({ ...submit, actionId: "create-default", input: { mode: "plan" } }), rejected);
      assert.deepEqual(writes, []);
      assert.deepEqual(await protocol.request({ ...submit, input: { mode: "plan" } }), ok);
      assert.deepEqual(await protocol.request({ ...submit, input: { mode: "edit" } }), ok);
      assert.deepEqual(await protocol.request({ ...submit, actionId: "create-default", commandId: "2".repeat(32) }), ok);
      assert.deepEqual(writes.map(({ workspace, request }) => ({
        workspace, action: request.action, input: request.input, commandId: request.commandId,
        hasSessionTarget: Object.hasOwn(request, "sessionId"),
      })), [
        { workspace: harness.client.workspace, action: "session.create", input: { mode: "plan" }, commandId: "1".repeat(32), hasSessionTarget: false },
        { workspace: harness.client.workspace, action: "session.create", input: {}, commandId: "2".repeat(32), hasSessionTarget: false },
      ]);
      await harness.revoke(GIT_RUN_CAPABILITY.id);
      assert.deepEqual(await protocol.request({ ...submit, input: {} }), rejected);
      assert.deepEqual(await protocol.request({ ...submit, commandId: "3".repeat(32), input: {} }), rejected);
      assert.equal(writes.length, 2);
    } finally {
      await protocol.dispose();
    }
  });
});

/** 会话行的打开目标：只有 `session.row` 可以带冻结的选中行。 */
function sessionRowOpen(harness: Harness, contributionId: string, sessionId?: string) {
  return {
    ...harness.client,
    contributionId,
    kind: "openSection" as const,
    pluginId: harness.pluginId,
    slot: "session.row" as const,
    ...(sessionId === undefined ? {} : { sessionId }),
  };
}

/**
 * 会话行直接写（`session.rename`）：目标只取打开实例时冻结的那一行，载荷里没有目标。
 *
 * 覆盖 `docs/specs/picode-native-plugin-task-services.md` 的 CLI 接线：声明必须恰好一项会话能力，
 * 实例必须按活动租约冻结了目标，`commandId` 在副作用之前消费，写完再复核一次绑定。
 */
test("writes only the session frozen on the row and consumes each commandId once", async () => {
  await withHarness(async (harness) => {
    const writes: SessionWriteCall[] = [];
    const protocol = createProtocolNativePluginPage(() => harness.authority, {
      async writeSessionMetadata(workspace, request) {
        writes.push({ request, workspace });
        return sessionWriteReceipt();
      },
    });
    const rejected = { status: "sectionAction", outcome: "rejected" };
    const release = harness.authority.openSessionScope({
      reason: "open",
      sessionId: "session-1",
      workspaceKey: harness.workspacePath,
      workspacePath: harness.workspacePath,
    });
    try {
      await harness.regrant([GIT_SECTION_CAPABILITY, SESSION_RENAME_CAPABILITY]);
      // 没有冻结目标的实例既不列出也不接受会话写动作：不降级成能写别的会话的实例。
      const displayOnly = await protocol.request(sessionRowOpen(harness, "session-rename"));
      assert.equal(displayOnly.status, "openedSection");
      assert.deepEqual(displayOnly.instance.allowedActions, []);
      const opened = await protocol.request(sessionRowOpen(harness, "session-rename", "session-1"));
      assert.equal(opened.status, "openedSection", JSON.stringify(opened));
      assert.deepEqual(opened.instance.allowedActions, ["rename"]);
      const invoke = {
        ...harness.client,
        actionId: "rename",
        commandId: "1".repeat(32),
        instanceId: opened.instance.instanceId,
        kind: "invokeSection",
      };
      // 载荷白名单：缺字段、空标题、类型不对与任何目标字段都在发帧前拒绝，也不消耗 commandId。
      for (const input of [
        undefined,
        {},
        { title: "  " },
        { title: 7 },
        { sessionId: "session-2" },
        { sessionId: "session-2", title: "新标题" },
        { title: "新标题", workspacePath: "/ignored" },
      ]) {
        assert.deepEqual(await protocol.request({ ...invoke, input }), rejected, JSON.stringify(input));
      }
      assert.deepEqual(writes, []);
      assert.deepEqual(await protocol.request({ ...invoke, input: { title: " 新标题 " } }), {
        outcome: "ok",
        receipt: { status: "ok" },
        status: "sectionAction",
      });
      assert.equal(writes.length, 1);
      const [first] = writes;
      // 工作区取实例认证过的那一份；会话取冻结目标；载荷是归一化后的标题。
      assert.deepEqual(first?.workspace, harness.client.workspace);
      assert.equal(first?.request.action, "session.rename");
      assert.equal(first?.request.sessionId, "session-1");
      assert.equal(first?.request.commandId, "1".repeat(32));
      assert.deepEqual(first?.request.input, { title: "新标题" });
      assert.match(first?.request.binding.bindingId ?? "", /^binding:/);
      assert.ok((first?.request.binding.generation ?? 0) > 0);

      // `commandId` 在副作用之前消费：重放同一帧不再写第二次，新的 commandId 才写。
      assert.deepEqual(await protocol.request({ ...invoke, input: { title: "新标题" } }), {
        outcome: "ok",
        receipt: { status: "ok" },
        status: "sectionAction",
      });
      assert.deepEqual(
        await protocol.request({ ...invoke, commandId: "2".repeat(32), input: { title: "另一个" } }),
        { outcome: "ok", receipt: { status: "ok" }, status: "sectionAction" },
      );
      assert.deepEqual(writes.map(({ request }) => request.input), [
        { title: "新标题" },
        { title: "另一个" },
      ]);

      // 租约轮换：同一会话重新取得租约后，旧实例的冻结绑定不再是当前代次。
      const rotated = harness.authority.openSessionScope({
        reason: "open",
        sessionId: "session-1",
        workspaceKey: harness.workspacePath,
        workspacePath: harness.workspacePath,
      });
      assert.deepEqual(
        await protocol.request({ ...invoke, commandId: "3".repeat(32), input: { title: "轮换后" } }),
        rejected,
      );
      assert.equal(writes.length, 2);
      // 只有按新租约重新打开才拿到可写的实例。
      const reopened = await protocol.request(sessionRowOpen(harness, "session-rename", "session-1"));
      assert.equal(reopened.status, "openedSection");
      assert.notEqual(reopened.instance.instanceId, opened.instance.instanceId);
      assert.deepEqual(
        await protocol.request({
          ...invoke,
          commandId: "4".repeat(32),
          input: { title: "轮换后" },
          instanceId: reopened.instance.instanceId,
        }),
        { outcome: "ok", receipt: { status: "ok" }, status: "sectionAction" },
      );
      assert.equal(writes.length, 3);

      // 会话 owner 结束：冻结该会话的实例一并摘除，旧句柄不再发帧。
      rotated?.();
      assert.deepEqual(
        await protocol.request({
          ...invoke,
          commandId: "5".repeat(32),
          input: { title: "结束后" },
          instanceId: reopened.instance.instanceId,
        }),
        rejected,
      );
      assert.equal(writes.length, 3);
    } finally {
      release?.();
      await protocol.dispose();
    }
});
});

/**
 * 会话行直接写（`session.unread`）：已读 CAS 的回执如实标 `stale`，领域失败与不可用分开结算。
 */
test("settles the unread CAS receipt and never retries the write frame", async () => {
  await withHarness(async (harness) => {
    const receipts = [
      sessionWriteReceipt("stale"),
      { code: "task-service-failed", retryable: false, status: "failed" },
      { status: "unavailable" },
    ] as const;
    const writes: SessionWriteCall[] = [];
    const protocol = createProtocolNativePluginPage(() => harness.authority, {
      async writeSessionMetadata(workspace, request) {
        writes.push({ request, workspace });
        return receipts[writes.length - 1];
      },
    });
    const rejected = { status: "sectionAction", outcome: "rejected" };
    const release = harness.authority.openSessionScope({
      reason: "open",
      sessionId: "session-1",
      workspaceKey: harness.workspacePath,
      workspacePath: harness.workspacePath,
    });
    try {
      await harness.regrant([GIT_SECTION_CAPABILITY, SESSION_UNREAD_CAPABILITY]);
      const opened = await protocol.request(sessionRowOpen(harness, "session-unread", "session-1"));
      assert.equal(opened.status, "openedSection", JSON.stringify(opened));
      assert.deepEqual(opened.instance.allowedActions, ["unread"]);
      const invoke = {
        ...harness.client,
        actionId: "unread",
        instanceId: opened.instance.instanceId,
        kind: "invokeSection",
      };
      // `unread` 必填；`expectedUnreadAt` 只在标已读时出现；任何目标字段都在发帧前拒绝。
      for (const input of [
        undefined,
        {},
        { unread: "no" },
        { unread: false, expectedUnreadAt: -1 },
        { unread: false, expectedUnreadAt: 1.5 },
        { unread: true, expectedUnreadAt: 9 },
        { unread: false, sessionId: "session-2" },
      ]) {
        assert.deepEqual(
          await protocol.request({ ...invoke, commandId: randomBytes(16).toString("hex"), input }),
          rejected,
          JSON.stringify(input),
        );
      }
      assert.deepEqual(writes, []);
      // 领域 CAS 未命中：区块结算仍是「跑过」，回执带 stale，不重试也不改写成失败。
      assert.deepEqual(
        await protocol.request({
          ...invoke,
          commandId: "a".repeat(32),
          input: { expectedUnreadAt: 9, unread: false },
        }),
        { outcome: "ok", receipt: { status: "stale" }, status: "sectionAction" },
      );
      assert.deepEqual(writes[0]?.request.input, { expectedUnreadAt: 9, unread: false });
      // 领域失败 → error；不可用 → rejected（没有跑过领域，也不补发第二帧）。
      assert.deepEqual(
        await protocol.request({ ...invoke, commandId: "b".repeat(32), input: { unread: true } }),
        { outcome: "error", status: "sectionAction" },
      );
      assert.deepEqual(
        await protocol.request({ ...invoke, commandId: "c".repeat(32), input: { unread: true } }),
        rejected,
      );
      assert.equal(writes.length, 3);
    } finally {
      release?.();
      await protocol.dispose();
    }
});
});

/**
 * 会话行直接写（`session.pin` / `session.archive`）：两条布尔单写各自自己的会话能力，
 * 目标只取实例冻结的那一行，载荷里没有目标字段。
 */
test("writes pin and archive as boolean single writes on the frozen row", async () => {
  await withHarness(async (harness) => {
    const writes: SessionWriteCall[] = [];
    const protocol = createProtocolNativePluginPage(() => harness.authority, {
      async writeSessionMetadata(workspace, request) {
        writes.push({ request, workspace });
        return sessionWriteReceipt();
      },
    });
    const rejected = { status: "sectionAction", outcome: "rejected" };
    const release = harness.authority.openSessionScope({
      reason: "open",
      sessionId: "session-1",
      workspaceKey: harness.workspacePath,
      workspacePath: harness.workspacePath,
    });
    try {
      // 两个动作各自一项授权：只授予置顶时归档动作不列出，补授后才出现。
      await harness.regrant([GIT_SECTION_CAPABILITY, SESSION_PIN_CAPABILITY]);
      const pinOnly = await protocol.request(sessionRowOpen(harness, "session-flags", "session-1"));
      assert.equal(pinOnly.status, "openedSection", JSON.stringify(pinOnly));
      assert.deepEqual(pinOnly.instance.allowedActions, ["pin"]);

      await harness.regrant([GIT_SECTION_CAPABILITY, SESSION_ARCHIVE_CAPABILITY]);
      const opened = await protocol.request(sessionRowOpen(harness, "session-flags", "session-1"));
      assert.equal(opened.status, "openedSection");
      assert.deepEqual(opened.instance.allowedActions, ["pin", "archive"]);
      const invoke = (actionId: string) => ({
        ...harness.client,
        actionId,
        instanceId: opened.instance.instanceId,
        kind: "invokeSection" as const,
      });

      // 载荷白名单：缺字段、非布尔、另一个动作的字段与任何目标字段都在发帧前拒绝。
      for (const [actionId, inputs] of [
        ["pin", [undefined, {}, { pinned: "yes" }, { pinned: 1 }, { archived: true }, { pinned: true, sessionId: "session-2" }]],
        ["archive", [undefined, {}, { archived: "yes" }, { pinned: true }, { archived: false, workspacePath: "/ignored" }]],
      ] as const) {
        for (const input of inputs) {
          assert.deepEqual(
            await protocol.request({ ...invoke(actionId), commandId: randomBytes(16).toString("hex"), input }),
            rejected,
            JSON.stringify([actionId, input]),
          );
        }
      }
      assert.deepEqual(writes, []);

      assert.deepEqual(
        await protocol.request({ ...invoke("pin"), commandId: randomBytes(16).toString("hex"), input: { pinned: true } }),
        { outcome: "ok", receipt: { status: "ok" }, status: "sectionAction" },
      );
      assert.equal(writes[0]?.request.action, "session.pin");
      assert.equal(writes[0]?.request.sessionId, "session-1");
      assert.deepEqual(writes[0]?.request.input, { pinned: true });

      assert.deepEqual(
        await protocol.request({ ...invoke("archive"), commandId: randomBytes(16).toString("hex"), input: { archived: false } }),
        { outcome: "ok", receipt: { status: "ok" }, status: "sectionAction" },
      );
      assert.equal(writes[1]?.request.action, "session.archive");
      assert.deepEqual(writes[1]?.request.input, { archived: false });
      assert.equal(writes.length, 2);
    } finally {
      release?.();
      await protocol.dispose();
    }
});
});

/**
 * 会话行直接写（`session.deleteArchived`）：不可撤销的删除只接受**表单提交 + 具名确认勾选框**，
 * 且提交值必须是 `true`；目标仍是实例冻结的选中行。冲突按 `error` + `stale` 结算并请列表重读，
 * 终态不明按 `error` + `unknown` 结算，两者都不自动重发帧。
 */
test("deletes the frozen archived row only with a named confirmation checkbox", async () => {
  await withHarness(async (harness) => {
    const writes: SessionWriteCall[] = [];
    let hostReceipt: unknown = sessionDeletionReceipt();
    const protocol = createProtocolNativePluginPage(() => harness.authority, {
      async writeSessionMetadata(workspace, request) {
        writes.push({ request, workspace });
        return hostReceipt;
      },
    });
    const rejected = { status: "sectionAction", outcome: "rejected" };
    const release = harness.authority.openSessionScope({
      reason: "open",
      sessionId: "session-1",
      workspaceKey: harness.workspacePath,
      workspacePath: harness.workspacePath,
    });
    try {
      await harness.regrant([GIT_SECTION_CAPABILITY, SESSION_DELETE_ARCHIVED_CAPABILITY]);
      // 没有冻结目标的行不列出这个动作：删除不能降级成「删别的行」。
      const displayOnly = await protocol.request(sessionRowOpen(harness, "session-delete"));
      assert.equal(displayOnly.status, "openedSection", JSON.stringify(displayOnly));
      assert.deepEqual(displayOnly.instance.allowedActions, []);
      const opened = await protocol.request(sessionRowOpen(harness, "session-delete", "session-1"));
      assert.equal(opened.status, "openedSection", JSON.stringify(opened));
      assert.deepEqual(opened.instance.allowedActions, ["delete-archived", "delete-accidental"]);
      const invoke = (actionId: string, input?: unknown) => ({
        ...harness.client,
        actionId,
        commandId: randomBytes(16).toString("hex"),
        input,
        instanceId: opened.instance.instanceId,
        kind: "invokeSection" as const,
      });

      // 按钮点击没有表单；表单缺确认字段、值为 false/非布尔或带额外键都在发帧前拒绝。
      for (const [actionId, input] of [
        ["delete-accidental", { confirmDelete: true }],
        ["delete-archived", undefined],
        ["delete-archived", {}],
        ["delete-archived", { confirmDelete: false }],
        ["delete-archived", { confirmDelete: "true" }],
        ["delete-archived", { confirmDelete: 1 }],
        ["delete-archived", { confirmDelete: true, sessionId: "session-2" }],
        ["delete-archived", { confirmDelete: true, workspacePath: "/ignored" }],
      ] as const) {
        assert.deepEqual(
          await protocol.request(invoke(actionId, input)),
          rejected,
          JSON.stringify([actionId, input]),
        );
      }
      assert.deepEqual(writes, []);

      // 确认勾选为真：只发一次帧，目标取实例冻结的那一行。
      const commandId = randomBytes(16).toString("hex");
      assert.deepEqual(await protocol.request({ ...invoke("delete-archived", { confirmDelete: true }), commandId }), {
        outcome: "ok",
        receipt: { status: "ok" },
        status: "sectionAction",
      });
      assert.equal(writes.length, 1);
      assert.deepEqual(writes[0]?.workspace, harness.client.workspace);
      assert.equal(writes[0]?.request.action, "session.deleteArchived");
      assert.equal(writes[0]?.request.sessionId, "session-1");
      assert.deepEqual(writes[0]?.request.input, { confirmDelete: true });
      // 同一 commandId 重放拿到那一次的终态，不再发帧。
      assert.deepEqual(
        await protocol.request({ ...invoke("delete-archived", { confirmDelete: true }), commandId }),
        { outcome: "ok", receipt: { status: "ok" }, status: "sectionAction" },
      );
      assert.equal(writes.length, 1);

      // 目标已退出归档：受 guard 保护的空操作，按 error + stale 结算并请列表重读，不重发帧。
      hostReceipt = sessionDeletionReceipt("conflict");
      assert.deepEqual(
        await protocol.request(invoke("delete-archived", { confirmDelete: true })),
        { outcome: "error", receipt: { status: "stale" }, status: "sectionAction" },
      );
      assert.equal(writes.length, 2);

      // 终态不明：按 error + unknown 结算，同一 commandId 重放不自动重试。
      hostReceipt = sessionDeletionReceipt("unknown");
      const unknownCommand = randomBytes(16).toString("hex");
      const unknownResult = { outcome: "error", receipt: { status: "unknown" }, status: "sectionAction" };
      assert.deepEqual(
        await protocol.request({ ...invoke("delete-archived", { confirmDelete: true }), commandId: unknownCommand }),
        unknownResult,
      );
      assert.deepEqual(
        await protocol.request({ ...invoke("delete-archived", { confirmDelete: true }), commandId: unknownCommand }),
        unknownResult,
      );
      assert.equal(writes.length, 3);
    } finally {
      release?.();
      await protocol.dispose();
    }
  });
});

/**
 * 会话行直接写的声明与授权边界：没有写端口、`requires` 不恰好一项或已撤权时都不发帧。
 */
test("refuses the session write without an exact declaration or a live grant", async () => {
  await withHarness(async (harness) => {
    const writes: SessionWriteCall[] = [];
    const rejected = { status: "sectionAction", outcome: "rejected" };
    const release = harness.authority.openSessionScope({
      reason: "open",
      sessionId: "session-1",
      workspaceKey: harness.workspacePath,
      workspacePath: harness.workspacePath,
    });
    try {
      await harness.regrant([
        GIT_SECTION_CAPABILITY,
        SESSION_RENAME_CAPABILITY,
        SESSION_LIST_CAPABILITY,
      ]);
      // 没有注入写端口的装配（独立 CLI、standalone Web、远端）：动作不列出，也不发帧。
      const withoutPort = createProtocolNativePluginPage(() => harness.authority);
      try {
        const opened = await withoutPort.request(sessionRowOpen(harness, "session-rename", "session-1"));
        assert.equal(opened.status, "openedSection");
        assert.deepEqual(opened.instance.allowedActions, []);
        assert.deepEqual(
          await withoutPort.request({
            ...harness.client,
            actionId: "rename",
            commandId: "d".repeat(32),
            input: { title: "新标题" },
            instanceId: opened.instance.instanceId,
            kind: "invokeSection",
          }),
          rejected,
        );
      } finally {
        await withoutPort.dispose();
      }

      const protocol = createProtocolNativePluginPage(() => harness.authority, {
        async writeSessionMetadata(workspace, request) {
          writes.push({ request, workspace });
          return sessionWriteReceipt();
        },
      });
      try {
        // `requires` 多一项：声明不是恰好一项会话能力，动作不成立（不借读授权扩写范围）。
        const extra = await protocol.request(sessionRowOpen(harness, "session-rename-extra", "session-1"));
        assert.equal(extra.status, "openedSection");
        assert.deepEqual(extra.instance.allowedActions, []);
        const opened = await protocol.request(sessionRowOpen(harness, "session-rename", "session-1"));
        assert.equal(opened.status, "openedSection");
        assert.deepEqual(opened.instance.allowedActions, ["rename"]);
        // 撤权后同一实例不再签发写绑定，也不产生新的写帧。
        await harness.revoke(SESSION_RENAME_CAPABILITY.id);
        assert.deepEqual(
          await protocol.request({
            ...harness.client,
            actionId: "rename",
            commandId: "e".repeat(32),
            input: { title: "撤权后" },
            instanceId: opened.instance.instanceId,
            kind: "invokeSection",
          }),
          rejected,
        );
        assert.deepEqual(writes, []);
      } finally {
        await protocol.dispose();
      }
    } finally {
      release?.();
    }
  });
});

test("scopes installed plugin detail sections to the viewed installed plugin", async () => {
  await withHarness(async (harness) => {
    const protocol = createProtocolNativePluginPage(() => harness.authority);
    try {
      const list = (installedPluginId: string) => ({
        ...harness.client,
        kind: "listSections",
        slot: "plugins.detail",
        installedPluginId,
      });
      // 未授予展示：目标插件自己的区块也不出现。
      assert.deepEqual(await protocol.request(list(harness.pluginId)), {
        status: "listedSections",
        sections: [],
      });
      await harness.regrant([
        GIT_SECTION_CAPABILITY,
        GIT_RUN_CAPABILITY,
        FILES_READ_CAPABILITY,
      ]);
      await harness.grantOther([GIT_SECTION_CAPABILITY]);
      await harness.authority.invalidate([harness.pluginId, harness.otherPluginId]);
      // 列举只返回目标插件自己的贡献：另一个插件的同名槽位不会混进来。
      const own = await protocol.request(list(harness.pluginId));
      assert.equal(own.status, "listedSections");
      assert.deepEqual(
        own.sections.map(({ pluginId, contributionId }) => [pluginId, contributionId]),
        [[harness.pluginId, "detail-section"]],
      );
      const other = await protocol.request(list(harness.otherPluginId));
      assert.equal(other.status, "listedSections");
      assert.deepEqual(
        other.sections.map(({ pluginId, contributionId }) => [pluginId, contributionId]),
        [[harness.otherPluginId, "other-detail-section"]],
      );

      const open = (pluginId: string, contributionId: string, installedPluginId: string) => ({
        ...harness.client,
        kind: "openSection",
        slot: "plugins.detail",
        pluginId,
        contributionId,
        installedPluginId,
      });
      const opened = await protocol.request(
        open(harness.pluginId, "detail-section", harness.pluginId),
      );
      assert.equal(opened.status, "openedSection");
      // runner 动作只在 workspace.section.run 授予后可用，且只持有这一项执行绑定。
      assert.deepEqual(opened.instance.allowedActions, ["detail"]);
      assert.deepEqual(
        await protocol.request({
          ...harness.client,
          kind: "invokeSection",
          instanceId: opened.instance.instanceId,
          actionId: "detail",
          commandId: "d".repeat(32),
          input: {},
        }),
        { status: "sectionAction", outcome: "ok" },
      );
      await protocol.request({
        ...harness.client,
        kind: "close",
        instanceId: opened.instance.instanceId,
      });

      // 目标 A 不能打开插件 B 的贡献：共享 schema 与实例层都拒绝，且不签发实例。
      const cross = await protocol.request(
        open(harness.otherPluginId, "other-detail-section", harness.pluginId),
      );
      assert.equal(outcomeCode(cross), "plugin_page_instance_invalid");
      const crossDirect = await harness.instances.openSection({
        ...harness.client,
        slot: "plugins.detail",
        pluginId: harness.otherPluginId,
        contributionId: "other-detail-section",
        installedPluginId: harness.pluginId,
      });
      assert.equal(outcomeCode(crossDirect), "plugin_page_instance_invalid");
      // 缺选择器按无效请求拒绝，不会退化成「列出所有插件」。
      const missing = await harness.instances.listSections({
        ...harness.client,
        slot: "plugins.detail",
      });
      assert.equal(outcomeCode(missing), "plugin_page_instance_invalid");
      // 目标插件未装配：列举为空，打开按不可用拒绝。
      assert.deepEqual(await protocol.request(list("missing@local")), {
        status: "listedSections",
        sections: [],
      });
      const unassembled = await protocol.request(
        open("missing@local", "detail-section", "missing@local"),
      );
      assert.equal(outcomeCode(unassembled), "plugin_page_instance_unavailable");
    } finally {
      await protocol.dispose();
    }
  });
});
