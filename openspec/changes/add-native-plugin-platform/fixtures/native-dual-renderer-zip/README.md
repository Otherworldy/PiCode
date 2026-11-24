# 无 MCP 双渲染器 ZIP 夹具

OpenSpec `add-native-plugin-platform` 任务 5.1 的**打包与安装前置**夹具。它把五类已接入的原生表面放进同一个 ZIP：

- `app.page`（隔离页）
- `session.panel`（原生会话面板，含历史读取动作）
- `session.capsule.entry` → `session.capsule.body`（胶囊入口与其正文，入口用 `bodyContributionId` 显式指向正文）
- `project.row`（原生项目行，含项目目录读取动作）
- `settings.section`（原生设置区块，含宿主偏好读取与表单写入）

清单还声明插件 `userConfig`（普通字段 `region`、敏感字段 `token`），并显式不声明 `mcpServers`，包内也没有 `.mcp.json`。

胶囊的入口与正文使用两个贡献 ID（`capsule-entry` / `capsule-body`），以清单字段 `bodyContributionId` 建立绑定。公开目录已标记支持两个扩展点，双端产品证据见 [验收记录](../../dual-renderer-zip-acceptance.md)。

## 目录

```text
fixtures/native-dual-renderer-zip/
├── build.mjs                 # 纯 Node 的确定性 ZIP writer
├── report.mjs                # 选择器、能力缺口与预期不可用集合
├── verify.mjs                # 真实安装前置 + 本地安装 + runner 线协议冒烟
└── src/
    ├── plugin.json           # 打包时映射为 .picode-plugin/plugin.json
    └── ui/
        ├── index.html
        ├── page.css
        ├── page.js
        └── main.mjs          # 四个 native 贡献共用的 runner
```

ZIP 条目固定为：

```text
.picode-plugin/plugin.json
ui/index.html
ui/main.mjs
ui/page.css
ui/page.js
```

`build.mjs` 使用 STORE 条目和固定的 1980-01-01 DOS 时间戳，因此同一份源码重复构建得到相同字节。它不依赖 `yazl`/`yauzl`；解包与安装交给真实安装链路。

## 构建

```bash
node openspec/changes/add-native-plugin-platform/fixtures/native-dual-renderer-zip/build.mjs
```

默认输出（Windows）：

```text
D:/tmp/picode-native-acceptance/native-dual-renderer-probe-1.1.0.zip
```

可用 `--out <path>` 覆盖。

## 验证

```bash
pnpm exec tsx openspec/changes/add-native-plugin-platform/fixtures/native-dual-renderer-zip/verify.mjs
```

需要已安装 workspace 依赖；若 `apps/picode-cli/packages/*/dist` 不存在，先执行 `pnpm --dir apps/picode-cli build`。

验证内容：

1. 构建 ZIP，并断言 ZIP 条目顺序与源码一致。
2. 用真实安装前置 `reviewPluginInstallTree` 审查 staging 树。
3. 用真实本地安装路径 `installLocalPlugin` 安装 ZIP 到隔离 storage。
4. 比较 staging、安装树和安装记录中的 `installDigest`。
5. 逐文件比较 staging 与安装树，确认 ZIP 没有改写内容。
6. 用作者 SDK 的 `validatePluginManifestContributions` 重新校验安装后的清单。
7. 确认清单没有 `mcpServers`、安装树没有 `.mcp.json`。
8. 检查入口与正文的贡献 ID 不同，入口的 `bodyContributionId` 对应正文 ID，正文没有绑定字段，公开目录支持两个扩展点。
9. 直接启动已安装的 `ui/main.mjs`，走一次 `call` → `hostRead` → `result`，再回一次 `hostSettingsEventAck`。这一步只验证 runner 线协议，不冒充 Host 授权或 UI 挂载。

当前已验证输出（2026-11 本机，夹具 v1.1.0）：

```text
archivePath:  D:/tmp/picode-native-acceptance/dual-renderer/native-dual-renderer-probe-1.1.0.zip
archiveSha256: 865892e8a964beafbc4efa9c5bf17034dcbc2ff5b3cf9f2f18404b6585bf68e2
installPath:  D:/tmp/picode-native-acceptance/dual-renderer/storage/cache/picode-local/native-dual-renderer-probe/1.1.0
installDigest: 1dc7b7318c970830b16320a8ca96daebf23f24d31d257d72e0c711caaef2700b
runnerSmoke:  ready → result(record) → hostRead(session.read) → result(read-history) → hostSettingsEventAck
```

摘要随夹具内容变化：v1.0.0 的 `4f8b96f5…b841` / `8d417638…61d3` 只对应不含胶囊贡献的旧夹具。

## 精确选择器

安装入口：

```text
[data-testid="picode-plugin-install-local-file"]
[data-testid="picode-plugin-install-review-dialog"]
[data-testid="picode-plugin-install-review-install-grant"]
[data-testid="picode-plugin-install-review-ui-capability"]
```

`app.page`（贡献 `page`）：

```text
[data-testid="native-plugin-page-launcher"]
[data-testid="native-plugin-page-item:native-dual-renderer-probe@picode-local/page"]
[data-testid="native-plugin-page-view"]
[data-testid="native-plugin-page-frame"]
[data-testid="native-plugin-page-close"]
```

`session.panel`（贡献 `session-panel`）：

```text
[data-side-pane-open-tab-item="native-plugin-panel:native-dual-renderer-probe@picode-local/session-panel"]
[data-testid="native-plugin-panel-pane"]
[data-testid="native-plugin-panel-content"]
[data-testid="native-plugin-ui-view"]
```

胶囊（贡献 `capsule-entry` 与它的正文 `capsule-body`，只有目录宣告可用后才会挂载）：

```text
[data-testid="native-plugin-capsule-entry"]
[data-capsule-entry="native-plugin-capsule:native-dual-renderer-probe@picode-local/capsule-entry"]
[data-testid="native-plugin-capsule-body"]
[data-capsule-contribution="native-plugin-capsule:native-dual-renderer-probe@picode-local/capsule-body"]
```

正文挂在 `capsule-body` 而不是入口自己的贡献 ID 上：这两个属性就是绑定生效的可见证据。

`project.row`（贡献 `project-row`）：

```text
[data-testid="project-catalog-members"]
[data-testid="project-catalog-members"] [data-testid="native-plugin-workspace-section"]
[data-testid="native-plugin-ui-view"]
```

`settings.section`（贡献 `settings-section`）：

```text
[data-testid="native-plugin-settings-section"]
[data-testid="native-plugin-ui-view"]
[data-testid="native-plugin-ui-form"]
[data-testid="native-plugin-settings-host-preferences"]
```

`userConfig`：

```text
[data-testid="plugin-store-config"]
[data-testid="plugin-store-config-input"][data-config-key="region"]
[data-testid="plugin-store-config-input"][data-config-key="token"]
[data-testid="plugin-store-config-save"]
```

## 当前能力可用性（安装审查投影）

```text
app.client.read            false
app.settings.read          true
app.settings.write         true
projects.read              true
session.panel.run          true
session.panel.view         true
session.read               true
settings.section.run       true
settings.section.view      true
workspace.section.run      true
workspace.section.view     true
```

## 缺失的产品切片

- `project.menu` 尚未接入；本 ZIP 只使用项目目录行 `project.row`。
- `session.read` 支持已打开与已存会话的历史读取。用户选区与增量历史尚待接入。
- `session.panel.view` 与 `session.panel.run` 是独立授权，安装审查会分别展示。会话历史读取还需 `session.read`。
- `app.client.read` 的独立页挂载存在，但公开目录仍为 `available: false`。
- 独立页不提供写操作，也不直接写宿主偏好；宿主偏好写入只走 `settings.section` 的表单动作。
- 本夹具只证明打包、安装前置、安装记录、胶囊绑定与 runner 线协议，不运行 Electron 或配对 Web，不构成 OpenSpec 5.1 的整体验收，也不把胶囊扩展点标为可用。
