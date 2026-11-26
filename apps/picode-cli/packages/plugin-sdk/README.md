# @picode/plugin-sdk

PiCode 原生插件作者 SDK：清单贡献类型、统一 GUI 挂载点目录、动态绑定与流式视图节点、`definePluginGui` 作者 API、同包 `piExtensions` 校验及纯校验器。
与宿主 `@picode/contracts` 共用同一份实现（`contracts` 从这里再导出），不依赖任何私有运行期包，可在 PiCode 工作区之外独立安装使用。

## 清单与 `definePluginGui`

在 `.picode-plugin/plugin.json` 中可同时声明 `piExtensions`（同包 Pi Agent 扩展）与 `contributions`（原生 GUI 表面），也可使用 `definePluginGui` / `definePluginManifest` 生成并校验：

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
      icon: "puzzle",
      targetSurfaceId: "main-view",
      view: ui.text("Example"),
    },
    {
      id: "main-view",
      slot: "app.mainView",
      scope: "app",
      title: "Example",
      page: { entry: "ui/index.html" },
    },
  ],
});
```

在同包 Pi Extension 中通过 `getPluginGui(pi)` 取得当前插件、工作区与会话隔离句柄（`publishState`、`pushStream`、`onCall`、`openSurface`、`requestInteraction`）。

## 挂载点与容器规则

- **面板容器**（`app.mainView`、`workspace.sidePane.tab`、`workspace.bottomPane.tab`、`app.dialog`、`settings.tab`）与**区块/卡片容器**（`session.capsule.section`、`session.header`、`session.tool.renderer`、`session.inline`、`session.interaction`、`session.composer.above`、`workspace.git.actions`、`workspace.todos.actions`、`workspace.files.actions`、`settings.section`）：同时支持动态 `native` 视图（含 `$bind` 数据绑定与流式 `log` 原语）与包内隔离 `page`（`renderer: "page"`）。
- **轻量触发项 / 徽章**（`app.sidebar.nav`、`app.commandPalette`、`workspace.header.actions`、`workspace.menu`、`session.menu`、`session.row.badge`、`workspace.files.menu`、`session.capsule.badge`、`session.tool.actions`、`session.message.actions`、`session.selection.actions`、`session.composer.toolbar`、`session.composer.actionMenu`、`session.composer.footer`）与 **@ 上下文源**（`session.composer.contextProvider`）：仅允许 `native` 渲染器。
- 已移除 `backgroundProcessSnapshot`、`local-ipc-v1`、`process.stop`、`process.output`。

## 校验

```ts
import { validatePluginManifest } from "@picode/plugin-sdk";

const { contributions, piExtensions, issues } = validatePluginManifest(manifest);
```
