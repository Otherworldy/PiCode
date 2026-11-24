# 原生插件有界历史更新通知（owner 侧）

## 目的

OpenSpec `add-native-plugin-platform` 3.3 要求「活会话与无运行时冷会话的统一历史 DTO、分支游标、
搜索、用户选区和增量」。历史读取（概览、分页、搜索、分支与游标）已由
[原生插件历史授权交付](picode-native-plugin-history-dispatch.md) 交付，用户选区与增量读取属其它
切面。本条只交付**通知的 owner 侧**：CLI Host 在**活会话**的历史已提交变化时，把一个**只有序号
的有界失效**交给同一附件、同一当前会话、同一装配上的已授权订阅，让插件用既有 `session.read`
自行重新查询。

通知只回答「这个会话的历史变过」：

- 帧里没有会话 ID、条目、正文、游标、分支、标题、路径或工作区标识，也没有「变了哪一轮」；
- 一次订阅在多格变化之间只保留最新一格（合并），不排队、不重放；
- 插件收到失效后自己重读既有历史页，可见性、截断、分页/搜索与游标语义逐字不变。

实现文件：

| 文件                                                                                                  | 职责                                          |
| ----------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `apps/picode-cli/packages/bootstrap/src/picode-protocol-v4/native-plugin-history-update-publisher.ts` | owner：序号空间、授权订阅租约、背压与断档判定 |

## 选择的范围：runner 事件足够，不需要快照或增量

历史页已经带着绑定查询、分支代次与前缀指纹的游标（`plugin-session-history.ts` 所有）。因此通知
只需要触发「重新查询」，不需要第二份数据面：

| 候选交付            | 是否采用 | 理由                                                       |
| ------------------- | -------- | ---------------------------------------------------------- |
| 只有序号的失效事件  | 采用     | 有心跳语义的「变过」就够；断档一律退化为重新查询           |
| 快照 + 增量 delta   | 不采用   | 与既有历史游标重复；插件已能按游标续页或重新查询           |
| 重放缓冲 / 水位续传 | 不采用   | 失效可以合并，续传没有语义；跨代次的旧序号一律要求重新查询 |
| 通知里带条目或正文  | 不采用   | 会把权限、截断与游标语义复制到第二条路径上                 |

桌面 `desktop-continuous` 与手机 `web-remote-replayable` 共用同一份「只有序号」的事件：两条链路
的差别只在重连时由调用方回填上一次看到的序号，由 owner 回答「要不要先重新查询」。这也是本切面
不新增 runner 帧的原因——帧、租约与接线属下一步的 runner 切面，owner 侧先定死语义与边界。

## 数据流

```text
Pi Host 确认活会话的用户／助手消息或分支写入 JSONL
  → 绑定消息行身份，或完成该操作的活投影更新
  → 当前 HostedSession 记录转发提交信号
  → publisher.publish(sessionId)          只有活会话前进一格；冷会话不建立任何状态
  → 每个订阅：一在途帧 + 一份最新待发（合并）
  → 已授权 runner 事件（后续接线）→ 插件
  → 插件用既有 session.read 重新查询（游标自理）
```

- **owner 是 CLI Host**：会话投影、持久消息与 Pi JSONL 都在 CLI 侧，窗口 Host 不持有历史事实，
  因此序号空间也只在这里，不复制到桌面 Main 或渲染器。
- **只有活会话**：`activeSession(sessionId)` 缺席即没有序号空间。冷会话既不建订阅、也不读存储、
  不启动 Agent、扩展、runner 或 MCP，不退化去轮询会话表。
- **通知不读正文**：owner 侧只有「已提交变化」这一个输入，没有历史读口，也不解析条目。

## 订阅身份与授权

```text
Host 装配（真实附件 + 活会话 + 授权库存）
  → 打开面板时签发 NativePluginBinding（能力 session.read / 作用域 session）
  → subscribe：目标 / 作用域 / 活会话 / 工作区 / 装配 五道门禁
  → 每次交付前：verifyBinding（附件代次、owner 租约、安装代次、装配与撤权）
```

- **身份只来自绑定**：订阅没有插件可写的载荷，也没有会话、路径、工作区、插件或附件字段。目标
  必须是公开目录里当前契约的 `session.read`（`family:"capability"`：同 ID、同 `contractVersion`），
  作用域必须是 `session` 且带非空 `sessionId` 与非空 `workspaceKey`。
- **同一附件**：`verifyBinding` 在订阅时复核一次、每次交付前再复核一次。附件换代、配对轮换、
  撤权、重装或 owner 租约轮换都会让订阅在下一格关闭，且不交付该格。
- **同一当前会话**：`activeSession(sessionId)` 必须存在，且其工作区 key 与绑定 `workspaceKey`
  **严格相等**（同一份 `workspaceIdentity?.trim() || workspacePath` 表达式，不做大小写、分隔符或
  `realpath` 归一）。会话已不在活动集合、或活动记录换了工作区，都不建立/维持订阅。
- **同一装配**：`verifyBinding` 复核 `viewId` / `assemblyId` / 安装代次；publisher 自身换代
  （`dispose()`）关闭全部订阅，不把旧装配的订阅带进下一代。
- **授权失败不包装**：撤权、换代与租约错误保留 `NativePluginAuthority` 的结构化 `code`；门禁失败
  复用读适配器的 `NativePluginHistoryDispatchError` 与同一组 code，不新增第二套错误类型。

## 序号与背压

| 动作      | 行为                                                                                   |
| --------- | -------------------------------------------------------------------------------------- |
| `publish` | 该会话序号 +1，并对每个订阅 `flush`；返回是否前进（冷会话返回 `false`）                |
| `deliver` | 只在没有在途帧时调用，参数是 `{ sequence, revision }`；返回 `false` 或抛错即关闭该订阅 |
| `ack`     | 只承认当前在途 `sequence`；成功后立刻发待发那一格，不匹配的 ACK 不释放槽位             |
| `release` | 幂等关闭，之后的 `publish` 不再交付                                                    |
| `close`   | 会话结束/变冷：丢弃序号并关闭该会话全部订阅，幂等                                      |
| `dispose` | 装配换代/宿主退出：关闭全部订阅                                                        |

- **一格在途 + 一格待发**：在途未 ACK 期间到达的失效只覆盖待发那一格，旧值被新值覆盖，不排队、
  不按超时重发。跳号表示中间那些失效已被合并，不代表丢事件。
- **序号属于活会话**：`sequence` 是每个订阅内的连续帧号（从 1 起，仅用于 ACK 配对），`revision`
  是该会话已提交失效的序号。会话关闭后再次变活是新的序号空间（从 0 重新开始），旧序号不再有意义。
- **无载荷空间**：交付参数只有两个数字。订阅对象不暴露会话 ID、绑定 ID 或工作区，插件拿不到
  用来跨会话拼页或枚举的字段。
- **交付失败只关自己那一份**：`deliver` 返回 `false` 与抛错等价，都只结束该订阅；同一会话上的
  其它订阅继续按各自的在途／待发槽位交付。
- **关闭同时丢弃在途与待发**：`release()`／`close()`／`dispose()` 一起丢掉在途帧和待发那一格，
  之后 `ack` 一律返回 `false`，既不补发也不复活。

## 重连与断档：重新查询

```text
手机重连（web-remote-replayable）
  → subscribe({ binding, observedRevision: 上一次交付的 revision })
       ├─ 等于当前序号 → requery:false，继续接下一格
       └─ 不等（更大/更小/非安全整数） → requery:true，先重新查询
桌面（desktop-continuous）
  → 连接换代即旧附件失效，不续用旧订阅；新订阅不带 observedRevision，直接重新查询
```

- **只回答要不要重新查询**：owner 没有重放缓冲，`requery: true` 之后也不会补发错过的格；调用方
  先用既有 `session.read` 取当前页（或从头取首页），再用返回的游标继续。
- **任何断档同一恢复方式**：序号不等、会话换代、`observedRevision` 不可信（负数、小数、超安全
  整数）都按断档处理，不猜测、不把旧页与新页拼接。
- **零序号也是合法回填**：会话还没有发生过变化（当前 `revision` 为 `0`）时，回填
  `observedRevision: 0` 同样算「没错过」，不要求重新查询。
- **桌面换代不续用旧订阅**：`desktop-continuous` 的附件换代让旧租约在下一格关闭；新连接按新代次
  重新签发绑定并重新订阅，`sequence` 从 1 重新起算，不带 `observedRevision`，因此 `requery` 为
  `false`——重新取页由调用方自己决定，owner 不替它拼接旧页。
- **两种交付链路终态一致**：同一串已提交变化经过「连续交付」与「断线 + 重连 + 重新查询」之后，
  插件看到的历史版本与序号相同；差别只是后者多一次重新查询。

## 错误

- 门禁沿用读适配器：`history_capability_invalid`（目标不是当前 `session.read` 契约）、
  `history_scope_invalid`（不是带会话与工作区的 session 作用域）、`history_workspace_mismatch`
  （活会话的工作区 key 与绑定不一致）。
- 授权错误保留 `NativePluginAuthority` 的结构化 `code`（如 `plugin_authority_revoked`、
  `plugin_authority_attachment`、`plugin_authority_scope`），不包装、不改写文案。
- 交付端点（`deliver`）抛错或返回 `false` 只关闭该订阅，不影响其它订阅，也不把异常文本回传给
  插件；关闭的订阅不再交付，调用方必须重新 `subscribe`。
- 冷会话不是错误：`subscribe` 返回 `undefined`（没有租约），`publish` 返回 `false`，都不读关联数据。

## 验收

```bash
node_modules/.bin/tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol-v4/native-plugin-history-update-publisher.test.ts
node_modules/.bin/tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-history-updates.test.ts
(cd apps/picode-cli/packages/pi-host && ../../../../node_modules/.bin/tsx --test src/native-plugin-ui-runner.test.ts)
(cd apps/picode-cli/packages/plugin-sdk && ../../../../node_modules/.bin/tsx --test src/native-ui/runner-wire.test.ts src/native-ui/catalog.test.ts)
(cd apps/picode-cli/packages/bootstrap && ../../../../node_modules/.bin/tsc --noEmit)
(cd apps/picode-cli/packages/bootstrap && ../../../../node_modules/.bin/oxlint src --no-ignore)
```

覆盖项：

- 只有序号：交付参数只有 `{sequence, revision}`；订阅对象没有会话、绑定或工作区字段；连续两次
  `publish` 的 `revision` 单调前进。
- 会话隔离：另一个会话的提交不投递给本订阅，也不推进它的 `revision`。
- 冷会话：`subscribe` 返回 `undefined` 且不调用授权端口；`publish` 返回 `false` 且不建立状态；
  会话在订阅后离开活动集合时，下一次 `publish` 关闭订阅且不交付。
- 背压：在途未 ACK 时连续 `publish` 只交付第一格，ACK 后交付最新一格；重复/过期 ACK 不释放槽位。
- 两种交付链路：同一串变化在 `desktop-continuous`（连续 ACK）与 `web-remote-replayable`
  （断开 + 回填序号 + 重新查询）后终态序号一致；回填相等的序号不要求重新查询，不等则要求，
  且不补发错过的格；无变化会话回填 `0` 同样不要求重新查询。
- 桌面换代重连：附件换代后旧订阅关闭且不再交付；新代次绑定重新订阅从当前序号续接，
  `sequence` 从 1 重新起算，后续交付仍按一格在途 + 一格待发推进。
- 撤权与换代：订阅后撤权、附件换代、装配换代时不再交付；在途帧之后才撤权时，ACK 不交付待发
  那一格并关闭订阅；订阅时已撤权按 `plugin_authority_revoked` 拒绝且不建立租约；会话工作区与绑定
  不一致按 `history_workspace_mismatch` 拒绝。
- 释放：`release()`、`close()`、`dispose()` 幂等，之后不再交付；关闭时在途与待发一起丢弃，`ack`
  不再成立；一个订阅抛错或返回 `false` 都只影响它自己。
- 交付通道测试显式调用 `publish` 并验证 `{ sequence, revision }` 及回执释放槽位。另一会话的提交不交付。
  冷会话 `retain` 返回 `undefined` 且**不启动 runner**。事件未宣告可用时同样不接。撤权后在途帧
  的 ACK 不交付待发格。`dispose()` 之后不再签发租约。
- 生产边界回归覆盖真实 JSONL 消息追加与分支提交、写入失败、重复选择、无关状态、临时 MCP 事件、历史回放、
  流式活读、会话隔离和退出活会话。ZIP 夹具的 Electron／配对 Web 交付单独验收。
- runner 帧：`hostSessionHistoryEvent` 载荷只有 `revision`（多键、零、负数、小数、字符串都拒绝）；
  未协商 `sessionHistoryEvents` 时不开租约；重复/倒退序号计为迟到帧；未声明订阅、缺 `session.read`
  授予、非会话作用域、child 自报订阅都按既有 runner code 拒绝且不启动子进程。

## 端到端验收（ZIP）

夹具：`openspec/changes/add-native-plugin-platform/fixtures/native-session-slots/build.py --history`
（清单声明 `subscriptions: ["session.history.changed"]`，runner 通告 `sessionHistoryEvents`，收到失效
后回执并用既有 `session.read` 重读一页）。

```bash
python openspec/changes/add-native-plugin-platform/fixtures/native-session-slots/build.py   D:/tmp/native-history-updates-probe.zip --history
```

1. 隔离配置启动 Electron 开发实例，通过插件设置安装并授权该 ZIP；打开一个已有会话，装上
   `session.panel` 贡献的面板。
2. 在该会话继续对话（或等一次长时间权限确认后再提交）：面板 runner 每收到一格失效就把
   `{ kind: "changed", sequence, revision }` 写入
   `D:/tmp/picode-native-acceptance/history-updates-receipts.jsonl`，并写入一条
   `{ kind: "read", status: "ok", count, hasMore, cursorPresent }`。回执里不落任何正文。
3. 配对 Web 断开再重连：面板重开后重新订阅，序号从 1 起算；断线期间的变化只反映为新的 `revision`，
   不做补发。
4. 在插件详情撤销 `session.read`：之后的提交不再产生任何回执（`hostSessionHistoryEvent` 不再下发）。
5. 关闭会话（离开活动集合）后继续同工作区的其它会话：只有当前会话的面板收到失效。
6. 对照检查：以上期间不产生新的 Agent／MCP 进程，冷会话（未打开）完全不出现记录。

验收需要目录宣告 `session.history.changed` 可用。目前目录值为 `supported: false`，生产提交来源已接入。

## 生产接线（runner 切面）

owner 之上再交付一层**已授权的交付通道**：提交点 → owner → 会话作用域 runner → 插件。序号空间
仍然只有一份，runner 不生成序号，也不建立第二份合并队列。

| 文件                                                                                      | 职责                                                                   |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-history-updates.ts` | 装配方：owner 实例 + 把绑定与 runner 租约接成一份订阅                  |
| `apps/picode-cli/packages/pi-host/src/native-plugin-ui-runner.ts`                         | `watchHostSessionHistory`：门禁、帧、回执配对                          |
| `apps/picode-cli/packages/plugin-sdk/src/native-ui/runner-wire.ts`                        | `hostSessionHistoryEvent` / `hostSessionHistoryEventAck` 与 ready 通告 |
| `apps/picode-cli/packages/plugin-sdk/src/native-ui/catalog.ts`                            | 事件 ID `session.history.changed`（`supported: false`，验收后才发布）  |

### 提交点

```text
Pi message_end → 活投影 → session.read 按既有语义返回可见正文（含流式片段）
Pi SessionManager.appendMessage 成功 → Pi Host 确认 JSONL → 绑定行身份 → 提交信号
Pi 分支条目／可见正文裁切成功写入 → Pi Host 刷新活投影 → 提交信号
当前 HostedSession 记录 → owner.publish(sessionId)
MCP resource 更新 → 通用 V4 ingest → 活投影
会话 close / delete / resident deactivate → V4 runtime cleanup → owner.close(sessionId)
  → 丢弃旧订阅的在途和待发格，回执失效，再次激活时序号从 0 开始
```

- **消息提交**。Pi SDK 1.5.0 在 `message_end` 通知监听者之后才调用 `SessionManager.appendMessage`。
  Pi Host 复用现有追加回调。同步 JSONL 写入成功且会话已经刷盘后，先绑定投影行身份，再报告提交。
  模型、思考等级、标题、工具状态和扩展状态不推进序号。写入失败、延迟刷盘和内存会话不产生信号。
  这里的提交边界是 SDK 文件写入成功返回，SDK 未提供 fsync 保证。
- **分支提交**。本仓库的 Pi SDK 补丁用 `picode-branch-selection` 或随切换追加的标签条目将新叶写进
  JSONL，摘要路径追加 `branch_summary`。会话工厂确认新行成功写入，`HostedSession` 在活投影更新后发出
  一份信号。同一次恢复中的导航与工具正文裁切合并为一份信号。取消、重复选择、单独改标签或删除未选中的
  侧枝不推进当前历史序号。
- **只订阅新提交**。Bootstrap 随当前 `HostedSession` 记录注册并释放无载荷的提交订阅，按记录身份丢弃
  迟到信号。恢复、回放、`onDeltas` 和通用 V4 ingest 均沿用原投影路径，活读 DTO、可见性和游标契约不变。
- **退出活会话**。关闭、删除和常驻回收都在共用的 gateway 清理点关闭历史 owner 的会话状态。
  常驻回收保留 sessions-index 条目，且在命令 pin 预检通过后才关闭订阅。宿主退出由 owner 的 `dispose()`
  一次性关闭全部订阅。
- **owner 由 server 装配**。`ZCodeProtocolAgentServer` 构造时创建一份 `NativePluginHistoryUpdates`，
  `activeSession` 回 `record.workspace.workspaceKey`（`workspaceIdentity?.trim() || workspacePath`），
  授权沿用 `NativePluginRuntimeAuthority.authority`。没有授权 owner 时整条链路不接（fail closed）。
- **交付顺序**。经确认的历史变更进入 owner 后按一格在途和一格最新待发合并，runner 发送
  `hostSessionHistoryEvent { revision }`，插件回 `hostSessionHistoryEventAck { sequence }`，owner 收到
  匹配回执后推进下一格。桌面的连续交付与手机的可恢复交付共用此边界。

### runner 帧与协商

| 帧                                  | 方向        | 字段                                                |
| ----------------------------------- | ----------- | --------------------------------------------------- |
| `ready.sessionHistoryEvents?: true` | runner→Host | 只认字面量 `true`；缺席即旧 peer，Host 不得发历史帧 |
| `hostSessionHistoryEvent`           | Host→runner | `{ id, sequence, payload: { revision } }`           |
| `hostSessionHistoryEventAck`        | runner→Host | `{ id, sequence }`                                  |

- **载荷只有 `revision`**：帧层就拒绝多键（会话 ID、条目、正文、游标、分支都进不来），`revision`
  必须是正安全整数。
- **ACK 只回填两个字段**：没有 payload，也没有「已重新查询」之类的自报声明。
- **`sequence` 属于 owner**：它就是 publisher 订阅的帧号，runner 只做配对，不自己编号、不重发。
- 未协商就收到历史 ACK 判协议错误（与设置/工作区失效帧同一处理）。

### runner 租约

`NativePluginUiRunner.watchHostSessionHistory({ onAck })` 的门禁按顺序：

1. 贡献必须在清单里声明 `subscriptions: ["session.history.changed"]`（缺失 →
   `plugin_runner_undeclared_subscription`）；
2. 绑定作用域必须是 `session`，且 `session.read` 同时出现在贡献 `capabilities` 与
   `grantedCapabilities`（否则 `plugin_runner_capability_not_granted`，不启动子进程）；
3. 授权端口复核该 `session.read` 绑定；
4. 子进程必须通告 `sessionHistoryEvents`，否则返回 `undefined`（不开租约、不写帧）。

- **一个 runner 一份租约**：已有租约时再开按 `plugin_runner_limits_exceeded` 拒绝。
- **交付**：`offer({ sequence, revision })` 写一格帧；序号重复/倒退计为迟到帧并丢弃，已有在途帧
  时只丢弃这一格（owner 的合并语义已经在这里，不排队）。
- **回执**：只有 `(id, sequence)` 与租约的通知在途槽位一致才有效。runner 先记录已确认序号并清空通知槽位，再调用 `onAck`，因此 owner 可以同步交付下一格。其余 ACK 计入迟到帧。
- **关闭**：`release()`、子进程退出、`dispose()`、撤权与在途写失败都关闭租约且不再交付；重启后
  由调用方重新订阅（owner 没有重放缓冲，断档退化为重新查询）。
- **启动期间失效**：等待 runner 就绪时若会话关闭、绑定失效或授权撤回，丢弃缓冲的通知并归还两端租约；首帧无法交付也对本订阅执行同样处理。
- **装配方不另立判定**：冷会话、撤权、`session.read` 之外的绑定、目录未宣告可用都由 owner/
  runner 回答 `undefined` 或抛既有 code，装配方只在失败时关闭这条通道。

### 租约限定的历史重查

`hostRead` 的普通动作路径继续要求有效的在途动作、动作声明的 capability 和既有额度。历史通知租约另有一个窄化入口：仅在有效 `session.history.changed` 租约期间，runner 可发送带该租约 ID 的 `hostRead`，且 capability 必须精确为 `session.read`。它复用同一个 Host read adapter 与 authority 校验，不产生 action，也不启用其它 capability。

- 首次有效通知 ACK 使租约可以重查。重查有独立的、严格递增的正安全整数请求序号和独立的读取槽位。下一格通知在途不阻塞重查，读取在途也不阻塞通知。过期或重复请求只计迟到帧。
- 同一租约最多有一个 adapter 读取在途。有效请求撞到忙槽位时，用相同 ID 与序号返回 `unavailable`，该序号已使用，本次不调用 adapter 或消耗 16 次读取额度。输入仍受现有 Host read 输入字节限制和 adapter 的 `session.read` schema 校验。
- 每租约最多执行 16 次历史重查。第 16 次结果写入后立即关闭租约并归还 publisher 订阅，失败结算也计入额度。
- 读取开始前及异步完成后复核当前租约、runner 和 authority。publisher 关闭会话或装配、显式释放、runner 退出或 teardown 都归还两端租约各一次。面板收到 `grantsRevoked` 时复核对应插件的 runner 主绑定与历史绑定，失效即释放租约并中止读取，无需等待下一格通知。关闭后的读取完成（成功或失败）只计迟到帧。
- 授权存储结算 v2 `uiCapabilityIds: []` 时清除目标范围内的全部 UI 授权。协议入口在存储成功返回后、响应前，和指定能力 ID 的撤销一样发送一次 `grantsRevoked`。缺省 `uiCapabilityIds` 沿用 kind 撤销路径。
- `hostReadResult` 回填相同租约 ID 与序号。该凭据仅在 history 租约入口解释。普通 action `hostRead` 沿用原有校验。

```text
publisher 通知 1 → runner ACK 1 → 发起重查
重查期间收到通知 2…N → 逐条 ACK → fixture 将待重查标记置为 true
匹配的 hostReadResult → 清除在途槽位 → 有待重查标记时清标记并重查当前页一次
协议撤销成功 → grantsRevoked → 面板复核绑定 → 失效时释放租约并中止读取
任一端关闭 → 归还对端租约 → 中止读取 → 迟到完成仅计数
```

验收覆盖 ACK 同步推出下一格、读取期间通知仍可交付、忙请求的 `unavailable` 与序号去重、第 16 次结算立即释放、owner 关闭／dispose 和撤权后的迟到完成。协议回归覆盖空选择器持久化撤销后恰好通知一次。ZIP 夹具按 `output.page.entries`、`hasMore` 和 `nextCursor` 记录无正文摘要。夹具的 stdio 验收在首个读取完成前发送多格通知并检查逐条 ACK，只有匹配的读取结果触发一次补查。


- **会话面板**：`session.panel` 贡献声明订阅时，打开面板即按需启动 runner 并挂上租约（与
  `settings.section` 的工作区失效同一口径）。没有订阅声明或没接 owner 时不启动，面板展示与
  动作调用不受影响。
- **读授权仍按动作签发**：订阅不授予任何读取。声明订阅而动作未 `requires: session.read` 时，
  宿主仍会为这条事件签发那份 `session.read` 绑定；重新查询走既有读口。
- **实例关闭即释放**：`teardown` 先释放订阅再停 runner，撤权/换代/附件 detach 后的提交不再交付。
- **目录先关闭**：`session.history.changed` 以 `supported: false` 发布，`createNativePluginHistoryUpdates`
  按目录判定，未宣告可用时 `retain` 直接返回 `undefined`——已声明的订阅与已批准的授权都不能绕过。
  真实 Electron／配对 Web 验收完成后才把该事件标为可用。

### 两种交付链路的差别

- **桌面 `desktop-continuous`**：附件换代让旧租约失效，新连接重新签发绑定并重新订阅；`sequence`
  从 1 重新起算（订阅内帧号），`revision` 接着会话序号。不带 `observedRevision`，因此不强制
  重新查询——重新取页由插件自己决定。
- **手机 `web-remote-replayable`**：重连时把上一次交付的 `revision` 作为 `observedRevision`
  回填；相等即继续，不等（或不可信）则 `requery: true`，且不补发错过的格。
- **装配现状**：面板协议目前不携带水位，面板重开按新订阅处理（`requery: false`，插件挂载后自己
  读一次）。`observedRevision` 已由 `retain` 暴露并有自动化覆盖，水位一旦上线即可直接接。

## 不在这个切面

- **不读**正文、不解析条目、不发快照或水位、不做重放缓冲、不轮询会话表。
- **不为冷会话**建立订阅或启动 Agent、扩展、runner、MCP；冷历史仍只经既有直读入口按请求读取。
- **不做**增量读取、用户选区、跨会话聚合与通知里的任何会话事实。
- **不发布**事件：`session.history.changed` 保持 `supported: false`，验收记录回写后再单独决定。
- 不改 `tasks.md` 勾选状态。
