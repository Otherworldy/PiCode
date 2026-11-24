# 插件配置 ZIP 验收

## 产品实测

Windows Electron 设置 → 插件 → 已安装。经「从本地安装 → ZIP 文件 → 安装并授权」安装未声明 `mcpServers` 的 `native-settings-probe.zip` v1.0.5。清单声明普通字段 `region` 和敏感字段 `token`。

| 操作 | 实测结果 |
| --- | --- |
| 打开详情抽屉 | `region` 显示清单默认值；`token` 为空，类型为 password。 |
| 一次保存两个字段 | `regionSaved: true`、`tokenEmpty: true`、`hasClear: true`、`error: false`。 |
| 关闭后重开详情 | `persisted: true`、`tokenEmpty: true`、`hasClear: true`。 |
| 重建 Agent 后再次保存并清除密钥 | 受保护的保存成功；清除后 `clearGone: true`、`regionUnchanged: true`、`tokenEmpty: true`、`error: false`。 |

## 自动化回归

`node packages/ui/test/picode-plugin-config-browser.mjs` 用 Electron 夹具覆盖默认值、敏感输入、一次提交、失败后保留草稿、成功后清空敏感输入、显式清除和重开。夹具仅记录是否保存敏感字段，不记录敏感值。

同一夹具覆盖两个设置视图：Workspace 视图继承 User 值、保存只写该工作区覆盖、清除非敏感覆盖后回落到 User 值，并在第二个工作区验证隔离。断言逐次读取的 `configScope`，以及保存请求携带的 `scope` 与 `workspacePath`；作用域选择走后插件页真实的作用域菜单。

配对 Web 的详情抽屉 User 配置也已通过实测。由手机保存后重新打开详情，普通字段保留且敏感输入为空。[双渲染器 ZIP 验收](dual-renderer-zip-acceptance.md)

同一 v1.1.0 ZIP 的两种设置视图已在 Windows Electron 和配对 Web 复验。桌面工作区视图继承 User 值，保存后标记为 Workspace 并提供清除入口。配对端在同一工作区读到覆盖值，清除后回退到 User 值，清除入口同时消失。第二工作区的隔离由上面的组件回归覆盖。插件私有存储的产品路径仍待验收。
