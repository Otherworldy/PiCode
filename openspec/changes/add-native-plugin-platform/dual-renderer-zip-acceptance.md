# 无 MCP 双渲染器 ZIP 打包验收

本记录覆盖 OpenSpec `add-native-plugin-platform` 5.1 的无 MCP 双渲染器 ZIP 打包、安装检查和已完成的产品场景。

夹具与完整选择器见 [fixtures/native-dual-renderer-zip](fixtures/native-dual-renderer-zip/README.md)。

## 样包

`native-dual-renderer-probe@picode-local` v1.1.0，单个 ZIP，声明：

- `app.page`：隔离页，`app.client.read`、`app.settings.read`、`app.settings.changed`；
- `session.panel`：原生面板，静态视图加 `record`、`read-history` 动作，执行授权 `session.panel.run`，历史读取 `session.read`；
- `session.capsule.entry`（`capsule-entry`）+ `session.capsule.body`（`capsule-body`）：胶囊入口用 `bodyContributionId` 显式指向正文，两条贡献 ID 不同；入口只声明 `session.panel.view`，正文另加 `session.panel.run` 与一个 `record` 动作；
- `project.row`：原生项目行，`workspace.section.view`、`workspace.section.run`、`projects.read`；
- `settings.section`：原生设置区块，`settings.section.view`、`settings.section.run`、`app.settings.read`、`app.settings.write`，表单提交与 `app.settings.changed` 订阅；
- `userConfig`：普通字段 `region`、敏感字段 `token`。

清单没有 `mcpServers`，包内没有 `.mcp.json`。公开目录启用胶囊入口和正文，两端均按声明的绑定挂载正文。

## 复现

```bash
node openspec/changes/add-native-plugin-platform/fixtures/native-dual-renderer-zip/build.mjs
pnpm exec tsx openspec/changes/add-native-plugin-platform/fixtures/native-dual-renderer-zip/verify.mjs
```

`verify.mjs` 使用真实 `reviewPluginInstallTree` 做安装前置、真实 `installLocalPlugin` 安装到隔离 storage，并逐文件比较 staging 与安装树。

## 本机结果

```text
ZIP:           D:/tmp/picode-native-acceptance/dual-renderer/native-dual-renderer-probe-1.1.0.zip
ZIP SHA-256:   865892e8a964beafbc4efa9c5bf17034dcbc2ff5b3cf9f2f18404b6585bf68e2
安装目录:      D:/tmp/picode-native-acceptance/dual-renderer/storage/cache/picode-local/native-dual-renderer-probe/1.1.0
安装摘要:      1dc7b7318c970830b16320a8ca96daebf23f24d31d257d72e0c711caaef2700b
条目:          .picode-plugin/plugin.json, ui/index.html, ui/main.mjs, ui/page.css, ui/page.js
胶囊绑定:      capsule-entry → bodyContributionId = capsule-body（目录 supported: true）
runner 冒烟:   ready → result(record) → hostRead(session.read) → result(read-history) → hostSettingsEventAck
```

安装审查与 SDK 目录报告 `session.panel.view`、`session.panel.run` 和 `session.read` 可用。`app.client.read` 报告 `available: false`，实例动作须经过 Host 授权复核。

## 产品实测

| 运行环境 | 场景 | 结果 |
| --- | --- | --- |
| Windows Electron | 从本地 ZIP 预览、安装并授权 | 详情中可见 11 项已授权的能力 |
| Windows Electron | 保存插件的普通配置和敏感配置，重新打开插件详情 | 普通配置保持已保存值，敏感字段回读为空 |
| 配对手机 Web | 从同一 ZIP 的已安装详情保存普通字段和测试敏感字段，刷新后重开详情 | 普通字段为已提交值，敏感输入为空 |
| Windows Electron | 展开设置区块，执行宿主偏好读取动作 | 视图回到 `idle`，表单可见，偏好事件快照尚未出现 |
| Windows Electron | 从应用导航打开 v1.1.0 独立页并用页内按钮关闭 | 包内模块加载，收到四键偏好首帧并发送 ACK，关闭后 iframe 卸载 |
| Windows Electron | 安装并授权 v1.1.0，冷启动后选择已存会话并打开侧栏面板 | 面板出现在新增菜单并渲染声明树。选择会话取得了活会话租约，记录和历史动作均回到 `idle` |
| 配对手机 Web，iPhone 14 视口 | 选择同一会话并打开 v1.1.0 侧栏面板 | 面板可见，记录与历史按钮均启用，点击后均回到 `idle` |
| Windows Electron 与配对手机 Web | 通过桌面项目目录登记测试工作区并在双端运行项目行动作 | 双端显示同一项目贡献，读取动作均回到 `idle` |
| Windows Electron 与配对手机 Web | 从 v1.1.0 的设置表单修改白名单主题偏好 | 桌面提交改变主题并出现偏好快照。手机随后提交，双端主题均改变，手机快照展示 4 个白名单键 |
| 配对手机 Web，原始 LAN 配对地址 | 从应用导航打开 v1.1.0 独立页，桌面修改主题，再通过页内按钮关闭 | 包内模块加载，初始快照和桌面更新共收到 2 次，页面发送 ACK 后可关闭 |
| Windows Electron 与配对手机 Web | 打开同一 v1.1.0 ZIP 的胶囊入口，再点击「记录一次」 | 两端均以 `capsule-body` 挂载正文，按钮启用且动作回到 `idle` |
| 配对手机 Web | 桌面撤销 `session.read`，手机刷新重开，再恢复授权并刷新 | 旧面板拒绝读取，重开时历史按钮禁用且独立记录动作仍可用。授权恢复后重新打开面板，读取按钮启用 |
| 配对手机 Web | 桌面撤销 `session.panel.run` 后操作手机上已打开的胶囊，随后刷新重开 | 旧实例的执行被拒绝。刷新后正文仍可见，记录按钮禁用。重新授权后，刷新并打开正文，记录按钮恢复可用 |
| 配对手机 Web，原始 LAN 配对地址 | 关闭已连通的配对 WebSocket，保持 Electron 与 Host 运行 | 页面自动建立第二条 WebSocket。胶囊正文可用，新一次记录动作回到 `idle` |

独立页实测使用产品生成的配对地址。将其中的主机名换成回环地址时，配对界面的其他功能仍可使用，但隔离页面源站会因主机名不一致而拒绝打开。

## 选择器

```text
app.page:
  [data-testid="native-plugin-page-item:native-dual-renderer-probe@picode-local/page"]
  [data-testid="native-plugin-page-view"]
  [data-testid="native-plugin-page-frame"]

session.panel:
  [data-side-pane-open-tab-item="native-plugin-panel:native-dual-renderer-probe@picode-local/session-panel"]
  [data-testid="native-plugin-panel-pane"]
  [data-testid="native-plugin-panel-content"]

session.capsule.entry / session.capsule.body:
  [data-capsule-entry="native-plugin-capsule:native-dual-renderer-probe@picode-local/capsule-entry"]
  [data-testid="native-plugin-capsule-body"]
  [data-capsule-contribution="native-plugin-capsule:native-dual-renderer-probe@picode-local/capsule-body"]

project.row:
  [data-testid="project-catalog-members"] [data-testid="native-plugin-workspace-section"]

settings.section:
  [data-testid="native-plugin-settings-section"]
  [data-testid="native-plugin-settings-host-preferences"]
  [data-testid="native-plugin-ui-form"]

userConfig:
  [data-testid="plugin-store-config-input"][data-config-key="region"]
  [data-testid="plugin-store-config-input"][data-config-key="token"]
  [data-testid="plugin-store-config-save"]
```

## 补充覆盖范围

- 同一 ZIP 的设置区块 runner 事件 ACK 通过独立 runner 冒烟测试。设置区块 runner ACK 的产品取证见 [宿主设置区块验收](app-page-settings-acceptance.md)。
- 双端使用同一安装实例。包预检核对无 MCP 声明和资源，产品中的原生交互经面板 runner、原生区块、隔离页面 bridge 或 Host 管理服务完成。
- `project.menu`、历史用户选区、增量历史和撤权后的迟到帧仍由各自任务跟踪。冷会话入口另见 [会话历史验收](session-history-acceptance.md)。
