# 独立页共享偏好验收

在 Windows 的 PiCode Electron 开发实例中，从插件设置导入 `native-page-preferences-probe@picode-local` v1.0.0 ZIP。样包声明 `app.page`、`app.client.read`、`app.settings.read` 和 `app.settings.changed`，没有 `mcpServers`。在产品详情中单独授权展示和读取。配对 Web 使用构建产物和同机 LAN HTTP，Chromium 视口为 390 × 844。

| 场景 | 观察结果 |
| --- | --- |
| Electron 打开独立页 | 收到第 1 帧，包含四个公开键。页面发送 ACK。 |
| 配对 Web 保存主题 | Electron 中仍打开的页面收到第 2 帧，修订号增加，变更键数为 1。页面发送 ACK。 |
| 配对 Web 打开同一插件页面 | 该附件收到自己的第 1 帧，包含四个公开键。 |
| 配对 Web 刷新并重开 | 刷新后独立页关闭。进入会话并从插件页面菜单重新打开，再收到四键首帧。 |
| Electron 撤销读取授权并保存主题 | 配对 Web 的已打开页面未收到下一帧。关闭后重开，页面仍可展示，但收不到设置首帧。 |

样包只在页面内显示交付计数、变更键数量、修订号是否递增以及是否调用 ACK。记录不含设置值、令牌、实例 ID 或配对地址。

## 宿主设置区块与应用级 runner

通过 Electron 插件详情安装 `native-settings-section-probe@picode-local` v1.0.0 ZIP 并分别授权 `settings.section.view`、`settings.section.run`、`app.settings.read`、`app.settings.write`。样包声明 `app.settings.changed`，未声明 `mcpServers`。配对 Web 使用 Chrome 手机视口与 LAN HTTP。

| 场景 | 观察结果 |
| --- | --- |
| Electron 展开区块 | 宿主渲染安装包声明，设置首帧显示四个键。runner 收到并确认四键首帧。 |
| Electron 点击读取动作 | runner 经私有 Host 读取请求收到成功回执，公开键数量为 4。 |
| Electron 提交宿主表单 | 区块更新，runner 收到修订号递增的单键事件。 |
| 配对 Web 展开并提交 | 首帧为四键。提交后 Electron 区块应用更新，也观察到递增的单键 runner 事件。 |
| 配对 Web 刷新并重开 | 刷新关闭手机端区块，Electron 区块仍显示。手机端重开收到四键首帧。 |
| Electron 撤销读取并重开 | 表单仍显示，设置首帧缺席，runner 的读取按钮禁用。 |
| 重复提交、其他附件与未知字段 | CLI 集成回归复用同一提交 ID，仅调用 Host 写入一次。其他附件和未声明字段在写入前被拒绝。 |

runner 取证只记录回执类别、成功状态、键数和修订号是否前进。
