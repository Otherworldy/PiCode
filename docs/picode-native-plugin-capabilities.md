# PiCode 原生插件能力

PiCode 原生插件通过 **PiCode Host API** 使用宿主能力，不依赖 Pi SDK 或 MCP。`mcpServers` 可以和原生能力出现在同一个插件里，但只声明普通 MCP 工具、资源或 MCP Apps。宿主不会通过 MCP 调用、握手或回退到原生能力。

使用本机 Electron 安装 ZIP 并授权后，配对 Web 可通过同一窗口 Host 打开样包的面板、胶囊、项目行、设置区块和独立页。两端可保存插件 User 配置与白名单宿主偏好。开发时以 SDK 目录的可用性和宿主对当前绑定的授权为准。[双渲染器 ZIP 验收](../openspec/changes/add-native-plugin-platform/dual-renderer-zip-acceptance.md)

## 清单

在 `.picode-plugin/plugin.json` 中声明 `contributions`：

```json
{
  "name": "example-status",
  "version": "1.0.0",
  "contributions": {
    "schemaVersion": 1,
    "entries": [
      {
        "id": "report-progress",
        "kind": "status",
        "version": 2,
        "entry": "src/status.mjs",
        "tool": {
          "name": "report_progress",
          "description": "Report progress on the current operation",
          "inputSchema": { "type": "object", "properties": {} }
        }
      }
    ]
  }
}
```

- `ask` v2 和 `status` v2 共用同一套可执行贡献契约。工具名称、描述和参数由清单声明；入口为插件根内的相对 `.mjs`，不得写 `server`。
- `skill` 和 `toolPolicy` 是声明式能力，由 Host 加载或求值，不需要运行插件代码。
- `command` 也是声明式能力：启用、已授予 `command` 且安装摘要一致时，Host 才把 `contributions.entries` 里的条目写成命令文件交给既有命令目录，撤销后下一次发现即不再登记。顶层 `manifest.commands` 与 `commands/` 目录不变，`prompt` kind 未接入。见 [声明式命令贡献](specs/picode-native-plugin-command-contribution.md)。
- 旧 `ask`/`status` v1 和 `backgroundWork` v1 不再通过 MCP 执行。迁移时应把原生调用移到 `.mjs` Host API 入口；普通 MCP 声明可以保留。未实现的 `backgroundWork`、`turnSignal`、`review` 等不提供占位能力。

## 执行协议

工具调用通过独立子进程的 stdin/stdout 交换一行一个 JSON 对象。入口导出 `main()`，并在本次调用结束后才完成；普通 Node 直接启动入口时，应执行同一个 `main()`。stdout 只能写协议帧，诊断写 stderr。

| 方向            | 消息                                                                                             |
| --------------- | ------------------------------------------------------------------------------------------------ |
| Host → 插件     | `{ "type": "invoke", "version": 1, "args": {} }`                                                 |
| `ask` → Host    | `{ "type": "ask", "questions": [...] }`，每次调用最多一次                                        |
| Host → `ask`    | `{ "type": "answer", "result": { "answers": ... } }`，取消时 `result` 为 `{ "cancelled": true }` |
| `status` → Host | `{ "type": "status", "key": "step", "text": "Checking" }`                                        |
| `status` → Host | `{ "type": "progress", "id": "items", "label": "Checking", "current": 1, "total": 3 }`           |
| 插件 → Host     | `{ "type": "result", "text": "Done" }` 或 `{ "type": "error", "message": "Failed" }`             |

问卷等待用户期间不受工具阶段超时限制。状态和进度按调用隔离，由 Host 限流并在调用结束、撤销或会话结束时清理。插件只能发送其贡献 `kind` 对应的能力帧。

## 安装与授权

安装、启用和授权分别操作，界面上也分开呈现：安装结果、启用状态、逐项授权状态和当前运行可用性各占一行，互不代指。

1. 安装或导入插件时，Host 先预览包声明的宿主权限（含按 ID、版本、作用域列出的原生 UI 能力）。确认框只安装，授权在其后单独提交；「仅安装」不创建任何授权。
2. 打开插件详情，逐项批准或撤销。kind 级能力（`ask`、`status` 等）与 UI 能力 ID（`session.read` 等）分两组展示，每条都有独立的授权按钮。
3. 授权绑定到经核验的安装摘要、安装实例和当前目标工作区。同一 Host 上多个工作区的批准各自保留、互不覆盖；`app` 作用域的能力属于整个 Host，任一处批准即在其他工作区生效。内容变化或同内容重装（即使发生在同一毫秒）会让受影响能力变为「需要重新确认」；撤销只清掉当前目标，不影响其他工作区。
4. 原生 UI 能力的授权只能在本机 Desktop 上提交：手机远控、远端 workspace 和独立 Web Host 明确显示不支持，旧的能力授权与安装管理保持原样。
5. 详情与安装审查分别显示授权和运行可用性。`settings.section.view`、`settings.section.run`、`app.settings.read`、`app.settings.write` 已在本机 Electron Host 接入，配对 Web 可复用本机 Host 授权。键与生效时机见[Host 共享偏好](specs/host-shared-preferences.md)。

授权不是 OS 沙箱。只有实现原生工具适配的 Agent 才能提供对应工具，不支持时不回退 MCP。

## 本地工作区读取

项目目录的 `project.row` 原生区块可以声明 `projects.read`，在已打开的本地工作区项目行运行。空选择器返回目录修订号和有界项目引用。区块可订阅 `projects.changed` 以接收只含修订号的目录变更，也可声明 `projects.list` 读取指定修订号的一页，runner 传入 `{ revision, offset, limit? }`。见 [项目目录读取契约](specs/project-catalog-plugin-read.md) 与 [变更订阅](specs/project-catalog-plugin-changes.md)。

原生区块的 `scope` 为 `workspace`，`renderer` 为 `native`。使用文件树槽位 `workspace.files.actions` 或 Git 面板槽位 `workspace.git.actions`。区块声明 `workspace.section.view`；可运行的区块还声明 `runner`、`workspace.section.run` 和对应的读取权限。动作设置 `access: "write"`、`gesture: true`，并在 `requires` 同时列出 `workspace.section.run` 和 `workspace.files.read` 或 `workspace.git.read`。展开区块只展示声明视图，读取发生在用户触发的 runner 动作里。

文件读取支持有界目录列表、搜索、游标续页和分段文本。Git 读取提供有界状态和工作区相对路径的单文件补丁。先在桌面切换到目标工作区，再为它授权。配对 Web 可使用同一 Host 的授权。[文件读取契约](specs/picode-native-plugin-workspace-files.md) · [Git 读取契约](specs/picode-native-plugin-git-read.md)

文件和 Git 区块可声明 `workspace.changed`。已授权动作启动支持该事件的 runner 后，Host 发送只含修订号的失效通知。插件按需通过下一次已授权动作重读有界视图。[监听契约](specs/picode-native-plugin-workspace-changes.md)

待办和自动化使用 `workspace.todos.actions` 和 `workspace.automations.actions`，读取动作分别要求 `workspace.todos.read` 和 `workspace.automations.read`。两项权限独立，投影只包含公开列表与运行状态。在待办区块里可另外声明直接写动作：`access: "write"`、`gesture: true`，`requires` 恰为 `workspace.section.run` 与 `workspace.todos.complete`，提交动作所在表单声明 `todoId` 字段，只完成这一条显式待办（不经 runner，也不接受其它字段）。[读取与完成契约](specs/picode-native-plugin-task-services.md)

会话行区块（`session.row`、`scope: "workspace"`）是这条规则的一个例外：它挂在当前选中的那条会话上，因此可以声明
会话作用域的能力（`session.rename`、`session.unread`、`session.pin`、`session.archive`、`session.deleteArchived`）。归档删除还需通过表单提交 `confirmDelete: true`；未归档或已恢复的会话不会被删除。动作要求 `access: "write"`、`gesture: true`，
且 `requires` 恰好只有这一项会话能力。载荷只提交表单声明的 `title`、`unread`／`expectedUnreadAt`、`pinned` 或 `archived`，
没有会话、工作区或附件目标。CLI 只在该行打开时冻结了会话目标、且该会话的 owner 租约仍是打开时的那个时才签发
会话作用域写绑定（绑定挂在这条贡献的声明上，不从附件授权推导），再发一次私有写帧；动作回执是 `{ status }`
有界回执（`ok` / `stale` / `unknown`，不含重放标记），写入不重试。[直接写契约](specs/picode-native-plugin-task-services.md#会话行单会话写接线私有-stdio-写帧-nativepluginwritesessionmetadata)

这四项写入已通过 Electron 与配对 Web 验收。归档后可在选中的归档行提交 `archived: false` 以恢复会话。

待办区块声明 `workspace.todos.changed`，搭配 `workspace.todos.read`。自动化区块声明 `workspace.automations.changed`，搭配 `workspace.automations.read`。授权动作启动 runner 后，当前窗口 Host 向桌面与配对 Web 发送对应领域的修订通知，插件自行重读有界列表。[事件接线](specs/picode-native-plugin-task-services.md#事件与传输cli-接线已交付)

## 会话面板

会话面板使用槽位 `session.panel`、`scope: "session"`、`renderer: "native"`。`session.panel.view` 只授权展示声明的静态视图，不读取会话内容、不执行动作。声明 `runner` 的贡献另需 `session.panel.run`：真实点击或表单提交时以当前 OS 用户运行包内 Node 入口，不是 OS 沙箱，也不附带会话内容或其它宿主数据访问。动作声明 `access: "write"`、`gesture: true`，`requires` 以 `session.panel.run` 起头；需要历史的动作可再加 `session.read`，读取按该动作自己的绑定签发。同一 `commandId` 永不重跑，传输层不自动重放写操作。

按钮或表单可声明 `submits: "session-input"`，把用户手势提交成一次会话输入而不是执行 runner：客户端只把这次手势按面板实例句柄转发给 Host，由 Host 取声明字段归一后的文本（按钮取固定 `text`）向冻结的会话发送与 PiCode 原输入相同的 `sendText`，走同一排队／引导规则；来源标记也由 Host 从实例句柄派生。暂挂队列确认态返回 `native_panel_input_confirmation_required`；换代、切换会话、断线或未授权返回稳定错误码且不重试、不改投其它会话。没有活会话时只有同时被会话元数据与 Pi JSONL 路径证明归属的已存会话能拿到静态快照（无执行句柄）。见 [Host API 规范](specs/picode-native-plugin-host-api.md)。

## 会话页头与输入工具栏

会话页头 `session.header` 与输入工具栏 `session.composer.toolbar` 已在目录标为可用。点击入口在本端打开浮层，使用 `session.panel.view` 展示快照，使用 `session.panel.run` 执行该贡献已获准的动作。读取会话内容和提交会话输入各需独立授权。见 [会话页头与输入工具栏](specs/picode-native-plugin-session-header-composer.md)。

## 会话消息操作栏

会话消息操作栏使用 `session.message.actions`，挂在真实会话消息的既有操作行里（用户消息行与助手正文行），桌面沿用行 hover／focus 揭示，无 hover 的窄屏常显。打开时客户端把手势那一刻的消息身份冻结进本次目标，Host 用自己派生的（会话，工作区，消息）重新证明这条消息属于同一会话；证明不了就拒绝，不降级成"不限消息"。插件侧没有该身份的入口：清单、视图、动作与 `hostRead` 载荷都拿不到也改不了它。

这个扩展点**只接受静态贡献**。声明 `runner` 的条目不会列出或打开。展示使用 `session.panel.view`，不会扩大读授权。静态入口已通过 Electron 与配对 Web 验收。见 [会话消息操作栏](specs/picode-native-plugin-session-message-actions.md)。

## 工具附页

工具附页使用 `session.tool.detail`，挂在真实工具行的共享摘要行尾。打开时客户端冻结手势那一刻的（消息身份，工具调用身份）两个选择器，Host 先复用消息操作栏的归属证明确认消息属于同一会话，再按工具内容读的同一份可见投影确认这次调用属于该消息；证明不了就拒绝，不降级成“不限工具”。插件侧没有这两个身份的入口，且工具附页**不交付**工具参数或结果：需要内容的插件另行获得 `session.tools.input` / `session.tools.result`。

这个扩展点当前也只接受静态贡献：声明 `runner` 的条目不会列出或打开。目录声明仍为 `supported: false`，真实 Electron 与配对 Web 的 ZIP 验收完成后才能翻成可用。见 [工具附页规范](specs/picode-native-plugin-session-tool-detail.md)。

## 已安装插件详情

已安装插件详情使用 `plugins.detail`、`scope: "workspace"`、`renderer: "native"`。它挂在「设置 → 插件 → 已安装」的详情抽屉里，目标只有一个：当前这条已安装插件。列举与打开都要带 `installedPluginId`，打开时贡献的插件 ID 必须等于它，因此抽屉不会渲染另一个已安装插件的区块；`list`、`open`、`invokeSection`、`close` 与资源读取都不接受该字段。

展示沿用 `workspace.section.view`。声明 `runner` 的动作要求 `access: "write"`、`gesture: true`，且 `requires` 恰为 `["workspace.section.run"]`。详情 runner 不会获得读取被查看插件信息的接口。原生区块已在 Electron 与配对 Web 验收。见 [插件详情规约](specs/picode-native-plugin-plugins-detail.md)。

## 会话内容读取

会话面板可以按六个**彼此独立**的读授权读取内容部件，ID 就是操作名，不存在 `grants` 数组或
一次覆盖多项的授权：

| 读授权 ID                      | 读取                     | 返回                                   |
| ------------------------------ | ------------------------ | -------------------------------------- |
| `session.attachments.metadata` | 一条消息的附件元数据     | 文件名、MIME、大小、不透明附件引用     |
| `session.attachments.preview`  | 附件预览分片             | 有界 base64 分片                       |
| `session.attachments.bytes`    | 附件原始字节分片         | 有界 base64 分片                       |
| `session.tools.metadata`       | 一条消息的工具调用元数据 | 工具名、状态、结果是否可用、不透明引用 |
| `session.tools.input`          | 工具参数                 | 结构化参数；超限时只有有界前缀         |
| `session.tools.result`         | 工具结果                 | 文本结果；超限时截断并标记             |

声明方式：在上述 `session.panel` 贡献的 `capabilities` 里列出要用的读授权，动作的 `requires`
以 `session.panel.run` 起头，再追加 `session.read` 与**这次动作真正要读**的内容能力。动作仍是
`access: "write"`、`gesture: true`。`session.read` 不隐含任何一项内容读授权，只授予其中一项
也不会让需要其它项的动作变得可触发。

可见范围与限额由 Host 持有：只投影活跃分支上可见消息的附件与工具部件，不含消息正文、工具
`details` 或资产路径；消息 ID 与 `session.read` 发布的一致，附件与工具引用是 Host 签发的不透明
绑定引用，回退分支后旧引用按 `content_reference_not_bound` 拒绝。每条消息最多列出 32 个附件，
每次分片 1..512 KiB，图像／PDF 预览与普通字节各受 20 MiB／30 MiB 上限约束（超限时元数据只给
`exceedsReadLimit`），工具参数超过 8000 字符、工具结果超过 16000 字符时截断，选择器不超过
512 字符。结果只放行 `metadata.pluginPrivate[本插件]`。

六个读授权均已在公开目录启用，安装审查逐项显示。契约、错误码与验收场景见
[会话内容读取派发](specs/picode-native-plugin-content-read.md)，打包与线协议证据见
[会话内容读取分权夹具](../openspec/changes/add-native-plugin-platform/fixtures/native-session-content/README.md)。

## 包内隔离页面

在 `.picode-plugin/plugin.json` 的 `contributions.entries` 中加入页面贡献：

```json
{
  "id": "about",
  "kind": "ui",
  "version": 1,
  "slot": "app.page",
  "scope": "app",
  "renderer": "page",
  "title": "About this plugin",
  "page": { "entry": "ui/index.html" },
  "capabilities": ["app.client.read"]
}
```

将 `ui/index.html` 和它引用的资源一同打进 ZIP。用相对 URL 加载包内文件，不用内联脚本、外部 CDN 或 `fetch`。例如页面可引用 `<script type="module" src="./page.js"></script>`，然后在 `ui/page.js` 中实现关闭按钮：

```js
const [, , , encodedInstanceId, channel] = location.pathname.split("/");
const instanceId = decodeURIComponent(encodedInstanceId);
const send = (type) =>
  parent.postMessage(
    { protocol: "picode-native-plugin-page", version: 1, instanceId, channel, type },
    "*",
  );

document.querySelector("#close").addEventListener("click", () => send("close"));
send("ready");
```

宿主校验发送帧、实例与令牌。不要记录、持久化或外发令牌。授权后，从本机工作区的「插件页面」打开。支持 Electron 和配对 LAN Web。

独立页可单独申请工作区级 `platform.select-file`。发送 `selectFileRequest` 时转交一个 `MessagePort`。用户在宿主界面确认后，Electron 打开工作区文件选择器，配对 Web 打开客户端设备的文件选择器。回执从请求自己的端口返回，包含来源、展示名和受管引用。独立 Web 目前没有该入口。见 [选择文件协议](specs/picode-native-plugin-page-select-file.md)。

在 Electron 本机工作区，同一独立页可用单独授予的 `platform.open-workspace-file` 打开刚取得的工作区文件引用。发送 `openWorkspaceFileRequest` 时只带关联号与 `referenceId`，并转交专用 `MessagePort`；宿主显示选中文件名并要求真实确认。配对 Web 返回 `workspace-host-requires-desktop-client`。见 [受控打开协议](specs/picode-native-plugin-open-workspace-file.md)。

独立页可申请应用级 `platform.copy-text`，并通过专用 `MessagePort` 请求复制有界纯文本。PiCode 展示预览并在用户确认时复核授权。Electron 支持写入系统剪贴板，配对 LAN HTTP Web 返回平台不可用。见 [复制文本协议](specs/picode-native-plugin-page-copy-text.md)。

实现与验收规则见 [Host API 规范](specs/picode-native-plugin-host-api.md) 与 [原生插件能力规范](specs/picode-native-plugin-capabilities.md)。
