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

- **面板容器**（`app.mainView`、`workspace.sidePane.tab`、`workspace.bottomPane.tab`、`app.dialog`、`settings.tab`）与**区块/卡片容器**（`session.capsule.section`、`session.header`、`session.tool.renderer`、`session.inline`、`session.interaction`、`session.composer.above`、`workspace.git.actions`、`workspace.files.actions`、`settings.section`）：同时支持动态 `native` 视图（含 `$bind` 数据绑定与流式 `log` 原语）与包内隔离 `page`（`renderer: "page"`）。
- **轻量触发项 / 徽章**（`app.sidebar.nav`、`app.commandPalette`、`workspace.header.actions`、`workspace.menu`、`session.menu`、`session.row.badge`、`workspace.files.menu`、`session.capsule.badge`、`session.tool.actions`、`session.message.actions`、`session.selection.actions`、`session.composer.toolbar`、`session.composer.actionMenu`、`session.composer.modelMenu`、`session.composer.modelPopup`、`session.composer.footer`）与 **@ 上下文源**（`session.composer.contextProvider`）：仅允许 `native` 渲染器。
- 已移除 `backgroundProcessSnapshot`、`local-ipc-v1`、`process.stop`、`process.output`。

### Composer 模型菜单动作

使用 `session.composer.modelPopup` 在聊天输入框的紧凑弹窗中添加选项，每条 native 动作占模型名称下方的一行。没有思考档位或 Fast 时也可打开。两个位置共用作用域、`frozenContext.modelMenu` 和下方的选模与确认规则。选中的配置型模型显示对勾。旧宿主可能不识别新槽位。

例如将 Orchestrator 的 `open-orchestrator-config` 移至紧凑弹窗，只需在插件清单的这一条贡献中修改 `slot`。

```diff
- "slot": "session.composer.modelMenu",
+ "slot": "session.composer.modelPopup",
```

保留 `targetSurfaceId: "orchestrator-config"`、`confirmActionId: "confirm-orchestrator"`、`configuredModel` 和原有对话框。确认表单后选中虚拟模型，切回普通模型后对勾消失。仅打开或取消表单不会切换模型。

`session.composer.modelMenu` 使用 `native` 声明轻量动作。宿主根据 `title`、`titleI18n` 和 `icon` 渲染菜单项，声明中仍须提供 `view`。`workspace` 动作在草稿和已有会话中均可用，派发时不传会话 ID。`session` 动作仅在 Composer 已有会话时显示，并派发给该会话。

用 `targetSurfaceId` 打开同一插件的面板或对话框。省略该字段时，工作区 `runner` 或会话扩展的 `gui.onCall` 处理 `actions[0].id` 对应的方法，没有声明动作时使用贡献 `id`。参见[清单示例](../../../../docs/picode-native-plugin-capabilities.md#composer-模型菜单动作)。

动作成功时可返回 `PluginUiModelMenuSelection`，例如 `{ kind: "selectModel", providerId: "my-provider", modelId: "my-model" }`。宿主校验当前目录并沿用输入框的选模流程。

## 调用内交互 v1

`toolInteraction` 的字段、答复、草稿/正式图片引用及结果校验器可从 `@picode/plugin-sdk/tool-interaction` 导入。目录支持不是调用授权：旧 Host、无活动目标、SSH 工作区和未获批页面不能提交。答题页绑定同包 `session.interaction` 页面贡献的 **id**，不是插件名或可从任意表面打开的 URL。

```js
import { connectPage, PLUGIN_TOOL_INTERACTION_RESPOND, PLUGIN_TOOL_INTERACTION_IMAGES } from "@picode/plugin-sdk/page";
const page = await connectPage();
const ask = await page.queryApi({kind: "capability", id: PLUGIN_TOOL_INTERACTION_RESPOND, versions: [1]});
const images = await page.queryApi({kind: "capability", id: PLUGIN_TOOL_INTERACTION_IMAGES, versions: [1]});
// 不支持、没有活动目标或未获批时，保持不可用；不要用 page.call 试探或手工分片传图。
```

这是两项独立的会话能力。普通 GUI 自定义动作不能把其中任何一个声明为自己的执行权限。参见[可安装的取证示例](examples/field-evidence/README.md)：原生 `entry + tool` 入口发一次 interaction 帧并等待 answer；另一种来源用 `registeredTool` 绑定同包已注册工具，二者互斥。

```js
// 同包 Pi 工具 execute(id, params, signal, update, ctx) 内；目录和后台回调没有此句柄。
import { getToolInteraction, interactionToolResult } from "@picode/plugin-sdk/tool-interaction";
// execute(id, args, signal, update, ctx) 中，原工具不需要用户作答时照常执行。
if (!args.needsEvidence) return normalNonInteractiveResult();
const handle = getToolInteraction(ctx);
if (!handle) throw new Error("No active answer page");
const answer=await handle.request({version:1,title:"Review",fields:[{id:"proof",label:"Evidence",accepts:["text","image"]}]});
return interactionToolResult({type:"result",text:answer.status==="cancelled"?"Cancelled":"Review received"});
```

旧 `ask/status v2` 不识别新帧；不要给旧包增加必需权限或同时打开两个问卷。新页面使用 `interaction.read/setField/focusImage/review`，不自行确认。图片由宿主按字段采集、解码并复核（静态 PNG/JPEG/WebP、每调用最多 8 张、每张 20 MiB、总量 64 MiB、单边最多 8192 且不超过 1600 万像素）。仅在经过验证的实际模型路线能按序保留原工具调用时可用；文本模型、未知路线、当前 OpenAI 两条编码路线不可用。用户可明确移除图片后按字段规则作答，或取消；不会自动换模型或补一次请求。`gesture_required` 表示等待用户在宿主控件上操作，不是页面可自行确认。

## 隔离页浏览器入口

将 `@picode/plugin-sdk/page` 随页面脚本一起打包。每个隔离文档连接一次，不传插件、工作区或会话身份：

```ts
import { connectPage } from "@picode/plugin-sdk/page";

const page = await connectPage({
  onEvent(event) {
    if (event.type === "state") renderState(event.value);
    if (event.type === "stream") renderLog(event.streamId, event.text, event.reset);
  },
});
// 示例中的 refresh 是本插件已声明的动作名。
const result = await page.call("refresh");
```

`state` 属于当前面板；`stream` 属于同插件的工作区/会话流作用域，`reset: true` 表示替换而不是追加。外观变化用 `appearance` 事件；后台作业用 `startJob/getJob/cancelJob`。旧桥未声明支持作业时，调用报 `unsupported`，不会试跑。作业支持不等于动作获权。单次请求超时的错误码为 `request_timeout`，**不代表操作未执行**。离开页面自动释放，也可显式 `dispose()` 或传入 `AbortSignal`；重开时重新获取快照，不重发旧动作。

### 查询当前页面能否使用一个接口

```ts
const copy = await page.queryApi({ kind: "capability", id: "platform.copy-text", versions: [1] });
if (copy.status === "gesture_required") showCopyButton(); // 点击时仍由宿主复核，不在这里复制
```

每次只查本贡献声明的一个能力或事件，不能传 `sessionId`。旧页面桥或旧 CLI 回 `unsupported_host`；当前客户端没有对应端口时为 `unsupported_route`；传输不确定时为 `unknown`。三个结果都不是授权。

### 在会话表面观察忙闲或历史

[可运行的声明](examples/observation/manifest.mjs)使用 `definePluginGui`；[示例页面](examples/observation/page.mjs)直接使用编译后的浏览器入口。运行 `pnpm --dir apps/picode-cli/packages/plugin-sdk build` 后可在仓库根执行 `node apps/picode-cli/packages/plugin-sdk/examples/observation/manifest.mjs`。需要接收事件的 runner 见[可安装的测试夹具](../bootstrap/test/fixtures/session-history-sidebar/runner.mjs)。

| 路由 | 读取与失效 |
| --- | --- |
| 本地桌面 | 挂载活会话、声明事件、单独批准对应读权、端口已装配且 runner 握手后才可用。 |
| 配对 Web → 同一桌面 Host | 原规则不变；重连重新挂载，再读取当前值，不补播离线通知。 |
| 冷会话 / SSH / 旧 Host | 冷会话无观察；SSH 不回退本地；旧 Host 不支持查询，不试运行。 |

`session.status.read` 接受 `{}`、返回 `{state:"busy"|"idle"}`，与 `session.read` 独立授权。声明 `session.status.changed` 后，runner 在 ready 中通告 `sessionStatusEvents: true`；`hostSessionStatusEvent` 仅含修订号。原路 ACK 后可用同一租约 ID 的 `statusLeaseId` 对本次通知做一次状态重读，或由页面调用本贡献已声明的只读动作。历史使用独立的 `sessionHistoryEvents`、`historyLeaseId` 和历史读权。两者都不是执行回执。

## 校验

```ts
import { validatePluginManifest } from "@picode/plugin-sdk";

const { contributions, piExtensions, toolLabels, issues } = validatePluginManifest(manifest);
```


### 迁移现有会话 @ 提及

可安装的 [context-tickets](examples/context-tickets/) 同时给出了会话与工作区清单。将旧的一步 `search → payload` 改为只读 `searchReferences → {items}`（不带正文），再用 `previewReference({id,version?})` 返回可预览的固定版本。草稿首发只列工作区贡献；不要自行追加文字或触发发送。未迁移的旧会话项仍走原路径。

- [可恢复评审示例](./examples/review-run/)：把 ui/page.mjs 与 `@picode/plugin-sdk/page` 打包为同目录 page.js 后，将清单、页面和 runner 一起压成 ZIP。提交之前保存键，断线只查询原键；示例不会在页面打开时发起评审。

示例包还包含独立的 `index.mjs`（工作区激活）和 `ui/message.html`（只定位原会话消息）。使用仓库的 [打包与安装入口](../bootstrap/test/stage-public-api-zip.mjs) 可生成与验收相同的 ZIP，不要遗漏这两个文件。动作回执、用户绑定命令、前缀观察和旧 Host 行为见[中文版](../../../../docs/picode-native-plugin-capabilities.md) / [English](../../../../docs/picode-native-plugin-capabilities.en.md)。
