# 原生会话面板验收记录

## 页头与输入工具栏（2.1）

Windows Electron 从插件商店安装无 MCP 声明的 `native-session-slots-probe@picode-local` v1.0.1 ZIP，授予 `session.panel.view` 与 `session.panel.run`。桌面和 iPhone 14 视口的配对 Web 使用同一工作区和会话。配对 Web 使用产品生成的原始 LAN 地址。

| 场景 | 结果 |
| --- | --- |
| 桌面和配对 Web 分别打开两个入口 | 页头与输入工具栏分别挂载各自浮层，四次打开均没有 runner 回执 |
| 桌面点击、手机触屏点击「验收记录」 | 每个浮层各写入一条成功回执，关闭浮层后正文卸载 |
| 桌面撤销执行授权，主动断开手机 WebSocket 等待自动重连 | 两个浮层仍可打开，动作均禁用 |
| 桌面恢复执行授权，手机再次重连 | 两个动作恢复，两次重连均未重放动作 |

从仓库根目录生成验收样包。

```bash
python openspec/changes/add-native-plugin-platform/fixtures/native-session-slots/build.py D:/tmp/picode-native-acceptance/native-session-slots-probe-1.0.1.zip
```

实测脚本为 `D:/tmp/picode-native-acceptance/verify-session-slots.mjs`。使用 `pair` 执行双端基础场景，使用 `pair revoke paired-only` 执行撤权、恢复和自动重连。归档 v1.0.0 的 runner 有语法错误，验收记录使用通过语法检查的 v1.0.1。桌面应用初次恢复会话时，输入框恢复焦点可能关闭已打开的浮层。验收在会话恢复后打开入口。

## 产品验证

### 面板快照失效与重连（2.4）

使用上述会话页头与工具栏 ZIP 和产品生成的 LAN 配对地址复验。桌面 continuous 和手机 replayable 各打开两个入口并执行样包动作，每次点击只生成一条回执。手机继续保持连接和页头浮层，桌面通过插件设置撤销执行授权。手机在同一附件里重新读取面板快照，浮层保持打开，按钮变为禁用，动作回执总数保持不变。

在撤权状态下主动断开手机 WebSocket，手机自动重新附着。两个入口的执行按钮仍为禁用。恢复授权并再次重连后，两处动作恢复，每个新手势各生成一条回执。重连期间动作回执增加量为零。配对轮换和旧凭据拒绝实测见 [会话内容验收](session-content-acceptance.md)。

回归还覆盖已挂起的观察被撤权、附件断开、会话租约归还或 Host 退出结算，安装与授权代次变化后的重读，跨附件水位隔离，以及静态视图关闭后立即释放名额。测试脚本为 `D:/tmp/picode-native-acceptance/verify-panel-observation.mjs pair observe revoke`。

Windows 隔离配置，真实 Electron 开发运行时和构建后的配对 Web（390 × 844 浏览器视口，非实体手机）。会话由本机模拟模型建立，无外部模型凭据。样包 `native-acceptance-probe@picode-local` v1.0.1 含静态会话面板、runner 面板和页面资源，无 `mcpServers` 声明；本次未通过应用导航打开独立页。

| 场景 | 观察结果 |
| --- | --- |
| 桌面安装与工作区授权 | 通过「从本地安装 → ZIP 文件 → 安装并授权」导入。仅有旧工作区授权时，新工作区未列出面板。 |
| 桌面 continuous | 打开新会话的 ZIP 面板后没有写入；点击「记录一次」后收到成功响应，夹具文件新增一行。 |
| 配对 Web replayable | 打开同一会话、同一插件的面板；点击后夹具文件从一行增至两行。窗口 Host 未换代。 |
| 跨端撤销执行授权 | 桌面只撤销 `session.panel.run`，保留 `session.panel.view`。手机已打开的旧实例仍显示面板，但再点击返回 `plugin_capability_revoked`，夹具文件仍为两行。 |
| 配对 Web 重新附着 | 刷新页面后同一个 Host 建立了新附件；新打开面板保留展示，执行按钮禁用，没有重放旧动作。浏览器离线模拟未使已打开的 WebSocket 断开，本项不作为自动重连的产品证据。 |

样包导出 `main()` 供打包 Host 入口调用；开发版直接执行该文件时，入口文件自行调用 `main()`。旧夹具缺少后者，曾产生真实的 `plugin_runner_exited` 回执；修正后重新走产品安装，未修改已安装副本。已有会话从授权设置返回时未立即触发一次新的列表读取；正向验收使用已有授权的新会话，未验证授权变更后入口能否即时刷新。测试截图和落盘证据存放于本机 `D:/tmp/picode-native-acceptance/`；不纳入仓库。

## 会话消息操作栏（2.1）

`session.message.actions` 已通过 Windows Electron 和窄屏配对 Chrome 的无 MCP ZIP 验收。

已交付并自动验证的部分：

- 挂载在真实消息操作行（用户行与助手正文行的既有 `MessageActions`），桌面沿用行 hover／focus、无 hover 的窄屏常显；没有稳定消息身份的行、草稿态、无宿主服务上下文与目录未宣告都不挂载。
- 打开时冻结手势那一刻的 `messageId`：`observe` 与 `open` 带同一份值，`await`／`release` 不带；行被回收成另一条消息不会重定向已打开的浮层。
- Host 用自己派生的（会话，工作区，消息）重新证明归属（`native-plugin-session-message.ts`，与 3.3／3.4 同一份会话元数据与内容源）；证明失败、没有证明口或读失败都不交付快照。
- 声明 `runner` 的贡献在该扩展点上既不列举也不能打开：本切片没有把选中消息交给 runner 的契约，因此没有可执行路径。

实测步骤与结果：

1. 从桌面插件商店安装下方 ZIP，分别授予 `session.panel.view` 和 `session.panel.run`。
2. 两端的用户行和助手正文行均显示静态入口，打开后得到静态正文。含 runner 的第二个贡献未列出，调用次数为 0。
3. 桌面撤销 `session.panel.view`，配对 Web 刷新重开后不再出现入口，未新增执行回执。

真实长会话的行回收未实测。目标冻结由渲染器用例覆盖。

```bash
python openspec/changes/add-native-plugin-platform/fixtures/native-message-actions/build.py D:/tmp/picode-native-acceptance/native-message-actions-probe-1.0.0.zip
```

## 自动化与范围

- CLI 面板、附件和运行时权威：47 项通过；覆盖关面板后的在途调用、撤权后的迟到结果和重复命令回执。
- 私有安装视图与 runner：54 项通过；覆盖同路径多 Host、并发安装锁、异常退出、慢消费、最后一份订阅租约及清理。
- 原生 `ask`／`status` 与普通 MCP、既有 UI_PLUGIN 安装和命名空间：21 项通过。
- UI 模块测试及独立浏览器用例：57 项、3 场景通过。附件注册表的真实 WebSocket 测试使用独立端口；默认端口的产品行为由配对控制器用例负责，避免两个并行 test 文件同时绑定同一端口。

## 通用组件与胶囊（2.2）

- Windows Electron 与配对手机 Web 均完成真实 ZIP 胶囊动作与撤权恢复。见 [双渲染器 ZIP 验收](dual-renderer-zip-acceptance.md)。
- `node packages/ui/test/native-plugin-panel-browser.mjs` 通过 4 个场景。胶囊覆盖键盘聚焦及单次执行、错误回执、明暗主题令牌和原生节点渲染。
- `pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-panel.test.ts` 通过 15 项。两份独立安装按插件 ID 和贡献 ID 排序，重复列举顺序一致。
- 七种节点及限额见 [组件目录](../../../packages/ui/src/native-plugin-ui/CONTRACT.md)。

## 面板提交会话输入（4.5）

在隔离的 Windows Electron 中从产品插件商店安装 `native-panel-input-probe@picode-local` v1.0.0 ZIP，授予 `session.panel.view` 与 `session.panel.run`。使用产品生成的 LAN 地址连接 iPhone 14 视口的配对 Web。夹具的 runner 入口一旦执行就抛错，可据此区分 Host 接纳和 runner 执行。

| 客户端 | 空闲会话 | 忙会话 |
| --- | --- | --- |
| Electron continuous | 点击「提交固定输入」新增 1 条用户消息 | 同一按钮新增 1 条队列项，取消后队列项消失，未生成消息 |
| 配对 Web replayable | 填写并触屏提交表单新增 1 条用户消息 | 在独立的新会话中提交表单新增 1 条队列项，触屏取消后消失，未生成消息 |

四次操作均通过 Host 会话输入接纳，没有 runner 执行错误。忙会话由本机模拟模型保持运行，取消队列项后再停止该会话。命令、输入上下文及交互能力仍须分别验证，因此 4.5 保持未勾选。

```bash
node --check openspec/changes/add-native-plugin-platform/fixtures/native-panel-input/main.mjs
python openspec/changes/add-native-plugin-platform/fixtures/native-panel-input/build.py D:/tmp/picode-native-acceptance/native-panel-input-probe-1.0.0.zip
```
