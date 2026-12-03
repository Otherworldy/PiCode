# 设计：插件市场来源开关

## Context

现状证据（动机见 `proposal.md - Why`）：

- 市场登记只存于目标 Host 的 `known_marketplaces.json`，目录缓存按来源落在 `marketplaces/<id>/marketplace.json`；两者的写入都经 `withPluginStorageLock` 串行提交，但分别是独立文件与独立写入步骤。
- `ensureDefaultPluginMarketplaces` 在 5 个 bootstrap 入口补齐缺失的默认来源（`addedAt: now`），因此"移除记录"不是关闭语义。
- `addMarketplace` 被多个流程复用（`marketplace.ts:348,555`、`bootstrap/src/plugins.ts:606,1642`）：显式添加、目录刷新、默认补齐、配置声明物化、重复登记都会走到同一内部登记流程。
- `resolveEffectiveMarketplaceRecords` 会把 `plugins.extraKnownMarketplaces` 里已声明、未物化的来源合成为临时记录（`createDeclaredMarketplaceRecord`，`useCachedManifest: false`），这类来源没有磁盘登记。
- 来源状态与插件状态分属两套存储：运行时发现只读 `installed_plugins.json`、随应用分发的内置根与官方缓存，从不读市场登记，所以关闭来源天然不会停插件。
- 既有 overview 响应是严格 schema（`zcodePluginMarketplaceSummarySchema`、`zcodePluginsOverviewResultSchema` 均为 `.strict()`），客户端用自身构建的 schema 校验响应，因此"给旧方法加字段"会让旧客户端整体解析失败。
- 仓库已有"新增兄弟方法 + 方法不存在时回退"的先例：`automationCheckTaskBinding` 相对 `automationList` 的回退，只在 `-32601`（`server.ts` 的 `Method not found`）时降级；RPC 通道侧的方法不存在错误来自 `proxy-channel.ts`，序列化只带 `message`/`name`/`stack`。
- 活跃链路为 `PiCodePluginStoreView`/`PluginStoreSourcesDialog` → `pluginManagementStore` → `pluginManagementService` → `picodeAgentService` → `bootstrap/src/picode-protocol/{server,transport-routing}.ts` + `bootstrap/src/plugins.ts` → `adapters/src/plugins/marketplace.ts`。`IPluginsService`/`pluginStore` 已 retired，不得复用。

## Goals / Non-Goals

**Goals:**

- 一份按「Host 存储根 + 来源 ID」寻址的权威开关状态，覆盖默认来源、个人来源与仅声明未物化的来源，且不受内部重新登记影响。
- 门禁集中到少数公共入口，覆盖"有缓存也不得回源"的场景，而不只是在缺缓存时兜底。
- 协议双向兼容：旧方法形状不变，新能力独立暴露，"不支持"有唯一判定信号。
- 状态更新走既有写序列与回执重读，界面不把乐观状态当作事实。

**Non-Goals:**

- 不改插件发现、装配、能力授权与 `installed_plugins.json`。
- 不新增 CLI 开关子命令，不改 `Pi 插件` 作用域与本地导入路径。
- 不做来源级"暂停但不隐藏"的中间态，也不把来源开关做成安装/卸载的替代品。
- 不引入新的协议版本协商机制；兼容靠"新增方法 + 方法不存在即降级"实现。

## Decisions

### 1. 开关状态独立持久化，且只由两种动作改变

在 `pluginStorageRoot` 下新增一份"已关闭来源 ID 集合"，由 adapters 侧的市场模块独占读写：读取走普通文件读取，写入在 `withPluginStorageLock` 内以原子替换提交。它和 `known_marketplaces.json` 是两个独立文件、两次独立提交，**不宣称同一原子事务**；一致性靠"先提交登记，再提交开关"的固定顺序与幂等重读，而不是跨文件原子性。

- **为什么不是 `KnownMarketplaceRecord` 上的字段**：仅声明未物化的来源没有记录（每次读现合成），字段无处落；默认来源被补齐时会重写记录，字段语义会与"记录是否存在"耦合。
- **为什么不放 `plugins` 用户配置**：配置是用户可见、可被工作区覆盖的层，把 Host 全局分发行为写进配置会让一个工作区关掉其他客户端的来源；配置写入的所有者也不是市场模块。
- **状态只能被两种动作改变**：
  1. 显式开关提交（来源 ID + 目标值，重复提交同一值幂等）；
  2. 用户真正移除来源（`removeMarketplace`）且该 ID 不再出现在 `extraKnownMarketplaces` 声明中 —— 视为来源已消失，清除关闭记录。
- **内部重新登记一律保留状态**：目录刷新、默认来源补齐、配置声明物化、重复添加同一 ID 都不得清除关闭记录。这与"新增来源默认开启"并不冲突：只有真正消失过的 ID 再次出现才算新增。
- **配置声明仍在时的移除**：登记被移除但声明还在，来源在投影里依旧有效存在，因此关闭状态保留，重启或再次物化后仍为关闭。
- **未知 ID 处理**：投影时忽略不存在的来源 ID；集合内残留项不报错。

### 2. 单一判定函数 + 明确的判定点（含"有缓存也不得回源"）

adapters 暴露一个只读判定（按存储根与来源 ID 返回是否开启）与一个提交函数（显式目标值，走锁与原子写）。判定点为：

| 判定点 | 行为 |
| --- | --- |
| `getZCodePluginsOverview` 目录投影 | 摘要保留该来源（供来源管理渲染），但其条目不进 `availablePlugins`；关闭期间不把它的过期刷新失败作为诊断上报 |
| 商店信息 join（已安装详情用的 listing） | 跳过已关闭来源，避免 UI 拿关闭来源的旧 pin 展示 |
| `resolveMarketplaceRefreshTargetIds`（全量刷新） | 过滤已关闭来源，其余按既有选择范围与失败规则处理 |
| `updateZCodePluginMarketplace` 显式单源 | 已关闭则返回明确诊断，不发起请求 |
| `materializeDeclaredMarketplaceForExplicitAction` | 已关闭则拒绝物化（声明来源不因显式动作被拉取） |
| `ensureMarketplaceManifestAvailable` | 关闭时抛明确的"来源已关闭"错误；覆盖安装、预览、校验、详情兜底的常规路径 |
| `validateMarketplacePlugin` / 安装与预览入口（`installMarketplacePlugin`、`previewMarketplacePluginInstall`） | 关闭时在入口拒绝，不解析包来源、不写安装记录 —— 已有目录缓存也不放行 |
| `resolveDependencyClosure` / `resolveDependencyClosureFromManifest` | 依赖来源关闭时按同一错误结束，不读其清单，即使缓存存在 |
| `describeMarketplacePlugin` | 已安装副本优先不变；无本地副本时不再回源，直接返回关闭诊断 |
| 新地址登记校验（`validateMarketplaceSource` / `addMarketplace` 的 dryRun） | 尚无来源 ID 时保持既有校验语义；一旦识别出已关闭的同 ID，按来源已关闭结束，不物化 |
| CLI `plugins marketplace add|remove|update` | 复用同一 Host 函数，因此自动继承门禁；不新增命令 |

- **为什么 `ensureMarketplaceManifestAvailable` 仍是主闸**：它是安装、预览、校验、详情兜底的共同入口，一处拦截即可覆盖多数路径，且不需要给调用方开旁路开关。
- **为什么还要在安装/校验入口再判一次**：主闸拦的是"获取清单"，而"已有缓存"时清单可能根本不触发主闸；关闭语义要求连缓存指向的包来源也不能用来安装或校验，因此入口判定与主闸必须同时存在。
- **允许的读取**：已安装副本（`installed_plugins.json` + 缓存目录）继续可读，用于已安装插件详情、配置、启停、卸载与恢复。
- **替代方案**（在每个调用方各加一次 if）会产生大量重复判断且容易漏掉新增入口，故集中为判定函数 + 上表入口。

### 3. 协议：新增只读方法与写入方法，既有形状一律不动

- **不改** `zcodePluginMarketplaceSummarySchema` 与 `zcodePluginsOverviewResultSchema`，也不给 `plugins/overview` 响应加字段 —— 这样"旧客户端 + 新 Host"天然可用。
- 新增只读方法 `plugins/overviewWithSources`：参数与 `plugins/overview` 相同；结果为既有 overview 字段**原样**外加**必填**字段 `marketplaceSources: [{ id, enabled }]`（该方法返回缺失该数组即为协议错误；空数组表示没有已登记来源）。目录构造与门禁复用同一个 Host 函数，只是一次返回两份投影，不产生第二份权威状态。`marketplaceSources` 缺席只出现在服务层对旧 Host 的降级：回退旧方法后返回旧形状结果。
- 新增写入方法 `plugins/marketplace/setSourceEnabled`：参数 `{ workspace, marketplace, enabled }`，返回最小回执 `{ marketplace: { id, enabled } }`（新增独立 schema，不改既有 mutation 结果 schema）；界面在回执后再读一次 `overviewWithSources` 作为显示事实。
- 命令注册四处：`packages/shared/src/picode-protocol/index.ts`、`bootstrap/src/picode-protocol/server.ts`、`picodeAgentService.ts`、`transport-routing.ts`（写操作分类只包含 `setSourceEnabled`，读方法仍走 observation 旁路）。按协议规则同步 `packages/shared/src/picode-protocol-v4/`。
- **服务层**：`pluginManagementService` 新增 `getPluginsOverviewWithSources`。Host 侧实现调用新 agent 方法；若 agent 返回 `-32601`（旧 CLI），降级调旧方法并返回不带 `marketplaceSources` 的结果，把"agent 不支持"归一化为"没有来源状态"，不让异常穿透到 UI。
- **"不支持"的唯一判定**：新增共享谓词 `isMethodNotFoundError`，识别 agent 的 `code === -32601` 与 RPC 通道的 `Method not found: <name>`。只有该谓词为真才隐藏开关；超时、断线、校验失败、目标未就绪一律按普通错误呈现并保留已有目录。
- **替代方案**：(a) 单独查询命令只返回来源列表 —— 被否，需要两次往返且容易与目录投影时间点不一致；(b) 给旧响应加字段、或给旧请求加版本参数 —— 被否，`.strict()` 在"旧客户端读新响应"与"旧 Host 读新请求"两个方向都会整体失败。

```text
兼容矩阵（读目录）
旧客户端 + 新 Host : 仍调 plugins/overview      -> 旧形状 + Host 门禁生效   OK
新客户端 + 新 Host : 调 plugins/overviewWithSources -> 目录 + 来源状态     开关可见
新客户端 + 旧 Host : 新方法报"方法不存在"        -> 回退旧方法             开关隐藏
新客户端 + 旧 Host : 其它错误（超时/断线）       -> 报错 + 保留旧目录       不隐藏、不改写状态
```

### 4. 时序与在途语义

```text
用户拨动开关（PluginStoreSourcesDialog）
  └─ pluginManagementStore.setSourceEnabled(id, desired)     [操作态，不是事实]
        └─ pluginManagementService.setMarketplaceSourceEnabled
              └─ picodeAgentService（schema 校验，写队列）
                    └─ Host server.ts 派发
                          └─ bootstrap setZCodeMarketplaceSourceEnabled
                                └─ withPluginStorageLock
                                      ├─ 读关闭集合
                                      ├─ 写入显式目标值（同值幂等，原子替换）
                                      └─ 返回 { id, enabled } 回执
        └─ 回执后重读 overviewWithSources                  [界面以此为准]

读取链路：list / overview / overviewWithSources / capabilities / describe 走 observation 旁路
写入链路：setSourceEnabled 与既有市场写操作共用串行队列
```

- 关闭提交完成后**新发起**的操作受门禁约束；此前已被接受的刷新、安装、更新按既有序列跑完。这里刻意不承诺"立即中止"，与"不靠超时掩盖同步"的原则一致。
- **关闭前已打开的安装预览**：预览已在关闭提交前完成，但最终确认发生在关闭之后，因此确认必须被拒绝；这也是"门禁在入口判一次、提交时再判一次"的原因。
- **幂等**：重复提交与当前一致的目标值合法并返回同一结果，不算冲突。真正被丢弃的是**已失去归属**的响应：目标切换、上下文换代或较新的请求已产生回执。
- UI 侧沿用 `runWorkspaceOperation` 的 `contextGeneration` / `readGeneration` 守卫与 `operationId` 忙碌态。

### 5. UI 位置与呈现

- 开关放在「插件来源」管理弹窗每行，与刷新、移除同排；官方来源没有移除按钮，但必须有开关。
- 可安装视图的来源 chips 只渲染已开启来源（关闭来源的 refresh 按钮无对象，避免出现无法提交的控件）；已安装视图与详情抽屉保持原样。
- 文案走 `zh-CN`/`en-US` i18n，新增"来源已关闭""关闭后该来源不再刷新，已安装插件不受影响"等说明；排版使用 `text-ui-*`。
- 自动刷新：`PiCodePluginStoreView` 的 effect 只对已开启来源调用 `claimMarketplaceAutoRefresh`（依据 `overviewWithSources` 的来源状态），避免为关闭来源占用节流占位。
- 开启后的呈现顺序：先投影有效同源缓存（立即可见），再按既有节流/手动刷新拉新；点击开关本身不触发强制联网。

## Risks / Trade-offs

- **[旧客户端严格解析]** 若把来源状态塞进旧响应会整体失败 → 用新增只读方法承载，旧方法与既有 schema 一字不改（见决策 3 的兼容矩阵）。
- **[跨服务"方法不存在"判定依赖文案]** RPC 通道只序列化 `message`/`name`/`stack`，旧 Host 缺新服务方法时拿不到 `-32601` → 计划把该方法不存在错误补上 `code: -32601` 并在序列化中保留，同时保留按 `Method not found:` 文案的后备识别；两种信号都只用于"隐藏开关"，不改变数据。
- **[开启后被自动刷新节流挡住]** 关闭期间不刷新，`lastUpdated` 仍是旧值，开启后 10 分钟窗口可能跳过自动刷新 → 缓存投影已让条目立即可见；需要立即拉新时用户可点单源刷新。
- **[关闭集合与登记不一致]** 手工编辑存储、并发写入或残留 ID → 投影忽略未知 ID，写侧统一走锁与固定提交顺序；测试覆盖残留与并发。
- **[在途操作照旧完成]** 关闭后仍可能看到一次已接受刷新的结果落地 → 以回执后的重读为准；界面不显示"已立即停止"的承诺文案。反过来，关闭后新提交的预览确认会被拒绝。
- **[缓存被外部清理]** 来源开启但目录缓存缺失 → 呈现待刷新/既有刷新失败状态，不误报成"已关闭"。
- **[移除与声明并存]** 配置声明仍在时移除登记，来源仍算存在 → 关闭状态保留，避免"移除即重置"被当成绕过。

## Migration Plan

1. 无数据迁移：缺失的关闭集合等价于全开，桌面与配对客户端升级后行为不变。
2. 灰度顺序：Host 侧（adapters 判定 + 新协议方法）先落地，旧 UI 继续按旧方法读取且已受门禁约束 → 服务层新增读方法 → UI 再暴露开关。
3. 回滚：UI 回退后不再调用新方法与开关；Host 回退后忽略关闭集合文件，来源恢复全开。全程不触碰安装记录与授权文件。RPC 错误补 `code` 属向后兼容的新增字段，回退后旧代码仍按 `message` 工作。

## Open Questions

- 来源行在关闭态是否需要展示"上次更新时间"的灰显文案；不影响判定与任务拆分。
