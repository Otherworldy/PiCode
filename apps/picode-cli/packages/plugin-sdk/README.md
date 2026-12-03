# @picode/plugin-sdk

PiCode 原生插件作者 SDK：清单贡献类型、统一 GUI 挂载点目录、动态绑定与流式视图节点、多语言（`$i18n` / `titleI18n` / `toolLabels`）、`definePluginGui` 作者 API、同包 `piExtensions` 校验及纯校验器。
与宿主 `@picode/contracts` 共用同一份实现（`contracts` 从这里再导出），不依赖任何私有运行期包，可在 PiCode 工作区之外独立安装使用。

## 清单、多语言与 `definePluginGui`

在 `.picode-plugin/plugin.json` 中可同时声明 `displayName` / `displayNameI18n`、`description` / `descriptionI18n`、`piExtensions`（同包 Pi Agent 扩展）、`toolLabels`（扩展工具多语言摘要标题）与 `contributions`（原生 GUI 表面），也可使用 `definePluginGui` / `definePluginManifest` 生成并校验：

```ts
import { bind, definePluginManifest, getPluginGui, ui } from "@picode/plugin-sdk";

export const manifest = definePluginManifest({
  name: "example-gui",
  version: "1.0.0",
  piExtensions: ["extensions/main.ts"],
  surfaces: [
    {
      id: "sidebar-nav",
      slot: "app.sidebar.nav",
      scope: "app",
      title: "Example",
      titleI18n: { "en-US": "Example", "zh-CN": "示例" },
      icon: "activity",
      targetSurfaceId: "main-view",
      view: ui.text({ $i18n: { "en-US": "Example", "zh-CN": "示例" } }),
    },
    {
      id: "main-view",
      slot: "app.mainView",
      scope: "app",
      title: "Example",
      titleI18n: { "en-US": "Example", "zh-CN": "示例" },
      page: { entry: "ui/index.html" },
    },
  ],
});
```

在同包 Pi Extension 中通过 `getPluginGui(pi)` 取得当前插件、工作区与会话隔离句柄（`publishState`、`pushStream`、`onCall`、`openSurface`、`requestInteraction`、`invalidateWorkspace`、`readConfig`、`withWorkspaceFileLock`、`completeModel`、`getActiveMode`、`onModeChange`、`requestModeChange`、`beginReviewHold`、`settleReviewHold`）。
插件亦可声明 `kind: "mode"` 会话模式（支持多语言标题/描述、`icon`、`exclusiveGroup`、`slashCommand`）、按模式动态生效的 `kind: "toolPolicy"`（`whenMode`、`readOnly`、`denyShell`、`allowShell`、`pathPatterns`；省略 `allowShell` 时策略生效期间 Shell 一律拒绝，显式 `allowShell: true` 才让终端回落到会话既有权限闸，与 `denyShell` 互斥）、在隔离 `page` 上通过 `capabilities: ["platform.untrusted-html-preview"]` 与 `page.previewBridge` 加载离线 HTML 沙箱预览帧，以及在 `workspace` 贡献上声明 `plugin.config.read/write`、带 `pathPrefixes` 约束的 `workspace.files.read/write`（如 `{ "id": "workspace.files.write", "pathPrefixes": [".pi/memory"] }`）、`app.models.read`、`app.models.complete` 与 `"execution": "job"` 长时异步动作。

## 声明式节点（`PluginUiNode`）

- 支持 13 种受批节点：`text`、`status`、`badge`、`icon`、`stepGlyph`、`collapsible`、`row`、`column`、`list`、`table`、`log`、`form`、`button`；所有节点支持 `when` 条件显隐。
- 文本字段与 `$bind.fallback` 均支持 `{ $i18n, params? }` 多语言表达式及参数插值；`text` 支持 `clamp`、`size`、`weight`、`tone: "subtlest"`、`strikethrough` 与 `elapsedSince` 相对耗时；新增 `stepGlyph`（`pending | in_progress | inProgress | completed` 步骤状态圆点）与 `collapsible`（`variant: "section" | "composerDrawer"` 可折叠容器）；`row` 支持 `density`（`default | compact | header | item | toolbar`）、`justify`、`align`、`grow` 与点击动作（`action` / `openSurface` / `params`）；`list` 支持 `direction: "row"` + `wrap`；`button` 支持 `size: "xs" | "sm"`、`icon`、`active`（动态选中态绑定）；`log` 支持 `presentation: "card" | "panel"` 与 `running`。

## 挂载点与容器规则（4 类容器 × 31 个槽位）

- **面板容器**（`app.mainView`、`workspace.sidePane.tab`、`workspace.bottomPane.tab`、`app.dialog`、`settings.tab`）与**区块/卡片容器**（`session.capsule.section`、`session.header`、`session.tool.renderer`、`session.inline`、`session.interaction`、`session.composer.above`、`workspace.git.actions`、`workspace.todos.actions`、`workspace.files.actions`、`settings.section`）：同时支持动态 `native` 视图（含 `$bind` 数据绑定与流式 `log` 原语）与包内隔离 `page`（`renderer: "page"`）。
- **轻量触发项 / 徽章**（`app.sidebar.nav`、`app.commandPalette`、`workspace.header.actions`、`workspace.menu`、`session.menu`、`session.row.badge`、`workspace.files.menu`、`session.capsule.badge`、`session.tool.actions`、`session.message.actions`、`session.selection.actions`、`session.composer.toolbar`、`session.composer.actionMenu`、`session.composer.modelMenu`、`session.composer.footer`）与 **@ 上下文源**（`session.composer.contextProvider`）：仅允许 `native` 渲染器。
- 已移除 `backgroundProcessSnapshot`、`local-ipc-v1`、`process.stop`、`process.output`。

### Composer 模型菜单动作

`session.composer.modelMenu` 使用 `native` 声明轻量动作。宿主根据 `title`、`titleI18n` 和 `icon` 渲染菜单项，声明中仍须提供 `view`。`workspace` 动作在草稿和已有会话中均可用，派发时不传会话 ID。`session` 动作仅在 Composer 已有会话时显示，并派发给该会话。

用 `targetSurfaceId` 打开同一插件的面板或对话框。省略该字段时，工作区 `runner` 或会话扩展的 `gui.onCall` 处理 `actions[0].id` 对应的方法，没有声明动作时使用贡献 `id`。参见[清单示例](../../../../docs/picode-native-plugin-capabilities.md#composer-模型菜单动作)。

动作成功时可返回 `PluginUiModelMenuSelection`，例如 `{ kind: "selectModel", providerId: "my-provider", modelId: "my-model" }`。宿主校验当前目录并沿用输入框的选模流程。

## 校验

```ts
import { validatePluginManifest } from "@picode/plugin-sdk";

const { contributions, piExtensions, toolLabels, issues } = validatePluginManifest(manifest);
```
