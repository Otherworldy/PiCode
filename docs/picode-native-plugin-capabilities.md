# PiCode 原生插件能力

PiCode 原生插件通过 **PiCode 统一 GUI Bridge（`nativePlugin/gui`）** 与 **PiCode Host API** 为桌面与配对手机端提供跨端页面与界面扩展，并支持同包声明标准 **Pi Agent 扩展（`piExtensions`）**。`mcpServers` 可以和原生能力出现在同一个插件里，但只声明普通 MCP 工具、资源或 MCP Apps；宿主不会通过 MCP 回退或调用原生 GUI 能力。

- **双层正交分工**：Agent 循环、模型工具、生命周期钩子与斜杠命令由同包 `piExtensions` 经 Pi `ExtensionAPI` 实现；桌面连续流（`desktop-continuous`）与配对手机可恢复流（`web-remote-replayable`）的跨端 GUI 表面与交互由 PiCode 原生插件承担。
- **插件自通信与宿主权限分离**：插件自身前端表面与自身后端（会话内 Pi Extension 的 `gui` 句柄，或工作区/应用级 `runner`）之间通过 `publishState`、`pushStream`、`call`（带结构化返回值）与 `openSurface` 双向通信，无需申请宿主业务权限；仅当插件读写宿主数据（工作区文件、Git、待办、项目目录、会话内容、平台剪贴板/文件选择）时才逐项校验宿主能力授权与 `ui.epoch`。
- **零贡献零界面**：任何挂载点在当前作用域下没有已启用插件的有效贡献时，客户端不渲染空按钮、空菜单或占位入口。

## 清单声明（`.picode-plugin/plugin.json`）

原生插件统一在包根目录 `.picode-plugin/plugin.json` 中声明 `piExtensions` 与 `contributions`（合法清单均可通过 `@picode/plugin-sdk` 的 `validatePluginManifest` 校验）：

```json
{
  "name": "example-process-plugin",
  "version": "1.0.0",
  "piExtensions": ["extensions/processes.ts"],
  "contributions": {
    "schemaVersion": 1,
    "entries": [
      {
        "id": "capsule-badge",
        "kind": "ui",
        "version": 1,
        "slot": "session.capsule.badge",
        "scope": "session",
        "renderer": "native",
        "title": "Processes",
        "icon": "terminal",
        "badge": { "$bind": "runningBadge" },
        "targetSurfaceId": "process-panel",
        "view": {
          "type": "badge",
          "label": { "$bind": "runningBadge", "fallback": "0" },
          "tone": "info"
        }
      },
      {
        "id": "process-panel",
        "kind": "ui",
        "version": 1,
        "slot": "workspace.bottomPane.tab",
        "scope": "session",
        "renderer": "native",
        "title": "Processes",
        "icon": "terminal",
        "actions": [
          { "id": "kill", "title": "Stop", "access": "write" }
        ],
        "view": {
          "type": "column",
          "gap": "sm",
          "children": [
            {
              "type": "list",
              "each": { "$bind": "processes", "fallback": [] },
              "emptyText": "No running processes",
              "template": {
                "type": "row",
                "gap": "xs",
                "children": [
                  { "type": "status", "label": { "$bind": "$item.status", "fallback": "running" } },
                  { "type": "text", "text": { "$bind": "$item.command", "fallback": "" }, "tone": "mono" },
                  {
                    "type": "button",
                    "title": "Stop",
                    "action": "kill",
                    "tone": "destructive",
                    "params": { "id": { "$bind": "$item.id" } }
                  }
                ]
              }
            },
            { "type": "log", "streamId": { "$bind": "activeStreamId" }, "maxLines": 500 }
          ]
        }
      }
    ]
  }
}
```

- `piExtensions`：包根内受管相对 `.ts`/`.mts`/`.mjs`/`.js` 入口（禁止越界 `..` 或符号链接）。启用并核验摘要后挂载到会话运行时，宿主向其注入仅绑定当前 `{ pluginId, workspaceKey, sessionId }` 的 `gui` 句柄。
- `ask` v2、`status` v2、`command`、`skill` 与 `toolPolicy` 继续保留既有声明契约；已废弃的 `backgroundProcessSnapshot`、`local-ipc-v1`、`process.stop` 与 `process.output` 已被移除并在校验时直接拒绝。

## 使用 `definePluginGui` 与 `getPluginGui`

作者可通过 `@picode/plugin-sdk` 的 TypeScript 辅助 API 构建声明并连接同包 Pi Extension 后端：

```ts
import { bind, definePluginManifest, getPluginGui, ui } from "@picode/plugin-sdk";

export const manifest = definePluginManifest({
  name: "example-process-plugin",
  version: "1.0.0",
  piExtensions: ["extensions/processes.ts"],
  surfaces: [
    {
      id: "process-panel",
      slot: "workspace.bottomPane.tab",
      scope: "session",
      title: "Processes",
      actions: [{ id: "kill", title: "Stop", access: "write" }],
      view: ui.column([
        ui.each(
          bind("processes", []),
          ui.row([
            ui.status(bind("$item.status", "running")),
            ui.text(bind("$item.command"), { tone: "mono" }),
            ui.button("Stop", "kill", { tone: "destructive", params: { id: bind("$item.id") } }),
          ]),
        ),
        ui.log(bind("activeStreamId"), { maxLines: 500 }),
      ]),
    },
  ],
});

// extensions/processes.ts
export default function registerExtension(pi: unknown) {
  const gui = getPluginGui(pi);
  if (!gui) return;
  gui.publishState("process-panel", { processes: [], activeStreamId: "main" });
  gui.onCall("kill", async ({ id }) => ({ ok: true, id }));
}
```

## 统一挂载点矩阵（4 类容器）

客户端使用 4 个通用容器承载全部标准挂载点；`< 768px` 窄屏与配对手机视口自动将侧栏与底栏面板映射为全屏可关闭抽屉 Sheet。

| 容器原语 | 允许渲染器 | 挂载点（`slot`） |
| --- | --- | --- |
| 面板容器（`PluginPaneHost`） | `native` / `page` | `app.mainView`、`workspace.sidePane.tab`、`workspace.bottomPane.tab`、`app.dialog`、`settings.tab` |
| 区块与卡片容器（`PluginSectionHost`） | `native` / `page` | `session.capsule.section`、`session.header`、`session.tool.renderer`、`session.inline`、`session.interaction`、`session.composer.above`、`workspace.git.actions`、`workspace.todos.actions`、`workspace.files.actions`、`settings.section` |
| 轻量触发项与徽章（`PluginActionItems`） | 仅 `native` | `app.sidebar.nav`、`app.commandPalette`、`workspace.header.actions`、`workspace.menu`、`session.menu`、`session.row.badge`、`workspace.files.menu`、`session.capsule.badge`、`session.tool.actions`、`session.message.actions`、`session.selection.actions`、`session.composer.toolbar`、`session.composer.actionMenu`、`session.composer.footer` |
| 输入上下文源（`PluginMentionHost`） | 仅 `native` | `session.composer.contextProvider` |

## 隔离页面（`renderer: "page"`）与平台能力

在任意**面板容器**或**区块/卡片容器**中设置 `"renderer": "page"` 并给出 `"page": { "entry": "ui/index.html" }`，即可挂载沙箱隔离 `iframe`（`sandbox="allow-scripts"`、不透明 origin、严格 CSP 与每实例 CSPRNG 令牌）。页面通过 `ready` 转移的 `MessagePort` 直连同一 `nativePlugin/gui` 通道（状态、流式日志、带返回值的 `call`、受控 `openSurface`），并可按需申请独立平台意图与宿主读取能力：

```json
{
  "name": "example-page-plugin",
  "version": "1.0.0",
  "contributions": {
    "schemaVersion": 1,
    "entries": [
      {
        "id": "board",
        "kind": "ui",
        "version": 1,
        "slot": "app.mainView",
        "scope": "app",
        "renderer": "page",
        "title": "Board",
        "page": { "entry": "ui/index.html" },
        "capabilities": ["app.client.read", "platform.copy-text", "platform.select-file"]
      }
    ]
  }
}
```

## 相关规范

- [Host API 规范](specs/picode-native-plugin-host-api.md)
- [原生插件能力边界与授权规范](specs/picode-native-plugin-capabilities.md)
- [声明式命令贡献](specs/picode-native-plugin-command-contribution.md)
- [文件读取契约](specs/picode-native-plugin-workspace-files.md) · [Git 读取契约](specs/picode-native-plugin-git-read.md)
- [任务与待办契约](specs/picode-native-plugin-task-services.md) · [Host 共享偏好](specs/host-shared-preferences.md)
- [隔离页文件选择](specs/picode-native-plugin-page-select-file.md) · [受控打开文件](specs/picode-native-plugin-open-workspace-file.md) · [复制文本](specs/picode-native-plugin-page-copy-text.md)
