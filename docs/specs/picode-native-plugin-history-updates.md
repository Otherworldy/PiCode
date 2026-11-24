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

| 文件                                                                                | 职责                                     |
| ----------------------------------------------------------------------------------- | ---------------------------------------- |
| `apps/picode-cli/packages/bootstrap/src/picode-protocol-v4/native-plugin-history-update-publisher.ts` | owner：序号空间、授权订阅租约、背压与断档判定 |

## 选择的范围：runner 事件足够，不需要快照或增量

历史页已经带着绑定查询、分支代次与前缀指纹的游标（`plugin-session-history.ts` 所有）。因此通知
只需要触发「重新查询」，不需要第二份数据面：

| 候选交付            | 是否采用 | 理由                                                                     |
| ------------------- | -------- | ------------------------------------------------------------------------ |
| 只有序号的失效事件  | 采用     | 有心跳语义的「变过」就够；断档一律退化为重新查询                          |
| 快照 + 增量 delta   | 不采用   | 与既有历史游标重复；插件已能按游标续页或重新查询                          |
| 重放缓冲 / 水位续传 | 不采用   | 失效可以合并，续传没有语义；跨代次的旧序号一律要求重新查询                |
| 通知里带条目或正文  | 不采用   | 会把权限、截断与游标语义复制到第二条路径上                                |

桌面 `desktop-continuous` 与手机 `web-remote-replayable` 共用同一份「只有序号」的事件：两条链路
的差别只在重连时由调用方回填上一次看到的序号，由 owner 回答「要不要先重新查询」。这也是本切面
不新增 runner 帧的原因——帧、租约与接线属下一步的 runner 切面，owner 侧先定死语义与边界。

## 数据流

```text
活会话历史已提交（会话投影 / 会话存储的提交点，owner = CLI Host）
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

| 动作        | 行为                                                                                     |
| ----------- | ---------------------------------------------------------------------------------------- |
| `publish`   | 该会话序号 +1，并对每个订阅 `flush`；返回是否前进（冷会话返回 `false`）                  |
| `deliver`   | 只在没有在途帧时调用，参数是 `{ sequence, revision }`；返回 `false` 或抛错即关闭该订阅    |
| `ack`       | 只承认当前在途 `sequence`；成功后立刻发待发那一格，不匹配的 ACK 不释放槽位               |
| `release`   | 幂等关闭，之后的 `publish` 不再交付                                                      |
| `close`     | 会话结束/变冷：丢弃序号并关闭该会话全部订阅，幂等                                        |
| `dispose`   | 装配换代/宿主退出：关闭全部订阅                                                          |

- **一格在途 + 一格待发**：在途未 ACK 期间到达的失效只覆盖待发那一格，旧值被新值覆盖，不排队、
  不按超时重发。跳号表示中间那些失效已被合并，不代表丢事件。
- **序号属于活会话**：`sequence` 是每个订阅内的连续帧号（从 1 起，仅用于 ACK 配对），`revision`
  是该会话已提交失效的序号。会话关闭后再次变活是新的序号空间（从 0 重新开始），旧序号不再有意义。
- **无载荷空间**：交付参数只有两个数字。订阅对象不暴露会话 ID、绑定 ID 或工作区，插件拿不到
  用来跨会话拼页或枚举的字段。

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
  且不补发错过的格。
- 撤权与换代：订阅后撤权、附件换代、装配换代时不再交付；订阅时已撤权按 `plugin_authority_revoked`
  拒绝且不建立租约；会话工作区与绑定不一致按 `history_workspace_mismatch` 拒绝。
- 释放：`release()`、`close()`、`dispose()` 幂等，之后不再交付；一个订阅抛错不影响其它订阅。

## 不在这个切面

- **不新增** runner 帧、不改 `runner-wire.ts` 与 `native-plugin-ui-runner.ts`、不登记目录事件 ID：
  帧、runner 租约与接线属后续 runner 切面；本切面只交 owner 与订阅租约。
- **不读**正文、不解析条目、不发快照或水位、不做重放缓冲、不轮询会话表。
- **不为冷会话**建立订阅或启动 Agent、扩展、runner、MCP；冷历史仍只经既有直读入口按请求读取。
- **不做**增量读取、用户选区、跨会话聚合与通知里的任何会话事实。
- 不改 `tasks.md` 勾选状态。
