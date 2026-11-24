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

使用同一 v1.0.5 ZIP 在隔离 Electron 中保存普通设置和合成敏感值，从已安装列表勾选保留数据后卸载。授权库存移除了该插件的记录。选择仅安装后重新打开详情，Electron 和 390 × 844 的配对 Web 均读回普通设置。敏感字段保留已配置状态，密码输入框为空。重装后的授权库存没有恢复旧能力授权。

同一隔离实例使用 v0 用户配置夹具验证迁移。打开详情后，磁盘仍保留 v0，敏感输入框为空。通过详情保存普通字段后，磁盘配置升级到 v1 并移除明文敏感字段，详情显示敏感字段已配置且密码输入框为空。验收结束后通过详情清除了合成凭据。另在隔离 Electron 中写入比当前 schema 更新的合成配置。详情提交显示失败，配置文件逐字节保留，敏感输入框始终为空。凭据写入或配置落盘失败时的回滚由 settings owner 故障注入用例覆盖。

同一 v1.1.0 ZIP 的两种设置视图已在 Windows Electron 和配对 Web 复验。桌面工作区视图继承 User 值，保存后标记为 Workspace 并提供清除入口。配对端在同一工作区读到覆盖值，清除后回退到 User 值，清除入口同时消失。第二工作区的隔离由上面的组件回归覆盖。

## runner 私有存储（自动化回归）

原生 runner 经 `hostRead` 和 `hostWrite` 读写所属工作区的插件私有存储。隔离候选的 Electron 和配对 Web 均已从实际安装的 ZIP 调用 Git 区块动作。在默认工作区内，Web 读取到 Electron 写入的值。在 Electron 的第二个工作区首次读取时未读到第一个工作区写入的标记。候选、回执与隔离配置见 [runner 私有存储验收](../../../docs/specs/picode-native-plugin-runner-private-storage.md#产品验收)。

命令（仓库根目录）：

```text
pnpm exec tsx --test apps/picode-cli/packages/plugin-sdk/src/native-ui/runner-wire.test.ts
pnpm exec tsx --test apps/picode-cli/packages/pi-host/src/native-plugin-ui-runner.test.ts
pnpm exec tsx --test apps/picode-cli/packages/adapters/src/plugins/settings/owner.test.ts
pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-runtime-runner.test.ts
```

`native-plugin-runtime-runner.test.ts` 用真实安装记录、真实授权库存、真实私有安装副本与真实
`.mjs` 子进程覆盖：

| 场景 | 已证明 |
| --- | --- |
| `hostWrite` 写自己的文档 | 文档落在 `<storageRoot>/data/<pluginId>/settings-private/workspace-<hash>/values.json`，回执只带 `appliedKeys` 与 `status` |
| `hostRead` 读回 | 只交出该插件的 `values`，不回传插件身份或作用域 |
| 两个工作区 | 一个工作区写入后，另一个工作区的 runner 读到空文档；反向写入也不互相影响 |
| 帧内自报身份 | `hostWrite` 帧带 `pluginId`/`workspaceKey` 时按协议错误终止该代 runner，磁盘不变 |
| 缺少绑定 | 未签发读绑定时读动作直接 `plugin_runner_capability_not_granted`，不启动子进程 |
| 目录未宣告可用 | 不注入目录开关（生产口径）时，两条授权都已批准也只拿到 `denied`，一字节都不落盘；一个用例内两个方向各验一次 |

`native-plugin-ui-runner.test.ts` 的 host writes 用例覆盖 `call.hostWrite` 通告、非声明动作按
`denied`、撤权期间不发回执、单 runner 一个在途写与重复序号丢弃，以及**成功回执不能入有界写
缓冲**时终止同一代子进程并结算这代在途动作（错误只说「回执丢失、可能已落盘」，不退化成
`plugin_runner_timeout`，不静默丢弃）。`owner.test.ts` 覆盖文件锁内撤权
不替换文档、并发读-改-写不丢键、user/workspace 命名空间隔离，以及只装配私有存储时的 owner
（配置路径按 `plugin_settings_schema_unavailable` 失败，不退回第二份存储）。

4.1 的迁移拒绝和保留配置重装已通过上面的产品验收。公开目录的 `plugin.settings.read`、`plugin.settings.write` 和 `plugin.settings.changed` 当前为不可用。

## 独立设置页

`native-settings-page` v1.0.0 ZIP 已在隔离候选的 Windows Electron 与 390 × 844 配对 Chrome 验证。从目标插件的已安装详情打开后，两端的页内探针均报告 `Settings page isolated`。在 Electron 使用宿主表单保存 `region`，配对 Web 重新打开同一插件后读回该值，敏感输入框保持为空。实际运行的 ZIP SHA-256 为 `283727d2e51f19289ff4d4f98f7969366b62cbc98bb64ca99431162adeb6cc24`。浏览器夹具另覆盖 User 和 Workspace 两层、页内关闭和抽屉关闭。详见 [ZIP 夹具](fixtures/native-settings-page/README.md)。

## 私有存储变更通知

工作区区块的候选接线已通过真实 runner 子进程测试。由设置 owner 在文件替换成功后派发失效提示。显式订阅且持有有效读取授权的 runner 收到连续的 `revision`。仅获写授权的 runner 收不到通知。自动化覆盖同一 runtime 下的插件和工作区隔离、握手期间关闭以及授权失效。

Windows Electron 和 390 × 844 配对 Chrome 安装了同一个无 MCP 的事件探针 ZIP，SHA-256 为 `8685a16e15f5761e9a7ca8e4e963ff1969ebc059fbe7f7f44636a5a79c94c721`。两端各自打开工作区 Git 区块，并先读取私有文档来启动各自的 runner。桌面写入后两个租约分别收到 `{ revision: 1 }`，配对 Web 写入后分别收到 `{ revision: 2 }`。脚本确认两端是不同的 runner 进程，且事件载荷仅含 revision。
