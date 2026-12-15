# PiCode 原生插件开发指南

PiCode 原生插件通过 **PiCode 统一 GUI Bridge（`nativePlugin/gui`）** 与 **PiCode Host API** 为桌面与配对手机端提供跨端页面与界面扩展，并支持同包声明标准 **Pi Agent 扩展（`piExtensions`）**。`mcpServers` 可以和原生能力出现在同一个插件里，但只声明普通 MCP 工具、资源或 MCP Apps；宿主不会通过 MCP 回退或调用原生 GUI 能力。

- **双层正交分工**：Agent 循环、模型工具、生命周期钩子与斜杠命令由同包 `piExtensions` 经 Pi `ExtensionAPI` 实现；桌面连续流（`desktop-continuous`）与配对手机可恢复流（`web-remote-replayable`）的跨端 GUI 表面与交互由 PiCode 原生插件承担。
- **插件自通信与宿主权限分离**：插件自身前端表面与自身后端（会话内 Pi Extension 的 `gui` 句柄，或工作区/应用级 `runner`）之间通过 `publishState`、`pushStream`、`call`（带结构化返回值）与 `openSurface` 双向通信，无需申请宿主业务权限；仅当插件读写宿主数据（工作区文件、Git、自动化、项目目录、会话内容、平台剪贴板/文件选择）时才逐项校验宿主能力授权与 `ui.epoch`。
- **零贡献零界面与动态静默**：任何挂载点在当前作用域下没有有效贡献时不渲染外框或占位；`native` 根节点 `when` 条件求值为假时整体静默（连同胶囊内部分隔线一并省略）；携带动态 `badge` 绑定的轻量按钮（如 `session.composer.toolbar`）在计数/徽章为空时不渲染。

## 清单声明（`.picode-plugin/plugin.json`）

原生插件统一在包根目录 `.picode-plugin/plugin.json` 中声明元数据、`piExtensions`、`toolLabels` 与 `contributions`（合法清单均可通过 `@picode/plugin-sdk` 的 `validatePluginManifest` 校验）：

```json
{
  "name": "example-process-plugin",
  "version": "1.0.0",
  "displayName": "Background Processes",
  "displayNameI18n": {
    "en-US": "Background Processes",
    "zh-CN": "后台进程"
  },
  "description": "Manage background shell processes with live log streaming.",
  "descriptionI18n": {
    "en-US": "Manage background shell processes with live log streaming.",
    "zh-CN": "管理后台命令进程并实时查看流式输出日志。"
  },
  "piExtensions": ["extensions/processes.ts"],
  "toolLabels": {
    "process_start": {
      "title": "Start process",
      "titleI18n": { "en-US": "Start process", "zh-CN": "启动进程" }
    }
  },
  "contributions": {
    "schemaVersion": 1,
    "entries": [
      {
        "id": "composer-processes",
        "kind": "ui",
        "version": 1,
        "slot": "session.composer.toolbar",
        "scope": "session",
        "surfaceId": "capsule",
        "targetSurfaceId": "process-logs",
        "renderer": "native",
        "title": "Processes",
        "titleI18n": { "en-US": "Processes", "zh-CN": "进程" },
        "icon": "terminal",
        "badge": { "$bind": "badge", "fallback": "" },
        "view": { "type": "badge", "label": { "$bind": "badge", "fallback": "" }, "tone": "neutral" }
      },
      {
        "id": "capsule-section",
        "kind": "ui",
        "version": 1,
        "slot": "session.capsule.section",
        "scope": "session",
        "surfaceId": "capsule",
        "renderer": "native",
        "title": "Processes",
        "titleI18n": { "en-US": "Processes", "zh-CN": "进程" },
        "icon": "terminal",
        "actions": [
          { "id": "stop", "title": "Stop", "titleI18n": { "en-US": "Stop", "zh-CN": "停止" }, "access": "write", "requires": [], "gesture": true }
        ],
        "view": {
          "type": "column",
          "gap": "none",
          "when": { "$bind": "hasRunning" },
          "children": [
            {
              "type": "row",
              "density": "header",
              "gap": "xs",
              "children": [
                { "type": "text", "text": { "$i18n": { "en-US": "Processes", "zh-CN": "进程" } }, "tone": "subtle", "size": "base" },
                {
                  "type": "text",
                  "text": {
                    "$i18n": { "en-US": "{count} running", "zh-CN": "{count} 个运行中" },
                    "params": { "count": { "$bind": "runningCount", "fallback": 0 } }
                  },
                  "tone": "subtlest",
                  "size": "sm"
                }
              ]
            },
            {
              "type": "list",
              "gap": "none",
              "each": { "$bind": "processes", "fallback": [] },
              "template": {
                "type": "row",
                "density": "item",
                "align": "start",
                "gap": "sm",
                "openSurface": { "surfaceId": "process-logs", "params": { "id": { "$bind": "$item.id" } } },
                "children": [
                  { "type": "icon", "name": "terminal", "tone": "subtle" },
                  {
                    "type": "column",
                    "gap": "xs",
                    "grow": true,
                    "children": [
                      { "type": "text", "text": { "$bind": "$item.command", "fallback": "" }, "clamp": 2 },
                      {
                        "type": "row",
                        "justify": "between",
                        "gap": "sm",
                        "children": [
                          { "type": "text", "elapsedSince": { "$bind": "$item.startedAt" }, "tone": "subtle", "size": "base" },
                          {
                            "type": "button",
                            "title": { "$i18n": { "en-US": "Stop", "zh-CN": "停止" } },
                            "action": "stop",
                            "tone": "ghost",
                            "size": "xs",
                            "icon": "stop",
                            "params": { "id": { "$bind": "$item.id" } }
                          }
                        ]
                      }
                    ]
                  }
                ]
              }
            }
          ]
        }
      },
      {
        "id": "process-logs",
        "kind": "ui",
        "version": 1,
        "slot": "workspace.sidePane.tab",
        "scope": "session",
        "surfaceId": "process-logs",
        "renderer": "native",
        "title": "Processes",
        "titleI18n": { "en-US": "Processes", "zh-CN": "进程" },
        "icon": "terminal",
        "actions": [
          { "id": "selectProcess", "title": "Select process", "titleI18n": { "en-US": "Select process", "zh-CN": "选择进程" }, "access": "read", "requires": [] },
          { "id": "stop", "title": "Stop", "titleI18n": { "en-US": "Stop", "zh-CN": "停止" }, "access": "write", "requires": [], "gesture": true }
        ],
        "view": {
          "type": "column",
          "gap": "none",
          "children": [
            {
              "type": "row",
              "density": "toolbar",
              "gap": "xs",
              "wrap": true,
              "when": { "$bind": "hasMultiple" },
              "children": [
                {
                  "type": "list",
                  "direction": "row",
                  "wrap": true,
                  "gap": "xs",
                  "each": { "$bind": "processes", "fallback": [] },
                  "template": {
                    "type": "button",
                    "title": { "$bind": "$item.displaySummary", "fallback": "" },
                    "action": "selectProcess",
                    "tone": "ghost",
                    "active": { "$bind": "$item.selected" },
                    "size": "xs",
                    "params": { "id": { "$bind": "$item.id" } }
                  }
                }
              ]
            },
            {
              "type": "log",
              "presentation": "panel",
              "running": { "$bind": "activeRunning" },
              "streamId": { "$bind": "activeStreamId", "fallback": "none" },
              "maxLines": 2000
            }
          ]
        }
      }
    ]
  }
}
```

- **`piExtensions`**：包根内受管相对 `.ts`/`.mts`/`.mjs`/`.js` 入口（最多 16 个，禁止越界 `..` 或符号链接）。启用后挂载到会话 Pi 运行时，宿主注入仅绑定当前 `{ pluginId, workspaceKey, sessionId }` 的隔离 `gui` 句柄。
- **`toolLabels`**：可选映射表（最多 64 个工具名），为插件注册的扩展工具声明 `{ title, titleI18n }`。会话工具调用卡（包括未覆盖 `session.tool.renderer` 的默认折叠行）会按客户端语言自动展示本地化类别名称。
- **已废弃契约**：`backgroundProcessSnapshot`、`local-ipc-v1`、`process.stop` 与 `process.output` 已被移除并在清单校验阶段直接拒绝；`ask` v2、`status` v2、`command`、`skill` 与 `toolPolicy` 保持兼容。

## 多语言本地化（i18n）

1. **包级与贡献级**：
   - 清单顶层支持 `displayName` / `displayNameI18n` 与 `description` / `descriptionI18n`（本地导入插件在设置页已安装列表与搜索中自动按语言展示）。
   - 每个 `kind: "ui"` 贡献条目及 `actions[]` 中的每个动作均支持 `title` + `titleI18n`（兼容 `title_i18n`，最多 32 个 locale 键，如 `"zh-CN"`、`"en-US"`）。
2. **声明式文本与动态状态 `$i18n`**：
   - 原生节点的所有展示文本字段（`text.text`、`status.label`、`badge.label`、`button.title`、`list.emptyText`、`table.columns[]`、`form.fields[].title/placeholder`、`form.submitTitle`）及 `$bind` 的 `fallback` 均可传入 `{ "$i18n": Record<string, string>, "params"?: Record<string, PluginUiBindable<PluginUiScalar>> }`。
   - 后端经 `gui.publishState(...)` 发布的状态字段本身也可直接写入 `{ "$i18n": { "en-US": "...", "zh-CN": "..." }, "params"?: { ... } }`。桌面端与配对手机端共用同一份后端状态，各自按客户端当前 `locale`（精确匹配 → 语言前缀 → 默认/英文兜底）实时渲染，切换语言即时生效。

## 声明式原生组件目录（`PluginUiNode`）

客户端渲染器只接受以下 13 种受批节点类型；所有节点均支持 `when: { "$bind": string, "fallback"?: boolean }` 条件显隐（禁止 `__proto__`/`constructor`/`prototype` 等原型链路径）：

| 节点 `type` | 关键属性与能力 |
| --- | --- |
| `text` | `text`（字面量 / `$i18n` / `$bind`）、`tone`（`default \| subtle \| subtlest \| mono`）、`size`（`sm \| base`）、`weight`（`normal \| medium`）、`clamp`（`1 \| 2 \| 3`）、`strikethrough`（布尔或 `$bind`）、`elapsedSince`（`$bind` 毫秒时间戳，客户端按秒实时渲染相对耗时） |
| `status` / `badge` | `label`（字面量 / `$i18n` / `$bind`）、`tone`（支持 `$bind`：`neutral \| info \| warning \| danger \| success`） |
| `icon` | `name`（支持 `$bind`，枚举：`terminal \| cpu \| activity \| stop \| play \| logs \| refresh \| trash \| clock \| check \| alert \| chevronRight \| lightbulb \| layout \| target \| listChecks`）、`tone`（`default \| subtle \| subtlest \| neutral \| info \| warning \| danger \| success`） |
| `stepGlyph` | `status`（支持 `$bind`，枚举：`pending \| in_progress \| inProgress \| completed`，复用宿主 14px 步骤圆点图形：空心环 / 旋转弧 / 实心绿勾） |
| `row` / `column` | `gap`（`none \| xs \| sm \| md`）、`justify`（`start \| between \| end`）、`align`（`start \| center \| stretch`）、`density`（`default \| compact \| header \| item \| toolbar`）、`grow`；`row` 额外支持 `wrap` 与整行可点击交互（`action`、`params`、`openSurface`） |
| `collapsible` | `header`（`PluginUiNode`）、`body`（`PluginUiNode`）、`variant`（`section \| composerDrawer`，分别对齐状态胶囊折叠分区与输入框上方圆角贴合抽屉）、`defaultOpen`（布尔）、`persistKey`（可选非空字符串，最长 128 字符；仅在 `session.capsule.section` 的会话级根节点记住本客户端的开合状态） |
| `list` | 静态 `items` 或动态 `each` + `template`（迭代作用域通过 `$item` 读取），支持 `direction`（`column \| row`）、`wrap`、`gap`（`none \| xs \| sm`）、`emptyText` |
| `table` | `columns`（静态或 `$i18n` 表头）、`rows`（二维字符串数组或 `$bind`） |
| `log` | `streamId`（流通道 ID 或 `$bind`）或静态 `lines`、`maxLines`（1..5000）、`presentation`（`card \| panel`，`panel` 用于侧栏/底栏无外框满高流式终端）、`running`（布尔或 `$bind`，展示运行中指示器） |
| `form` | `fields`（`id`、`title`、`type?: text \| number \| boolean`、`placeholder`、`defaultValue`）、`submitAction`、`submitTitle`、`submits?: "session-input"`、`textField` |
| `button` | `title`（字面量 / `$i18n` / `$bind`）、`action`、`tone`（`default \| primary \| destructive \| ghost`）、`size`（`xs \| sm`）、`icon`（安全枚举）、`active`（布尔或 `$bind`，高亮当前选中项并同步 `aria-pressed`）、`disabled`、`params`、`openSurface`、`submits: "session-input"`、`adds: "composer-context"` |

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
      slot: "workspace.sidePane.tab",
      scope: "session",
      title: "Processes",
      titleI18n: { "en-US": "Processes", "zh-CN": "进程" },
      actions: [
        { id: "selectProcess", title: "Select", access: "read", requires: [] },
        { id: "kill", title: "Stop", titleI18n: { "en-US": "Stop", "zh-CN": "停止" }, access: "write", requires: [], gesture: true },
      ],
      view: ui.column([
        ui.each(
          bind("processes", []),
          ui.row([
            ui.button(bind("$item.name"), "selectProcess", {
              tone: "ghost",
              active: bind("$item.selected", false),
              params: { id: bind("$item.id") },
            }),
            ui.button({ $i18n: { "en-US": "Stop", "zh-CN": "停止" } }, "kill", {
              tone: "destructive",
              params: { id: bind("$item.id") },
            }),
          ]),
        ),
        ui.log(bind("activeStreamId"), { maxLines: 2000 }),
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

> 提示：若需使用 `icon` 节点、`row.density`、`button.size` / `button.icon`、`text.elapsedSince` 或 `log.presentation: "panel"` 等进阶布局字段，可直接在 `.picode-plugin/plugin.json` 中声明，或对构造出的节点补充对应 JSON 字段后经 `validatePluginManifest` 校验。

## 会话模式插件与动态工具策略（`kind: "mode"` / `toolPolicy` / `reviewHold`）

插件可以在 `.picode-plugin/plugin.json` 中声明会话模式与按模式动态启停的只收紧工具策略，由宿主统一在 Composer 模式菜单中呈现并在双端（桌面 + 配对手机 Web）同步仲裁：

- **声明式模式（`kind: "mode"`）**：支持 `modeId`、`title`/`titleI18n`、`description`/`descriptionI18n`、`icon`、`exclusive`（默认 `true`）、`exclusiveGroup`（默认 `"session-mode"`）、可选 `slashCommand`（如 `"plan"`）与可选静态 `promptSection`。新建任务草稿勾选的插件模式会随 `createSession.config.activePluginMode` 在首轮前原子生效；零启用模式插件时不渲染额外入口。
- **动态工具策略（`kind: "toolPolicy"`）**：支持 `whenMode`（引用同插件内声明的 `modeId`，仅在该模式激活时生效）、`readOnly: true`（仅放行内置只读工具与 `tools` 白名单工具）、`denyShell` 与 `pathPatterns`；任意策略生效时宿主自动阻断 `codemode`、`node_repl`/`js` 与 `picode_subagent` 等嵌套入口，防止策略逃逸。
- **同包扩展模式同步与非阻塞审查挂起（`pi.gui`）**：
  - `gui.getActiveMode()` / `gui.onModeChange((active, modeId) => ...)` / `await gui.requestModeChange(modeId | null)`（插件只能请求切换自身模式或退出自身激活模式，禁止越权抢占他人模式）；
  - `gui.beginReviewHold(holdId, { modeId? })` / `gui.settleReviewHold(holdId)`：打开审阅面板期间保持当前回合为运行中，退出模式、点击全局 Stop 或撤销插件时宿主自动结算并恢复输入路由。

### 按插件控制工具，按当前分支恢复面板

可直接从 [branch-plan 示例目录](../apps/picode-cli/packages/bootstrap/test/fixtures/branch-plan) 安装。进入 Plan，首次请求只展示 `plan_submit`；用户点击批准后，扩展写入 `branchState.put("plan",1,{phase:"approved"},branch)`，退出模式，再以 `toolVisibility.set(["plan_progress"])` 更新**自己的**模型工具。这里没有执行授权，`clear()` 恢复默认，`set([])` 隐藏该包全部工具。装配没完成时会返回 `pending`。

用户切到没有计划的分支时，`branchState.onChange` 触发重读；`read("plan",[1])` 返回 `empty` 就发布空面板，不恢复审批。异步写带上读取的 `branch`，收到 `stale_branch` 时放弃并重读。`incompatible` 保留旧值，不盲写新版本；旧插件自定义条目可继续通过原 Pi 接口读取，需要迁移时只在当前分支显式写**自己的**新键，不改历史、不继承父会话的授权。

## 统一挂载点矩阵（4 类容器 × 31 个挂载点）

客户端使用 4 个通用容器承载全部标准挂载点；`< 768px` 窄屏与配对手机视口自动将侧栏与底栏面板映射为全屏可关闭抽屉 Sheet。

| 容器原语 | 允许渲染器 | 挂载点（`slot`） |
| --- | --- | --- |
| 面板容器（`PluginPaneHost`） | `native` / `page` | `app.mainView`、`workspace.sidePane.tab`、`workspace.bottomPane.tab`、`app.dialog`、`settings.tab` |
| 区块与卡片容器（`PluginSectionHost`） | `native` / `page` | `session.capsule.section`、`session.header`、`session.tool.renderer`（固定保留 `<ToolLayout>` 折叠摘要外壳，自定义视图只挂展开区）、`session.inline`、`session.interaction`、`session.composer.above`、`workspace.git.actions`、`workspace.files.actions`、`settings.section` |
| 轻量触发项与徽章（`PluginActionItems`） | 仅 `native` | `app.sidebar.nav`、`app.commandPalette`、`workspace.header.actions`、`workspace.menu`、`session.menu`、`session.row.badge`、`workspace.files.menu`、`session.capsule.badge`、`session.tool.actions`、`session.message.actions`、`session.selection.actions`、`session.composer.toolbar`、`session.composer.actionMenu`、`session.composer.modelMenu`、`session.composer.modelPopup`、`session.composer.footer` |
| 输入上下文源（`PluginMentionHost`） | 仅 `native` | `session.composer.contextProvider` |

### Composer 模型菜单动作

使用 `session.composer.modelPopup` 在聊天输入框的紧凑弹窗中添加选项，每条 native 动作占模型名称下方的一行。没有思考档位或 Fast 时也可打开。两个位置共用作用域、`frozenContext.modelMenu` 和下方的选模与确认规则。选中的配置型模型显示对勾。旧宿主可能不识别新槽位。

`session.composer.modelMenu` 的每条 `native` 贡献对应模型菜单中的一条动作。宿主用 `title`、`titleI18n` 和 `icon` 渲染文字和图标。为必填的 `view` 提供一个简单的原生节点即可。

- `scope: "workspace"` 可用于新建会话草稿和已有会话，始终按工作区派发，不传会话 ID。
- `scope: "session"` 仅在 Composer 已有会话时显示，派发给该会话。
- 设置 `targetSurfaceId` 可打开同一插件的 `native` 或 `page` 面板或对话框。省略该字段时，宿主调用 `actions[0].id`，没有声明动作时使用贡献 `id`。自定义逻辑由工作区 `runner` 或会话扩展通过 `gui.onCall` 注册的同名处理器实现。

动作成功时可返回 `{ "kind": "selectModel", "providerId": "my-provider", "modelId": "my-model" }`。PiCode 核对目标是否仍在当前输入框的可选模型目录中，再应用这次选择。输入框会显示新模型，下次发送使用该选择。其他返回数据仍由插件自用。

以下 `.picode-plugin/plugin.json` 在模型菜单中添加一个打开工作区对话框的动作。

```json
{
  "name": "example-model-notes",
  "version": "1.0.0",
  "contributions": {
    "schemaVersion": 1,
    "entries": [
      {
        "id": "open-model-notes",
        "kind": "ui",
        "version": 1,
        "slot": "session.composer.modelMenu",
        "scope": "workspace",
        "renderer": "native",
        "title": "Model notes",
        "titleI18n": { "zh-CN": "模型备注" },
        "icon": "lightbulb",
        "targetSurfaceId": "model-notes",
        "view": { "type": "text", "text": "Model notes" }
      },
      {
        "id": "model-notes",
        "kind": "ui",
        "version": 1,
        "slot": "app.dialog",
        "scope": "workspace",
        "renderer": "native",
        "title": "Model notes",
        "view": { "type": "text", "text": "Choose a model that fits the task." }
      }
    ]
  }
}
```

## 隔离页面（`renderer: "page"`）与 GUI Bridge

在任意**面板容器**或**区块/卡片容器**中设置 `"renderer": "page"` 并给出 `"page": { "entry": "ui/index.html" }`，即可挂载沙箱隔离 `iframe`（`sandbox="allow-scripts"`、不透明 `"null"` origin、严格 CSP 与每实例令牌）。

作者可将 [`@picode/plugin-sdk/page`](../apps/picode-cli/packages/plugin-sdk/README.md#隔离页浏览器入口) 打入页面，调用 `connectPage({ onEvent })` 代替手写握手。面板状态彼此独立；同插件在对应工作区/会话内共享有界日志，`reset` 时用新窗口替换旧内容。`supportsJobs` 仅表示页面桥支持作业帧，动作仍由 Host 鉴权。

[示例清单和页面](../apps/picode-cli/packages/plugin-sdk/examples/observation/)演示作者声明与查询；[示例 runner](../apps/picode-cli/packages/bootstrap/test/fixtures/session-history-sidebar/runner.mjs)演示订阅、ACK 与重新读取。观察状态需单独批准 `session.status.read`；历史读权不含忙闲。

| 当前页面 | `session.status.changed` / `session.history.changed` |
| --- | --- |
| 本地桌面 | 活会话真实挂载、相应读取已获权、生产者和 runner 均支持才可通知。 |
| 配对 Web | 同上；重连用新附件重读，不重发操作。 |
| SSH、冷会话、旧 Host | 不回退到本地会话或伪造通知；旧 Host 不支持能力查询。 |

用 `page.queryApi({ kind: "capability", id: "platform.copy-text", versions: [1] })` 检查当前页面：支持该接口且已获权的桌面仍返回 `gesture_required`，无剪贴板端口的配对 LAN Web 不会借用桌面剪贴板。点击时宿主另行复核。会话级页面按会话分别绑定，旧宿主不支持查询时不要试调写操作。

- **GUI Bridge 握手**：页面发送 `ready` 时带上 `guiBridge: true` 并随 `MessageChannel` 转移 `port2`；通过 `port1` 即可收发统一 `nativePlugin/gui` 帧：
  - 页面 → 宿主：`guiSubscribe`（可选 `surfaceId`、`sinceStateRevision`、`sinceStreamWatermark`）、`guiCall`（`requestId`、`method`、`params`）、`guiOpenSurface`（`surfaceId`、`params`）。
  - 宿主 → 页面：`guiState`（含快照与增量流 `streams`）、`guiStream`（增量日志分片）、`guiCallResult`（`requestId`、`result`）。
- **平台意图与宿主读取**：可按需声明 `app.client.read`、`platform.copy-text`、`platform.select-file`、`platform.open-workspace-file`、`platform.untrusted-html-preview` 等能力，经由独立受控端点执行。
- **受控不可信 HTML 预览帧（`platform.untrusted-html-preview`）**：
  - 需要在隔离页内嵌渲染不可信 HTML 原型的插件（如 `picode-ui-design`）须在 `kind: "ui"` 贡献中声明 `capabilities: ["platform.untrusted-html-preview"]`（工作区级授权），并可在 `page.previewBridge` 指定同表面目录下（`page.entry` 所在目录或其子目录）的白名单相对 `.js` 桥接资源（如 `"ui/bridge-script.asset.js"`）。
  - 宿主与客户端三处协同校验：只有已授权的页面实例才会收到 `untrusted-html-preview` scoped intent、`previewBridgeToken` 与 `guiPreviewConfig { available, bridgeScriptUrl? }`，且仅该实例的插件页 CSP 将 `frame-src`/`child-src` 精确收窄至宿主指派的**独立第三 HTTP Origin**（Desktop `127.0.0.1:0` 临时回环端口，配对手机复用配对网卡 LAN 端口）；外层插件页其余严格策略（无 `'unsafe-inline'`、`connect-src 'none'`）保持一字不放宽。
  - 页面通过 `guiBridge` 发送 `guiRegisterHtmlPreview { requestId, html }`（单份 ≤ 2 MiB，每实例 LRU 最多保留 4 份，生命周期随实例/代次/撤权清空）换取一次性 `previewToken` URL；`doc`（严格离线自包含预览：`sandbox allow-scripts allow-modals; default-src 'none'; script-src 'unsafe-inline' <previewOrigin> data: blob:; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; worker-src 'none'; frame-src 'none'; child-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`）与 `bridge.js`（携带 `Cross-Origin-Resource-Policy: cross-origin`）各自使用独立令牌且互不越权；失效的 `doc` 令牌返回极简 `/preview/gone.js` 零内联脚本页以向父帧发送 `plannotator-frame-gone` 自愈重注册。
  - **残余边界**：因外层插件页处于不透明 `"null"` origin，`frame-ancestors` 无法精准表达 `"null"` 祖先，预览响应不设 `frame-ancestors` / `X-Frame-Options`，由 256-bit 短生命周期令牌 + HTTP 头级 `sandbox`（无 `allow-same-origin`）+ 零网络出口兜底隔离。

## 工作区常驻能力原语（分层配置、受限文件写、后台模型补全与长时作业）

除会话模式外，插件平台为工作区级插件（如 `picode-memory`）提供四组通用宿主原语：

1. **分层配置读写（`plugin.config.read` / `plugin.config.write` + `pi.gui.readConfig()`）**：
   - 基于清单 `userConfig` Schema 读写「User 全局默认 + Workspace 项目覆盖」合并结果及逐键来源（`default | user | workspace`），始终剔除 `sensitive: true` 凭据字段；`plugin.config.write` 仅允许修改工作区覆盖层，严禁写 User 层或未声明键。
   - 既有 `plugin.settings.read/write` 仍严格绑定到插件私有 KV 存储（`settings-private/`），互不冲突。
   - 会话内同包 `piExtensions` 可直接调用 `await gui.readConfig()` 实时观测全局与项目设置变更，无需额外授权。
2. **路径前缀受限的工作区文件读写（`workspace.files.read` / `workspace.files.write`）**：
   - 清单 `capabilities` 支持 `{ "id": "workspace.files.write", "pathPrefixes": [".pi/memory"] }`（强制）及 `{ "id": "workspace.files.read", "pathPrefixes": [...] }`（可选）。规范化后的 `pathPrefixes` 进入安装审查与授权落盘，前缀扩大即自动要求重新审阅授权。
   - 宿主对每次操作强制做相对路径校验、拒绝 `..` / `.git` / 控制字符 / Windows 保留设备名、逐段 `lstat` 拒绝 symlink、单文件 ≤ 512 KiB / 单批 ≤ 2 MiB，并提供 `list`、`readBatch`（含 SHA-256 摘要）与原子乐观并发 `applyBatch`（`expectedSha256` / `expectedMissing`），同时经 `gui.withWorkspaceFileLock(...)` 与会话内扩展串行互斥。
   - 写盘后通过 `gui.invalidateWorkspace()` 或 `workspace.files.write` 触发工作区级轻量 `workspaceInvalidated` 通知（`guiBridge` 转发 `{ type: "guiWorkspaceInvalidated", revision }`，不泄露宿主路径）。
3. **受控后台模型补全与长时异步作业（`app.models.complete`、`execution: "job"`）**：
   - `workspace` 作用域贡献可混合声明只读 `app.models.read`；`app.models.complete`（`scope: "workspace", access: "write"`）复用宿主模型运行时执行单轮纯文本补全（供 runner 与 `pi.gui.completeModel()` 共用），强制 per-plugin per-workspace 并发 = 1、滑动速率上限、128 KiB prompt 上限、60s 超时、撤权/断连立即 `abort` 及不含正文的 `info` 审计日志。
   - 耗时超过 15s 同步 RPC 上限的动作可在 `actions[]` 声明 `"execution": "job"`，通过 `guiStartJob` / `guiGetJob` / `guiCancelJob` 与 `guiJobUpdated` 运行（90s runner 租约 + 5 分钟结算保留），支持桌面实时推送与配对手机断线重连恢复。
4. **多插件安全 System Prompt 合并**：
   - 尾端内置扩展 `picode-system-prompt-coalesce` 在所有 `piExtensions` 与模式之后收口 `event.systemPromptOptions.sections`，按确定性顺序合并多插件动态段落并折叠至头部单条 `system` 消息；没有任何动态段落时不强制折叠，保留原生缓存与段落 diff。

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
        "titleI18n": { "en-US": "Board", "zh-CN": "看板" },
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
- [自动化与会话操作契约](specs/picode-native-plugin-task-services.md) · [Host 共享偏好](specs/host-shared-preferences.md)
- [隔离页文件选择](specs/picode-native-plugin-page-select-file.md) · [受控打开文件](specs/picode-native-plugin-open-workspace-file.md) · [复制文本](specs/picode-native-plugin-page-copy-text.md)
- [已废弃：后台进程快照 (`local-ipc-v1`)](specs/picode-native-plugin-background-process-snapshot.md)


#### 首发引用：从旧会话 provider 迁移

安装 [context-tickets 示例](../apps/picode-cli/packages/plugin-sdk/examples/context-tickets/)，搜索 `@42`，展开标签查看 v2 的正文。可移除、切换工作区再回到草稿，只有发送时才交付。旧会话 provider 返回的 `payload` 不要复制到新接口：搜索只交付候选，显式声明 `contextReferenceVersion: 1`，给 `searchReferences` 和 `previewReference` 配普通只读 runner 动作。用户确认的预览失效时重选或移除，不静默换版本。

### 可恢复的会话执行

[评审 ZIP 示例](../apps/picode-cli/packages/plugin-sdk/examples/review-run/)使用工作区 runner。分别申请 `session.execution.create`、`bind`、`submit`、`read`、`cancel`；旧 `session.create`、`session.input` 不包含这些授权。插件只能使用自己创建或用户从会话菜单明确交付的引用。提交可能产生模型费用；不允许从裸会话 ID 恢复授权。

1. 在发起动作前保存 UUIDv7 尝试键。创建得到 `sessionRef`；提交前保存该引用、正文及这次提交的新键。输入最多 16 KiB。
2. 回执丢失，用原 `sessionRef + key` 做 `lookup`，不要在恢复时生成新键。幂等窗口 24 小时；同键异参是冲突，过期或证据不足须提示待核实，不能自动重发。
3. 通过 `get/changes/wait` 核对同一执行；游标 reset 后取新快照。单次 wait 最多 15 秒，超时不停止 Agent。仅 `resultRef` 能读取本次有界输出（16 KiB），不提供整段历史。只能取消仍可精确归属的执行；`cannot_cancel` 不应回退为“停止会话”。

在仓库根目录构建 CLI、Desktop/Web 后，运行 `pnpm exec tsx packages/desktop/scripts/native-plugin-context-e2e.mjs --public-apis` 会打包并真实安装示例，核对桌面提交、配对 Web 重连及 Host 重启。测试只使用本地模型和隔离配置。

### 可恢复的人工决定

工作区 runner 用独立的 `plugin.decisions.write` 登记、替代或撤回待审内容，用 `plugin.decisions.read` 查询引用或分页列出待审事项。请求带 `version: 1`；示例见 [review-run](../apps/picode-cli/packages/plugin-sdk/examples/review-run/runner.mjs)。登记时保存业务键、内容版本和返回的 `decisionRef`；替代时传原引用到 `replaces`。相同版本不同内容返回冲突，不改写旧稿。

用户在页面外层的「查看待审决定」中对展示的版本作答。插件不能代答或据此获得工具权限。以回执的 `receiptId` 在插件自己的业务状态中去重；重新打开页面只查询，不自动提交下一轮任务。

### 对象补全、私有版本与 Git 基线

先查询相应能力的版本 2，不支持时不要试调。工作区 runner 的 `app.models.complete` 新形状是 `{op:"completeObject",version:2,providerId,modelId,prompt,schema}`。根为封闭对象（properties、required、additionalProperties:false），允许嵌套对象、array/items 与 string、boolean、integer、number、null；不支持引用或其他关键字。schema ≤8 KiB、深度 5、64 个节点，每对象 ≤24 个属性，每数组最多 128 项，结果 ≤16 KiB，最多 4096 输出 token。仅使用供应方结构化模式，不用文本修复。无效 schema、模型不支持和无效对象分别为 invalid_schema、unsupported_model、invalid_output。文本与对象共用配额。

`plugin.settings.read({version:2})` 返回 values 与 revision；写入传 `{version:2,expectedRevision,set,clear}`。conflict 时不覆盖，不回传当前值，重新取版本后再决定。旧的不带版本读写保持原形状。第一次版本化访问会升级原文档；降级前停写、备份并显式导出旧标量格式，勿让旧 Host 覆盖新文档。`workspace.git.read({view:"head"})` 不收 ref，返回 branch/detached/unborn/unavailable；oid 是完整提交号，非工作树版本。

### 在发起操作的客户端定位资源

`navigation.open` 不授予读取权。页面还要声明并取得资源对应的读权：会话/消息用 `session.read`，文件用限定前缀的 `workspace.files.read`，diff 用 `workspace.git.read`。在按钮的点击回调中先查询路由，再申请引用：

```js
const api = await page.queryApi({ kind: "capability", id: "navigation.open", versions: [1] });
if (api.status !== "gesture_required") return;
const ref = await page.issueResource({ kind: "file", path: "docs/notes.txt" });
if (ref.kind === "reference") {
  await page.openResource({ resourceRef: ref.resourceRef, startLine: 2, endLine: 3 });
}
```

用户在宿主控件中确认后，**只有当前客户端**定位。文件显示重新验证过的快照，不启动系统程序。会话和消息锁定页面打开时的会话；diff 锁定文件、暂存状态和读到的版本。引用最多有效 5 分钟，换页、撤权、文件替换或内容变化后应重新选择，不能把旧引用当成路径。旧 Host、未配对 Web 和 SSH 没有本地替代路径。

要让用户选择快捷键，在已有 `app.commandPalette` 贡献中显式声明稳定的 `commandId`，例如 `locate-message`。用户在快捷键设置中分配按键前没有默认绑定；旧 `shortcut` 只是提示。键盘和命令面板走同一动作：禁用、卸载、错误会话、输入法组合或不适当的焦点都不能触发另一个目标。相同可信来源的升级保留绑定，另一来源的同名包不继承。没有物理键盘可直接使用命令面板。

### 工作区动作与观察：从哪里开始，何时停止

| 目的 | 最小声明及调用 | 重试与失效 |
| --- | --- | --- |
| 手动运行已有自动化 | 分别授权 `workspace.automations.read` 和 `workspace.automations.runNow`。从当前工作区列表选择任务，`page.issueResource({kind:"automation",automationId})`，在用户点击时用 `page.openResource({resourceRef,actionKey})` 请求确认。 | 提交前保存 UUIDv7 动作键；断线后为原任务重新取得引用，用 `page.lookupAutomation({resourceRef,actionKey})` **只查不跑**。`accepted` 和 `runRef` 表示已接纳，不是执行完成。同键改目标冲突；过期或不能核实绝不自动换键重跑。 |
| 查看 Git 基线 | 查询 `workspace.git.read` 版本 2 后发送 `{view:"head"}`。不传目录、ref、命令或范围。 | 区分分支、游离 HEAD、未出生分支和不可用；非仓库不伪造提交。旧 Host 仅使用已经协商的旧读法。 |
| 观察可读文件 | 在贡献中订阅 `workspace.files.changed`，为 `workspace.files.read` 声明并取得非空 `pathPrefixes`。事件查询返回 `available` 后，runner 才以 `{op:"changes"}` 开始，并把返回的 `cursor` 原样交给下一次读取。 | 只返回授权前缀内的相对路径。跨边界移动只显示可见的一端；中断、溢出或旧游标收到 `reset` 时重新读取。`{op:"changes",close:true}` 主动释放；换代或撤权不能交付积压结果。旧 `workspace.changed` 仍不提供路径。 |
| 不打开面板也可建立索引 | 在一个工作区 runner 贡献中写 `activateOnWorkspace:"index"`，声明同名非手势、非作业动作。它只可申请工作区文件/Git 读权及插件私有存储读写权。 | 桌面打开工作区并准备好后，每插件每个启用代次最多尝试一次；刷新或配对重连不是新启动。动作限 10 秒，可取消。未声明不启动，失败不在后台重试；检查点写入原有私有存储。 |

[完整可安装示例 review-run](../apps/picode-cli/packages/plugin-sdk/examples/review-run/) 在同一包中演示这四种能力：页面的 **Locate docs/notes.txt, lines 2–3**、自动化选择、Git HEAD 与文件观察，以及 [无需打开面板的索引入口](../apps/picode-cli/packages/plugin-sdk/examples/review-run/index.mjs)。在已构建本地 CLI、Desktop 和 Web 后，用 `pnpm exec tsx packages/desktop/scripts/native-plugin-context-e2e.mjs --public-apis` 会从这些源文件打包、安装、配对并验收，不需要真实模型凭据。任何查询返回未支持或未授权时，禁用相应动作，不以试运行代替查询。手动运行回执在已有的 `v2/tasks-index.sqlite` 内，与运行认领同事务写入；要撤回支持，先停写并备份原库，不删除既有运行。
