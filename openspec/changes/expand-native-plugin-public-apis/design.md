# 原生插件 API：设计与交付边界

## Context

范围索引见 [proposal.md](proposal.md)。以下是基线 `724b555b` 的源码证据，不是新 API 已经发布的声明：

| 当前入口 | 与设计有关的事实 |
| --- | --- |
| [作者 helper](../../../apps/picode-cli/packages/plugin-sdk/src/gui.ts)、[清单解析](../../../apps/picode-cli/packages/plugin-sdk/src/native-ui/parse.ts)、[能力目录](../../../apps/picode-cli/packages/plugin-sdk/src/native-ui/catalog.ts) | helper 没转发解析器已接受的四个字段；能力、事件和表面有各自目录，目录标识不等于当前附件已装配。 |
| [GUI runner 装配](../../../apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-gui-runners.ts)、[事件接线](../../../apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-runtime-runner.ts)、[附件限制](../../../apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-attachment.ts) | 通用 runner 的非 app 分支签发 workspace 绑定，历史订阅还检查旧槽位 `session.panel`；仅删字符串条件不够。真实远端工作区被本地原生插件入口拒绝。 |
| [会话元数据写](../../../packages/services/src/plugin-session-metadata/app/sessionMetadataWrites.ts)、[CommandInbox](../../../apps/picode-cli/packages/bootstrap/src/picode-protocol-v4/command-inbox.ts)、[GUI job](../../../apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-jobs.ts) | 创建任务记录、输入接纳、Agent 执行终态是三个事实。Inbox 已按会话串行并按精确 command 查询持久证据；GUI job 用内存 Map，默认限时 90 秒、结算后保留 5 分钟。后者不能用作重启后的执行凭据。 |
| [页面桥](../../../packages/ui/src/native-plugin-page/domain/guiBridge.ts)、[输入框](../../../packages/ui/src/v4/ConversationComposer.tsx)、[提及选择](../../../packages/ui/src/native-plugin-gui/components/PluginMentionHost.tsx) | 桥已有调用、订阅与外观消息。当前提及选择通过窗口事件传给输入框，提交时拼接 payload；只有新增类型而不改这条发送路径会造成重复交付或串草稿。 |
| [私有文档](../../../apps/picode-cli/packages/adapters/src/plugins/settings/storage.ts)、[模型补全](../../../apps/picode-cli/packages/pi-host/src/native-plugin-model-complete.ts)、[自动化](../../../packages/services/src/session/automationService.ts) | 已有文件锁/原子替换、受控单轮补全以及手动运行领域入口，缺的是条件版本、对象响应及受限调用者契约，不是三个新的存储或执行服务。 |

延续 [原生平台提案](../add-native-plugin-platform/tasks.md) 的历史、交互、设置及导航切面；以[统一 GUI Bridge](../unify-native-plugin-gui-platform/specs/plugin-gui-bridge/spec.md)、[动态工具策略](../add-session-mode-plugin-platform-and-plan/specs/dynamic-mode-tool-policy/spec.md) 和现有 [工作区启动约定](../../../docs/specs/picode-native-plugin-startup.md) 为基线。本变更不勾选、改写或归档这些变更的待办。

## Goals / Non-Goals

- 一个公开操作只走一个领域提交入口。SDK 可消除重复代码，但不能制造额外权限或第二份状态。
- 可先交付页面 SDK、工具可见性或首发引用；受控执行和可恢复回执则必须一起验收，不能只发布一个 `send()`。
- 不开放任意插件间调用、shell、Git 写、全盘监听或任意 Session 枚举控制；不做 OS 进程恢复、工作流数据库、DAG 编辑器或宿主组件库。既有同包 Pi Extension 的原生扩展机制不在替换范围。

## Decisions

### 1. 能力按目标协商，操作按次鉴权（A01–A04，贯穿后续接口）

静态目录回答“此契约认识什么”；运行时查询回答“我的这条路能否用”。请求只接受本插件的声明 ID、操作/事件版本；插件、工作区、安装摘要、附件、表面及会话来自可信绑定。按 `workspaceIdentity?.trim() || workspacePath` 隔离；文件 IO 使用 `workspacePath`。远端标识及 `remoteSessionId` 贯穿路由判断，禁止按同路径本地回退。

会话级页面的资源包仍可共用，但实例按 Host 附件、工作区、贡献及实际挂载的会话区分。关闭一页不得关闭另一会话的实例；会话目标在打开时冻结，查询不接收页面自报的 `sessionId`。旧客户端缺少会话目标时只展示，不把工作区的显示绑定升级为会话能力。

页面的检查同时覆盖自身直接端口和通过同一贡献已声明动作能使用的 runner 端口。后者以本次装配用于实际派发的处理器为证据，检查动作的全部要求；不创建绑定或启动子进程来补齐证据。安装、附件、会话租约任何一项与证据不符都不能报可用。工作区页面挂在聊天内时，打开请求中的聊天仅区分派发上下文，不充当会话能力租约。普通调用保留会话扩展 → 工作区扩展 → 自身 runner 的顺序；作业走原有 runner 路径。查询与派发读取同一路由事实。

不可用原因按不泄露信息的顺序判定：不属于自己的声明不探测；协商契约、客户端/路由与绑定；核对授权，再判断手势等前提。失效绑定只报告需要重新绑定。正式写入、立即交付结果和推送事件分别复核；不把查询缓存当授权。新写操作有独立能力声明；扩展旧读/写形状用版本或特性协商，不把新字段强塞给旧严格校验器。

| 发起端 / 目标 | 行为 |
| --- | --- |
| Desktop / 本地工作区 | 按实际装配提供能力；桌面连续流断开后走重新绑定/权威读取，不为桌面制造手机式重放队列。 |
| 已配对 Web / 桌面本地工作区 | 只连接已有 Host attachment；按 `web-remote-replayable` 水位或快照恢复。不能用桌面的手势、焦点、系统文件权限或关页前的租约。 |
| SSH/远端工作区，或未认证/未配对的 Web | 本次不开放其原生执行；请求在入口明确不可用或未认证。若旧宿主连查询入口都没有，SDK 区分“未知/不支持查询”与“可用”。 |

作者 helper 输出后跑原解析器；不复制字段组合规则。新增 `@picode/plugin-sdk/page` 纯浏览器子入口，以 `connectPage()` 封装已有页面握手和 MessagePort（含已有 job 适配）；按实例和 requestId 清理等待，重新挂载不重发旧操作。对比方案是让插件直接引用宿主页面组件，会把 React、平台实现与权限混入公开契约，因此不选。

会话 runner 的 cache key 和 binding 都需区分会话及附件代次，用实际 session-scope 和已授予的 `session.read` 连接历史 publisher。通知继续只有序号/修订；不恢复旧槽位，不把 `session.panel.run` 这样的既有能力 ID 当作挂载点。为 `session.status.changed` 验证真实生产者、状态读取与断连释放：没有生产者的路由报告不可用。历史通知不是执行日志。

```text
可信 UI 的真实挂载（含被动表面）→ 当前附件上的 Host → 活会话/安装授权 → 既有 runner、history publisher
  同一目标首个挂载持有观察，最后一个释放；目录、快照和恢复轮询只读，不会激活
  Desktop 连续连接 / 配对 Web 的新代重新挂载 → 重新核验、重新取页（不回放正文）
```
挂载生命周期是 Host 私有协议而非 iframe API；旧 Host 的未知方法不回退到业务动作。

### 2. Session 所有者签发执行引用，工作流留在插件（A05–A07）

建议的作者调用面如下；名称表达契约，能力声明和权限仍分开。workspace runner 是可独立使用的入口，页面通过自己的已声明动作调用，不直接拿内部 Session 客户端。

| 调用 | 输入与结果的边界 |
| --- | --- |
| `sessions.create / bind` | 创建受控会话或由用户将所选会话交付此插件；返回 `sessionRef` 及被允许的操作范围。创建同样关联动作键；明确绑定不会转移 Host 的会话所有权。 |
| `executions.submit / lookup` | 输入为会话引用、有界用户任务、幂等键；提交返回 `executionRef`、接纳阶段与可追查窗口。lookup 只查相同安装身份、工作区、会话及键的事实。 |
| `executions.get / wait / changes / cancel` | 按执行而非会话读快照、等后续状态、从水位续读或请求取消。最终结果绑定本次执行的输出/受限引用；不包含相邻用户 turn 或工具原始参数。等待取消只取消等待。 |
| `decisions.present / get / listPending / withdraw` | 插件登记和查询自己的业务键、版本、摘要、选项；仅经宿主管理的真实用户操作结算。会话交互挂起和人工决定的生命周期独立。 |

技术分工与接纳顺序：

```text
Plugin step --> authorized sessionRef + attemptKey --> Session owner
                                                        |
                                        persist executionRef + commandId
                                                        |
                                              CommandInbox admission
                                                        |
                                     Pi session --> correlated turn/outcome
                                                        |
                                durable receipt / resultRef / event cursor
                                                   |             |
                                       Desktop continuous   Web recovery

User on either client --> decisionRef + expectedVersion --> decision owner (CAS)
                                                                  |
Plugin Run <-- reconcile receiptId <-- persisted choice <---------+
```

- **已确认的原库迁移**：由 CLI 的 `SqliteSessionStore` 在既有迁移事务内追加插件操作回执与人工决定表。执行表不以 session 外键为创建前提，唯一键是工作区、安装实例、插件组成的所有者及尝试键；单个命令的登记先于派发。只保存不透明引用、摘要、命令/回合关联和序号，不复制提示词、结果正文或凭据。决定另存业务键、版本、内容和一次选择，不附着到会话输入队列。没有这些端口的 Host 不提供能力。降级前停写并备份原库，保留索引只读对账；恢复后绝不扫描重发。
- **事件次序**：

```text
已认证客户端 → 核对此次动作及安装 → SQLite 唯一登记 → CAS 标记可能派发 → CommandInbox
查询或重启  → 核对新绑定 → 原引用 → 读精确 command / turn → CAS 更新回执（不派发）
人工选择    → 核对绑定与预期版本 → 同库事务保存一个决定 → 插件重读并自行推进
```

- **执行数据**：在拥有 Session 的 Host 侧保存作用域映射、输入摘要、稳定 commandId、有效期及已证实终态；尽量引用会话已保存的输入/输出证据，不另存整段对话。命令登记和接纳关联必须先于确认回执；command 已存在即查询。崩溃落在“已登记、可能已派发、终态未持久”之间，只对账原 command/turn；无法判定用 `unknown`（后续查证可收敛），不自动重发。这是回执索引，不是可执行的任务队列。
- **幂等与保留**：同一目标和操作的键绑定规范化输入摘要。有效期内拒绝同键异参，保留窗口和 `expiresAt` 对作者可见；首发使用带期限的请求键/票据，过期的原键不能因索引已清理就变成新请求。未结算的记录不得因普通 LRU 淘汰而允许重入；明确新尝试使用新键。执行取消必须核对原队列项/活动 run 与 owner lease；已开始的文件或外部副作用不承诺回滚。
- **持续访问**：持久引用不是 bearer token。读取或取消都需新鲜有效的授权和会话范围；兼容升级后也须重新校验当前安装承接该引用的资格。重装、禁用、撤权或安装来源变化不能借旧引用取得数据。当前阶段、可交付结果、过期及待核实分开表示。
- **人工决定**：决定所有者以“插件 + 工作区 + 业务键 + 版本”原子保存一次选择。插件的 Run 只保存 `decisionRef`、已消费的回执和当前 Attempt；无须跨两个存储假装有分布式事务。插件在重新开页/启动后先查回执，再以稳定尝试键提交下一次执行。拒绝旧版本、重放不执行下一步。持久决定不隐式创建 `reviewHold`，不授予工具权限；`picode-process` 仍仅拥有进程与日志。

### 3. 私有资源按实际所有者处理（A08–A13、A16、A18）

| 能力 | 采用的边界及取舍 |
| --- | --- |
| A08 宿主内定位 | 已授权读/选择可以签发带种类和版本的 `resourceRef`，只从冻结目标的用户动作调用 `navigation.open`。Host 验权，发起客户端短时复核上下文、定位并回执。既不广播焦点，也不复用打开系统应用的意图。 |
| A09 运行一次 | 已建立的真实手势、选中任务及新增的运行授权进入 `AutomationService.runNow`；手动 run 领取与动作键关联在同一领域事务提交，后续查询使用现有运行投影。不从插件派发程序绕过调度策略或另存一份状态。 |
| A10/A11 基线与监听 | Git reader 增加严格的 `{view:"head"}` 分支，来自现有工作区 Git 所有者。路径事件按已批准前缀先过滤再合并，监听前和交付前皆核对真实包含关系。有限批次溢出为 reset；无路径 `workspace.changed` 保持原义。需把实际 changes 端口传到 runner，不能靠声明事件模拟接线。 |
| A12 工具展示 | 现有会话工具所有者保存按插件分区的“期望可见集”，区分未声明、显式空集及装配未就绪，使用 Pi 注册来源确认归属，在下一次模型请求前合成有效工具。执行拦截仍独立；不把模式策略改造成第二套工具注册表。 |
| A13 分支快照 | 将本插件标识、逻辑键、会话归属、schemaVersion、写入/清除记为命名空间下的 Pi 自定义条目。沿活动分支父链找最近匹配；切分支令旧写标记失效，fork 不默认继承；不新建第二棵会话树。已有插件可自行一次性读取并迁移自己的旧条目。 |
| A16 私有 KV | 使用现有插件/实际工作区文件锁和原子替换：在锁内复核授权、比较持久的文档世代与变更令牌、一次替换值和版本。首次读取旧映射获得稳定初始版本；每次有效内容变更更新令牌，不能只用内容哈希（A→B→A）。现有无条件写同样经过这一路径；通知不作 CAS 令牌。 |
| A18 激活 | 复用工作区 runtime authority 的准备与退休边界。只有声明了打开/恢复激活且已启用受信的插件获得回调；owner 在同一代次合并并发原因，每次尝试有界且可取消。常驻资格不是无条件后台重试，跨 Host 副作用由插件以自己的检查点核实。 |

### 4. 客户端不成为已接纳输入的所有者（A14、A17）

```text
provider.search --> lightweight candidates
trusted selection --> resolve/preview(version) --> specific draft
user send --> freeze references + revalidate --> CommandInbox accepts
                        |                                |
                   invalid: keep draft              deliver once
```

把原生插件提及选择定向到具体 workspace identity、draft scope 和目标 Session（若有）；避免未给 sessionId 时回落到不相关的活动会话。新格式在共享 submission/input intent 添加版本化的类型，不伪装为普通文本、URL 或已有共享会话导入。Host 在接纳边界固定已预览的有界载荷并保留来源；没有同版本内容或权限失效时不发送，不替用户无声刷新。UI 的乐观清理仍跟本次草稿版本，失败或切换不会擦掉新编辑；旧 provider 只走原路径。

快捷键使用插件稳定命令 ID 加安装命名空间，经现有设置服务保存；合并现有冲突、焦点/IME 和平台保留键规则，执行仍经同一个已冻结目标的命令面板动作。兼容原来的提示字符串，不从包中自动注册系统级加速键。

### 5. 模型补全保持一次请求、一次计费边界（A15）

沿现有模型补全闸门增加结构化请求/响应形状，而不启 Session 或在 SDK 内循环修复。首版支持根对象、具名属性、必填字段、有限嵌套对象/数组及标量；拒绝外部引用、递归、可执行校验器和未支持关键字。发布与 Host 一致的 schema/响应预算。优先用支持结构化输出的模型；Host 仍验证完整对象。不可用、非法 schema、模型输出无效、供应商故障和取消分别建模；不返还无效结果冒充补丁。

结构化提及的交接顺序：`Composer 冻结选项 → 已认证 GUI 附件绑定既有 commandId 和正文 → V4 CommandInbox 去重 → 原附件/安装重核并重读确切版本 → 唯一 input intent → Pi`。桌面连续连接与配对 Web 使用各自附件；交接在 Host 重启或附件换代后失效，不在 GUI 层保存已接纳队列。

## Risks / Trade-offs

- **接纳记录与外部副作用无法做单一事务** → 只承诺不自动重跑和可查证；通过接纳前、已入队未回执、执行中、已结算未送达四个故障点验证，不承诺任意命令恰好执行一次。
- **事件与持久数据混淆** → 历史/文件通知是失效信号；执行游标只跟踪本次执行，过期回快照。断线重连、分支切换、撤权、同路径不同身份都测；日志只记录稳定码和必要的相关 ID，不含模型输入、正文、绝对路径或凭据。
- **新存储格式与旧二进制并发写** → 不双写两个权威文件。读旧格式、在锁内迁移；启用版本化写之前确保同一存储根所有写入口理解该格式。若无法隔离不兼容的旧写者，则不宣告条件写支持，避免静默降级。
- **监听、激活和大 schema 放大开销** → 对准入、条目大小、速率、并发和等待设有界预算并发布常量；不因超限启动新的 runner、自动重试模型或把部分数据当作完整结果。

## Migration Plan

1. **基础纠偏**：先使作者 SDK 与 JSON 等价、接通真实会话观察和按目标探测，发布浏览器子入口。旧页面/raw 帧、旧权限和已有会话历史不迁移。
2. **独立可交付项**：工具可见性、分支快照、草稿引用、模型对象、私有 KV 和命令绑定各自协商/验证，不依赖受控 Session 发布；以 Plan、UI Design、Memory 的用例验证，主仓不硬编码这些插件 ID。
3. **受控执行**：创建/绑定、接纳、重启对账和结果读取作为同一发布门槛；再开放持久人工决定。先在桌面真实安装包验证，再在配对 Web 断线重连及 Host 重启下核实；不可用的路径维持明确拒绝。
4. **按需领域入口**：导航、自动化、Git HEAD、路径通知与显式激活逐项开放；发布前更新 SDK README、中英文能力指南及对应目录。关掉单项路由即可停止新调用；已接受的执行和决定保留只读对账，不自动重跑。
5. **回滚**：优先撤掉宣告/新写，等在途项结算并保留可读回执。涉及持久格式时先停止所有写者并备份，必要时显式导出旧格式再降版；重新升级时使用新文档世代，让缓存令牌失效。不删用户文件、不将新记录交给不识别它的旧写入口。

人工决定的单写者沿用 Session 私有 SQLite 所有者；请求不依赖有活跃 Session。迁移新增独立表，不把请求写进 Pi JSONL、权限审批或运行队列。只读旧版本不会消费新表；回退不删除回执。

```text
插件 runner → 绑定 + 独立授权 → 一次 SQLite 事务（登记/替代/撤回）
宿主页面外层 → 活附件与页面实例 → 已显示版本和选项 → 用户点击
           → 同一所有者按 pending + 版本比较并结算 → 稳定回执
插件重启 → 重新鉴权 → 查询同一回执；推进业务流程不属于宿主
```

自动化所有者的增量迁移已经确认：在 `getTasksIndexDatabasePath()` 指向的原库（`v2/tasks-index.sqlite`）内新增独立动作回执表，在原有手动领取事务内关联运行，不另建数据库。运行历史可以被删，因此不能用运行行的存在性判断是否第一次提交。动作键 24 小时有效，超过期限不再接纳；回滚时先停写并备份，不删除既有运行。
