# 原生插件会话历史验收

使用 Windows 隔离配置、Electron 开发实例和实际配对的 Web 构建（390 × 844 浏览器视口，本机回环 HTTP，非实体手机）。会话由本机模拟模型生成。通过插件设置安装无 `mcpServers` 声明的 `native-acceptance-probe@picode-local` v1.0.4 ZIP，并为 `catalog-beta` 授权。

| 场景 | 观察结果 |
| --- | --- |
| Electron 读取已打开会话 | 在 ZIP 面板点击「读取验收历史」，runner 收到 `ok` / `page`，包含 2 条非空正文。 |
| 配对 Web 读取同一会话 | 在独立的配对附件点击同一动作，runner 收到第二份 `ok` / `page` 回执，仍为 2 条非空正文。 |
| 只撤销 `session.read` | 在桌面插件详情撤销读取权限。在 Web 的旧面板再次点击读取，得到 `plugin_capability_revoked`，未新增历史回执。 |
| 保留单独执行授权 | Web 关闭并重新打开面板后，读取按钮禁用。「记录一次」继续可用，独立执行计数从 2 增至 3；历史回执仍为 2 条。 |
| Electron 使用游标逐页读取 | 通过插件设置安装并授权无 MCP 的 v1.0.6 ZIP。在 `catalog-beta` 用本机模拟模型创建会话并打开 ZIP 面板。一次「读取验收历史」返回两页，`totalEntries` 均为 2，每页 `count` 为 1，正文非空且两页标识不同。第一页 `hasMore` 和 `cursorPresent` 均为 `true`，第二页均为 `false`。 |
| Electron 无摘要回退后重开 | 第二轮回退到输入框后不再发送消息。Pi JSONL 保留两轮原始记录，末尾的分支记录只指向第一轮。退出隔离 Electron 进程后重新启动，再打开同一会话，对话仍只显示第一轮。 |

夹具回执只记录返回状态、响应种类、页序号、条数及布尔判断。跨页去重在 runner 内比较，会话正文、消息标识和游标值均不落盘。桌面首次尝试未列出面板，之后使用修正过语法的 ZIP 重装并重新打开会话，面板列出；首次空列表原因未确认，不把重装视为修复。

自动化测试使用真实 Pi JSONL 验证了 162 条历史中最早条目的分页、分支切换后即使前缀未改也拒绝旧游标、普通追加仍可续页、读取不启动 Agent，以及工作区隔离和损坏文件拒绝。真实 Pi SDK 测试覆盖空根、重开和写入失败回滚。冷会话的面板协议集成测试从未装配状态开始，列举当前插件，打开静态面板并调用 `readHistory`，断言历史分页、无执行句柄、无 Agent 创建且请求结束后无 owner 租约。只持有面板展示能力的贡献得不到冷读入口。

Windows Electron 通过右键、使用原始 LAN 地址配对的 Chrome iPhone 14 视口通过触屏长按，从非活动会话行打开「会话插件面板」。两端均先列举贡献，点击贡献后才挂载只读面板。冷读控件初始无历史条目，点击「读取已存历史」后各显示两条。用户选区及历史断线恢复的产品复验记录如下。

## 历史增量通知

owner 侧订阅租约、runner 帧（`hostSessionHistoryEvent` / `hostSessionHistoryEventAck`）、会话面板的装配与目录条目已落地并有自动化覆盖，见 [原生插件有界历史更新通知](../../../docs/specs/picode-native-plugin-history-updates.md)。

`session.history.changed` 在隔离 Agent 构建中启用。Windows Electron 从会话侧边面板订阅，390 × 844 的配对 Web 提交后读回 15 条。关闭桌面面板标签后，Web 从同一会话的侧边面板重新订阅，Electron 提交后 Web 读回 16 条。两个订阅都从序号 1 开始，首条回执分别对应 revision 9 和 11。撤销 `session.read` 后再次提交，回执数量不变。已有会话在安装 ZIP 后通过会话菜单重载，任务行菜单只用于只读预览。

验收 ZIP SHA-256 为 `a17a169ad7b0a4fbd5a54a23deb2d68c7a9fae19660e73b9f1e13d67367c0ae3`，隔离 Agent SHA-256 为 `d8bae6a721c7feeab103a4c71102c1a3bc973c52482cb8ef69d2fdb65a18e41a`。截图见 `D:/tmp/picode-native-acceptance/navigation/history-desktop.png` 与 `history-web.png`。隔离复验关闭手机面板并切为离线，此时桌面提交没有产生回执。恢复联网并重新打开面板后没有补发，下一次提交从新订阅序号 1 起算并重新读取历史。冷会话和分支提交另有定向回归。当前公开目录仍为 `supported: false`。

用户选区的双端 ZIP 验收见 [会话选区读取规范](../../../docs/specs/picode-native-plugin-session-selection.md#限制与仍未接入)。
