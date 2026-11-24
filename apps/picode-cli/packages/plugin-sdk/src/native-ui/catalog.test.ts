import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildPluginUiCatalog,
  PLUGIN_UI_CAPABILITY_IDS,
  PLUGIN_UI_CATALOG,
  PLUGIN_UI_CONTRACT_VERSION,
  PLUGIN_UI_EVENT_IDS,
  PLUGIN_UI_KIND,
  PLUGIN_UI_KIND_VERSION,
  PLUGIN_UI_PLATFORM_COPY_TEXT_CAPABILITY,
  PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY,
  PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY,
  PLUGIN_UI_PLUGIN_SETTINGS_READ_CAPABILITY,
  PLUGIN_UI_PLUGIN_SETTINGS_WRITE_CAPABILITY,
  PLUGIN_UI_PROJECTS_LIST_CAPABILITY,
  PLUGIN_UI_RENDERER_KINDS,
  PLUGIN_UI_RUNNER_PANEL_ACTION_CONTRACT,
  PLUGIN_UI_RUNNER_PANEL_TARGET_FIELDS,
  PLUGIN_UI_SCOPE_KINDS,
  PLUGIN_UI_SESSION_HISTORY_CHANGED_EVENT,
  PLUGIN_UI_SESSION_PANEL_RUN_CAPABILITY,
  PLUGIN_UI_SLOT_IDS,
  PLUGIN_UI_WORKSPACE_TODOS_COMPLETE_CAPABILITY,
  getPluginUiCapability,
  getPluginUiEvent,
  getPluginUiSlot,
} from "./catalog.js";

/** design.md 首批扩展点：ID 面向产品语义，独立于 React 组件名。 */
const DESIGN_SLOT_IDS = [
  "app.navigation",
  "workspace.navigation",
  "app.page",
  "session.capsule.entry",
  "session.capsule.body",
  "session.capsule.section",
  "session.panel",
  "project.row",
  "project.menu",
  "session.row",
  "session.menu",
  "session.header",
  "session.composer.toolbar",
  "session.message.actions",
  "session.tool.detail",
  "workspace.files.actions",
  "workspace.git.actions",
  "workspace.todos.actions",
  "workspace.automations.actions",
  "settings.section",
  "settings.page",
  "plugins.detail",
];

describe("native plugin ui catalog", () => {
  it("publishes every design slot id exactly once", () => {
    assert.deepEqual([...PLUGIN_UI_SLOT_IDS], DESIGN_SLOT_IDS);
    assert.equal(new Set(PLUGIN_UI_SLOT_IDS).size, DESIGN_SLOT_IDS.length);
    for (const id of DESIGN_SLOT_IDS) assert.ok(getPluginUiSlot(id), `missing slot ${id}`);
  });

  it("separates the defined contract from runtime availability", () => {
    assert.equal(PLUGIN_UI_CATALOG.kind, PLUGIN_UI_KIND);
    assert.equal(PLUGIN_UI_CATALOG.kindVersion, PLUGIN_UI_KIND_VERSION);
    assert.equal(PLUGIN_UI_CATALOG.contractVersion, PLUGIN_UI_CONTRACT_VERSION);
    const available = [
      "settings.section.view", "settings.section.run", "app.settings.read", "app.settings.write",
      "app.settings.changed", "app.models.read", "workspace.section.view", "workspace.section.run",
      "workspace.files.read", "workspace.git.read", "workspace.todos.read", "workspace.todos.complete",
      "workspace.automations.read", "workspace.changed", "projects.read", "projects.list", "session.list",
      "workspace.todos.changed", "workspace.automations.changed", "projects.changed",
      "session.panel.view", "session.panel.run", "session.read", "session.capsule.entry", "session.capsule.body",
      "session.header", "session.composer.toolbar", "session.message.actions", "project.menu", "platform.select-file",
      "session.rename", "session.unread", "session.pin", "session.archive", "platform.copy-text", "plugins.detail",
      "session.deleteArchived", "platform.open-workspace-file", "settings.section",
      "session.attachments.metadata", "session.attachments.preview", "session.attachments.bytes",
      "session.tools.metadata", "session.tools.input", "session.tools.result",
    ];
    for (const entry of [
      ...PLUGIN_UI_CATALOG.slots,
      ...PLUGIN_UI_CATALOG.capabilities,
      ...PLUGIN_UI_CATALOG.events,
    ]) {
      assert.equal(entry.contractVersion, PLUGIN_UI_CONTRACT_VERSION);
      assert.equal(entry.supported, available.includes(entry.id), entry.id);
    }
  });

  it("publishes the expanded capsule block without claiming it is available", () => {
    const slot = getPluginUiSlot("session.capsule.section");
    assert.ok(slot);
    // 契约已发布，但真实 Electron 与配对 Web 的 ZIP 验收完成前不宣告可用。
    assert.equal(slot.supported, false);
    assert.deepEqual([...slot.scopes], ["session"]);
    assert.deepEqual([...slot.renderers], ["native"]);
  });

  it("keeps scopes and renderers inside the published vocabulary", () => {
    for (const slot of PLUGIN_UI_CATALOG.slots) {
      assert.ok(slot.scopes.length > 0);
      for (const scope of slot.scopes) assert.ok(PLUGIN_UI_SCOPE_KINDS.includes(scope));
      assert.ok(slot.renderers.length > 0);
      for (const renderer of slot.renderers) {
        assert.ok(PLUGIN_UI_RENDERER_KINDS.includes(renderer));
      }
    }
    for (const entry of [...PLUGIN_UI_CATALOG.capabilities, ...PLUGIN_UI_CATALOG.events]) {
      assert.ok(PLUGIN_UI_SCOPE_KINDS.includes(entry.scope));
    }
  });

  it("exposes stable first-batch capability and event ids", () => {
    assert.deepEqual(
      [...PLUGIN_UI_CAPABILITY_IDS],
      PLUGIN_UI_CATALOG.capabilities.map((entry) => entry.id),
    );
    assert.deepEqual(
      [...PLUGIN_UI_EVENT_IDS],
      PLUGIN_UI_CATALOG.events.map((entry) => entry.id),
    );
    assert.equal(getPluginUiCapability("session.input")?.access, "write");
    assert.equal(getPluginUiCapability("session.read")?.scope, "session");
    // 3.3 用户选区先登记 ID：作用域是会话，真实手势与验收完成前不宣告可用。
    assert.equal(getPluginUiCapability("session.selection.read")?.access, "read");
    assert.equal(getPluginUiCapability("session.selection.read")?.scope, "session");
    assert.equal(getPluginUiCapability("session.selection.read")?.supported, false);
    // 4.1 runner 私有存储：工作区作用域、读写两条独立授权；真实验收完成前不宣告可用。
    assert.equal(getPluginUiCapability(PLUGIN_UI_PLUGIN_SETTINGS_READ_CAPABILITY)?.access, "read");
    assert.equal(getPluginUiCapability(PLUGIN_UI_PLUGIN_SETTINGS_WRITE_CAPABILITY)?.access, "write");
    assert.equal(getPluginUiCapability(PLUGIN_UI_PLUGIN_SETTINGS_WRITE_CAPABILITY)?.scope, "workspace");
    assert.equal(getPluginUiCapability(PLUGIN_UI_PLUGIN_SETTINGS_READ_CAPABILITY)?.supported, false);
    assert.equal(getPluginUiCapability(PLUGIN_UI_PLUGIN_SETTINGS_WRITE_CAPABILITY)?.supported, false);
    assert.equal(getPluginUiEvent("session.status.changed")?.scope, "session");
    assert.equal(getPluginUiCapability("session.mcp"), undefined);
  });

  it("publishes the workspace change event for mounted workspace sections", () => {
    const event = getPluginUiEvent("workspace.changed");
    assert.equal(event?.scope, "workspace");
    assert.equal(event?.contractVersion, PLUGIN_UI_CONTRACT_VERSION);
    assert.equal(event?.supported, true);
  });

  it("publishes each domain change event separately", () => {
    for (const id of ["workspace.todos.changed", "workspace.automations.changed"]) {
      const event = getPluginUiEvent(id);
      assert.equal(event?.scope, "workspace");
      assert.equal(event?.contractVersion, PLUGIN_UI_CONTRACT_VERSION);
      assert.equal(event?.supported, true, id);
      assert.ok(PLUGIN_UI_EVENT_IDS.includes(id), `missing event ${id}`);
    }
    // 与文件失效事件互不合并：三者是各自的订阅。
    assert.notDeepEqual(
      getPluginUiEvent("workspace.todos.changed"),
      getPluginUiEvent("workspace.changed"),
    );
  });

  it("publishes the project catalog change event for the project row slot", () => {
    // 装配点：窗口目录所有者 `onChanged` → 观察层 → `projects.changed` 帧 → `project.row` 租约。
    const event = getPluginUiEvent("projects.changed");
    assert.equal(event?.scope, "workspace");
    assert.equal(event?.contractVersion, PLUGIN_UI_CONTRACT_VERSION);
    assert.equal(event?.supported, true);
    assert.ok(PLUGIN_UI_EVENT_IDS.includes("projects.changed"));
    // 目录失效与文件/任务失效互不合并：它只配对 `projects.read`。
    assert.notDeepEqual(getPluginUiEvent("projects.changed"), getPluginUiEvent("workspace.changed"));
  });

  it("publishes the project page selector as its own available grant", () => {
    assert.equal(PLUGIN_UI_PROJECTS_LIST_CAPABILITY, "projects.list");
    assert.deepEqual(getPluginUiCapability(PLUGIN_UI_PROJECTS_LIST_CAPABILITY), {
      access: "read",
      contractVersion: PLUGIN_UI_CONTRACT_VERSION,
      id: "projects.list",
      scope: "workspace",
      supported: true,
    });
    // 整份快照读的形状不变：两条授权独立，一条不会代指另一条。
    assert.equal(getPluginUiCapability("projects.read")?.supported, true);
    assert.notDeepEqual(
      getPluginUiCapability("projects.read"),
      getPluginUiCapability(PLUGIN_UI_PROJECTS_LIST_CAPABILITY),
    );
  });

  it("publishes the workspace to-do completion write as its own available grant", () => {
    // 装配点：`workspace.todos.actions` 区块的直接写动作 + 私有写帧 `completeWorkspaceTodo`。
    assert.equal(PLUGIN_UI_WORKSPACE_TODOS_COMPLETE_CAPABILITY, "workspace.todos.complete");
    assert.deepEqual(getPluginUiCapability(PLUGIN_UI_WORKSPACE_TODOS_COMPLETE_CAPABILITY), {
      id: "workspace.todos.complete",
      access: "write",
      scope: "workspace",
      contractVersion: PLUGIN_UI_CONTRACT_VERSION,
      supported: true,
    });
    // 完成与读取是两条独立授权：一条不会让另一条可用。
    assert.notEqual(
      getPluginUiCapability("workspace.todos.read")?.access,
      getPluginUiCapability(PLUGIN_UI_WORKSPACE_TODOS_COMPLETE_CAPABILITY)?.access,
    );
  });

  it("publishes platform copy-text as its own app-scoped grant", () => {
    // OpenSpec 4.6：复制写入的是客户端设备剪贴板，与目标工作区无关，所以是 `app` 作用域的读授权；
    // 与 `platform.select-file` 互不隐含。实际执行还需要安全上下文剪贴板与真实手势。
    assert.equal(PLUGIN_UI_PLATFORM_COPY_TEXT_CAPABILITY, "platform.copy-text");
    assert.deepEqual(getPluginUiCapability(PLUGIN_UI_PLATFORM_COPY_TEXT_CAPABILITY), {
      id: "platform.copy-text",
      access: "read",
      scope: "app",
      contractVersion: PLUGIN_UI_CONTRACT_VERSION,
      supported: true,
    });
    assert.notEqual(
      getPluginUiCapability(PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY)?.scope,
      getPluginUiCapability(PLUGIN_UI_PLATFORM_COPY_TEXT_CAPABILITY)?.scope,
    );
  });

  it("publishes the independently granted platform file selection intent", () => {
    assert.equal(PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY, "platform.select-file");
    assert.deepEqual(getPluginUiCapability(PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY), {
      id: "platform.select-file",
      access: "read",
      scope: "workspace",
      contractVersion: PLUGIN_UI_CONTRACT_VERSION,
      supported: true,
    });
    // 与工作区文件读取同级但互不隐含：读了文件不代表能发起选择，反之亦然。
    assert.equal(getPluginUiCapability("workspace.files.read")?.scope, "workspace");
    assert.notEqual(
      getPluginUiCapability("workspace.files.read")?.id,
      PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY,
    );
  });

  it("publishes controlled workspace file opening as its own workspace grant", () => {
    // OpenSpec 4.6：受控打开驱动目标工作区宿主的系统默认应用，与文件选择是两条独立授权。
    assert.equal(PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY, "platform.open-workspace-file");
    assert.deepEqual(getPluginUiCapability(PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY), {
      id: "platform.open-workspace-file",
      access: "read",
      scope: "workspace",
      contractVersion: PLUGIN_UI_CONTRACT_VERSION,
      supported: true,
    });
    // 两条能力互不隐含：选择能力的授予不会让打开变成可用。
    assert.notEqual(
      getPluginUiCapability(PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY)?.id,
      getPluginUiCapability(PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY)?.id,
    );
  });

  it("publishes runner execution as a separate session write grant", () => {
    const run = getPluginUiCapability(PLUGIN_UI_SESSION_PANEL_RUN_CAPABILITY);
    assert.equal(PLUGIN_UI_SESSION_PANEL_RUN_CAPABILITY, "session.panel.run");
    assert.ok(PLUGIN_UI_CAPABILITY_IDS.includes(PLUGIN_UI_SESSION_PANEL_RUN_CAPABILITY));
    assert.equal(run?.id, "session.panel.run");
    assert.equal(run?.contractVersion, PLUGIN_UI_CONTRACT_VERSION);
    assert.equal(run?.scope, "session");
    assert.equal(run?.access, "write");
    // 生产渲染、派发与会话输入路由已接入：可用性跟随装配，不再提前宣告也不拖延。
    assert.equal(run?.supported, true);

    // 展示与执行是两个 ID：view 保持只读展示语义，不因 run 变成内容读取或动作授权。
    const view = getPluginUiCapability("session.panel.view");
    assert.equal(view?.access, "read");
    assert.equal(view?.scope, "session");
    assert.equal(view?.supported, true);
    assert.notEqual(run?.id, view?.id);
  });

  it("publishes independent app grants for viewing a settings section and executing its runner", () => {
    const section = getPluginUiSlot("settings.section");
    assert.equal(section?.supported, true);
    assert.deepEqual(section?.scopes, ["app"]);
    assert.deepEqual(section?.renderers, ["native"]);
    assert.equal(getPluginUiSlot("settings.page")?.supported, false);
    const view = getPluginUiCapability("settings.section.view");
    const run = getPluginUiCapability("settings.section.run");
    assert.deepEqual(view, {
      id: "settings.section.view", access: "read", scope: "app", contractVersion: 1, supported: true,
    });
    assert.deepEqual(run, {
      id: "settings.section.run", access: "write", scope: "app", contractVersion: 1, supported: true,
    });
  });

  it("pins the first non-retryable runner panel action contract", () => {
    const contract = PLUGIN_UI_RUNNER_PANEL_ACTION_CONTRACT;
    assert.equal(contract.slot, "session.panel");
    assert.equal(contract.renderer, "native");
    // 只有声明了包内 runner 入口的面板才走这条执行路径。
    assert.equal(contract.runner, "declared");
    assert.equal(contract.access, "write");
    assert.equal(contract.gesture, true);
    // 恰好一个能力，不允许追加更宽或额外的能力。
    assert.deepEqual([...contract.requires], [PLUGIN_UI_SESSION_PANEL_RUN_CAPABILITY]);
    assert.equal(contract.requires.length, 1);
    // 不可重试：重复 commandId 不重跑，传输层也不自动重放写操作。
    assert.equal(contract.retry, "never");
    assert.equal(contract.dedupe, "commandId");
    assert.equal(contract.replay, "never");
    // 目标身份全部由 Host 按面板实例签发，插件请求不带这些字段。
    assert.deepEqual(
      [...contract.target],
      ["workspaceKey", "sessionId", "attachmentId", "contributionId", "copyId", "leaseId"],
    );
    assert.deepEqual([...contract.target], [...PLUGIN_UI_RUNNER_PANEL_TARGET_FIELDS]);
    assert.deepEqual(contract.input, { kind: "form-values", normalize: true });
    assert.deepEqual(contract.receipt, {
      includesChildOutput: false,
      includesDiagnostics: false,
      kind: "structured",
    });
  });

  it("publishes only the runner panel concepts dispatch actually reads", () => {
    const contract: Record<string, unknown> = PLUGIN_UI_RUNNER_PANEL_ACTION_CONTRACT;
    // 字段集合即公开面：能触发（access/gesture/requires）、如何去重（dedupe/retry/replay）、
    // 目标与载荷（target/input）、回执与适用范围；新增概念必须先在生产派发里落地。
    assert.deepEqual(Object.keys(contract).toSorted(), [
      "access",
      "dedupe",
      "gesture",
      "input",
      "receipt",
      "renderer",
      "replay",
      "requires",
      "retry",
      "runner",
      "slot",
      "target",
    ]);
    // 输入字节预算由会话面板 Invoke 的归一化独占持有：SDK 不复述数字，也不承诺查询终态。
    assert.deepEqual(Object.keys(contract.input as object).toSorted(), ["kind", "normalize"]);
  });

  it("publishes the installed plugin detail slot", () => {
    const slot = getPluginUiSlot("plugins.detail");
    assert.ok(slot);
    assert.equal(slot.supported, true);
    assert.deepEqual(slot.scopes, ["workspace"]);
    assert.deepEqual(slot.renderers, ["native"]);
  });

  it("publishes the project menu as a native workspace surface", () => {
    const slot = getPluginUiSlot("project.menu");
    assert.ok(slot);
    assert.deepEqual(slot.scopes, ["workspace"]);
    assert.deepEqual(slot.renderers, ["native"]);
    assert.equal(slot.supported, true);
    assert.equal(getPluginUiSlot("project.row")?.supported, false);
    assert.equal(getPluginUiCapability("projects.read")?.supported, true);
  });

  it("keeps the runner panel contract inside the published surface", () => {
    const contract = PLUGIN_UI_RUNNER_PANEL_ACTION_CONTRACT;
    // 契约引用的能力必须真的在目录里，且随生产派发标为可用。
    const capability = getPluginUiCapability(contract.requires[0]);
    assert.ok(capability);
    assert.equal(capability.supported, true);
    // 执行授权可用不代表位置可用：槽位可用性由各自挂载点单独宣告。
    assert.equal(getPluginUiSlot(contract.slot)?.supported, false);
    // 执行授权不是数据授权：契约不引用任何读取能力。
    for (const id of contract.requires) {
      assert.notEqual(getPluginUiCapability(id)?.access, "read");
      assert.notEqual(id, "session.read");
    }
  });

  it("builds a fresh machine-readable catalog on each call", () => {
    const first = buildPluginUiCatalog();
    assert.deepEqual(first, PLUGIN_UI_CATALOG);
    assert.notEqual(first, PLUGIN_UI_CATALOG);
    assert.deepEqual(JSON.parse(JSON.stringify(first)), first);
    first.slots[0]!.scopes = [];
    assert.notDeepEqual(first, PLUGIN_UI_CATALOG);
  });
});

describe("session history changed event", () => {
  it("publishes one narrow session-scoped entry that stays unavailable until acceptance", () => {
    // 只发布「历史变过」这一格：没有条目、正文、游标，也没有第二个历史事件 ID。
    const event = getPluginUiEvent(PLUGIN_UI_SESSION_HISTORY_CHANGED_EVENT);
    assert.ok(event);
    assert.equal(event.id, "session.history.changed");
    assert.equal(event.scope, "session");
    assert.equal(event.contractVersion, PLUGIN_UI_CONTRACT_VERSION);
    // 真实 Electron／配对 Web 验收完成前目录保持不可用：宿主不会宣告能收这条通知。
    assert.equal(event.supported, false);
  });
});
