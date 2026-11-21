# PiCode 原生插件能力（V1）

状态：已实现能力契约与宿主仲裁；样包验收与真实发布件验收分列（见文末矩阵）。

## 范围

在 PiCode 插件清单 `.picode-plugin/plugin.json`、市场安装链、PiCode 私有数据目录和 `UI_PLUGIN` 页面之上，增加**版本化、按能力授权**的宿主接口。插件作者不需要 Pi `ExtensionAPI`，也不需要在宿主进程内加载 `.cjs`。

非目标（V1 明确不给）：

- 不复刻 Pi 扩展 API，不恢复 `.cjs` Agent 加载器，不开放 Pi 事件总线。
- 不给运行时工具替换；`toolPolicy` 只收紧，不能替换实现或放宽审批。
- 不给任意 TUI/worker/API 注入、通用 KV、原始模型请求/headers、密钥容器、包管理控制。
- 不把能力授权描述成 OS 沙箱。插件 MCP 服务以本机用户身份运行，拥有该用户已有的文件/进程/网络权限。
- 不自动迁移任何现有 Pi 包；现有 UI 设计模式（`pi-host/src/ui-design-mode.ts`）与 `pi-processes` 专用桥（`pi-host/src/pi-process-bridge.ts`）并行保留。

## 所有者与事件顺序

```text
市场安装（adapters/marketplace，持 pluginStorageLock）
  → 安装记录 installed_plugins.json（唯一权威）
  → 安装树摘要 installDigest（首次激活前核验）
  → 能力授权 plugin_capability_grants.json（唯一权威，插件 id + 能力 + epoch）
  → 会话创建：按授权 + 摘要复核装配能力（不匹配 → stale，不装配）
  → 插件 MCP 服务连接（Pi 持有，宿主在 transport 上复用同一连接）
  → 宿主仲裁：模式 / 工具门禁 / 队列 / 预算
  → V4 投影：Desktop 连续推送；手机按位点恢复
正式撤销 → 持久化新 epoch → 目标 Host 结算活跃会话的旧绑定及问卷 → 返回管理回执
```

- 授权与安装记录的写者只有 CLI 侧插件管理（`bootstrap/src/picode-protocol/plugins.ts` + `bootstrap/src/plugins.ts`），都在 `withPluginStorageLock` 内。Renderer 只发意图。
- 会话侧不持有可写授权副本；每个请求在应用前比对当前 epoch 与授予集合，不匹配即拒。
- 插件侧传入的 `pluginId`/`sessionId` 不作为身份凭据；宿主从连接绑定推导。

## 安装权限确认

- 设置页从本地 ZIP、目录或市场安装 PiCode 插件时，Host 先预览包和依赖声明的宿主权限。预览期间不写入安装记录、启用状态或授权，也不运行插件。存在权限声明时，设置页列出权限并要求用户在「安装并授权」「仅安装」和「取消」中选择。来源不可授权或宿主尚未支持的权限仍然列出并标明原因。只有来源合格且宿主支持的权限可以授权。没有权限声明时直接继续安装。
- Host 在提交前核对实际安装树与依赖闭包。包内容变化时拒绝旧确认，用户可以重新审阅。确认授权后，按包调用现有授权命令并附上预览摘要。安装完成后授权失败时保留安装并显示授权失败。仅安装不创建新授权，已有授权继续按摘要规则处理。
- 已安装插件的详情直接展示「宿主能力」、权限状态和授权、撤销操作。关闭确认框或切换目标 Host 后，丢弃尚未提交的选择。

```text
设置页选择包 → 目标 Host 暂存并预览权限与摘要 → 用户选择
          仅安装 / 安装并授权 → Host 核对并提交安装 → 按用户选择提交授权 → 重读库存
          取消 / 换目标       → 丢弃预览
```

CLI 与既有协议调用保留原入口。Host 持有库存和授权，设置页只持有当前确认框的预览。验收覆盖本地 ZIP、目录和市场入口，依赖权限、三种选择、内容变化拒绝、已安装详情撤销、目标切换和旧 Host 明确错误。

## 清单契约

- 新的 PiCode 插件在安装包根目录使用 `.picode-plugin/plugin.json`。宿主的发现、校验、市场安装、ZIP 根目录识别和插件同步均支持此路径。内置插件和从市场条目合成的清单使用此路径。
- `.zcode-plugin/plugin.json` 及各入口既有支持的第三方清单路径继续可用。两种 PiCode/ZCode 路径同时存在时选 `.picode-plugin`。主清单有误时，安装和会话加载报告其错误，禁止用旧清单掩盖错误或合并两份清单的字段。
- 清单路径由共享插件契约定义，现有插件适配器负责安装与运行时发现。安装时在缓存落盘前核对所选清单的 `name` 与市场条目一致。插件 ID、缓存和授权记录继续按现有键使用，旧安装目录无需重写。插件主动重新发布为新清单路径时，安装树摘要照常重新计算。
- 验收覆盖仅有新清单、仅有旧清单、两者并存及新清单有误的校验与会话发现，以及新格式 ZIP 安装后按同一清单加载。

`plugin.json` 增加可选 `contributions: { schemaVersion: 1, entries: [...] }`。纯校验在 `contracts/src/plugins/contributions.ts`，IO 与诊断投影在 `adapters/src/plugins/contributions.ts`。

| `kind`           | 宿主版本 | 用途                                           | 关键字段                                        |
| ---------------- | -------- | ---------------------------------------------- | ----------------------------------------------- |
| `command`        | 1        | 命令面板可执行项，触发已声明动作或提交模板     | `title`、`prompt`、`description?`               |
| `prompt`         | 1        | 提示模板，进入命令目录，由宿主决定是否开新回合 | `title`、`prompt`                               |
| `skill`          | 1        | 声明技能根（相对插件根）                       | `path`                                          |
| `ask`            | 1        | 原生问卷/确认（可跨端 continue）               | `server`                                        |
| `status`         | 1        | 命名空间内状态、有限进度、结果摘要             | `server`                                        |
| `mode`           | 1        | 会话模式（独占或可叠加）+ 模式提示段           | `modeId`、`title`、`exclusive`、`promptSection` |
| `toolPolicy`     | 1        | 只收紧：工具 + 规范路径白名单 + 禁 Shell       | `tools`、`pathPatterns`、`denyShell`            |
| `turnSignal`     | 1        | 接收成功/失败信号并请求有限续跑                | `maxContinuations`（0–3）                       |
| `backgroundWork` | 1        | 后台工作项：列表、输出、停止                   | `server`                                        |
| `review`         | 1        | 绑定会话/回合/产物的审查句柄                   | `title`、`resourceUri?`                         |
| `modelCatalog`   | 1        | 提交模型目录候选                               | `providerName`、`server`                        |

规则：

- `schemaVersion` 不是 1 → 全部条目拒绝（`plugin_contribution_unsupported_schema`，error）。
- 条目 `version` 高于宿主表 → 该条按 `required` 处理：`required !== false` 记 error 并跳过；否则 warning 跳过（`plugin_contribution_unsupported_version`）。
- `id` 匹配 `[A-Za-z0-9][A-Za-z0-9_.-]{0,63}`，同插件内唯一；重复记 `plugin_contribution_duplicate_id`。
- 需要动态通道的 kind 必须给出 `server`，且必须是清单 `mcpServers` 里声明的键；缺省时若只声明了一个 server 才取其名。
- 未声明 `contributions` 的旧包行为不变：只有 `mcpServers`/`skills`/`commands` 等既有字段生效。
- 清单自称官方不产生权限：官方身份只认宿主核验的 `zcode-plugins-official` 安装记录。

## 连接命名空间归属

MCP 连接名不含来源（Pi 的 server 表是平铺的）：`pluginMcpServerName(<清单 name>, <server>)` 生成，形如 `plugin_<name>_<server>_<8 位哈希>`。

- 名字必须是 Pi 能接受的形式。Pi SDK 1.5.0 的 `validateMcpServerConfig` 只接受 `[A-Za-z0-9_-]`，早先的 `plugin:<name>:<server>` 在 `registerMcpServer` 就被拒，而该抛错会让整个 MCP extension factory 失败（连其它 server 也装不上）。生成时只保留 `[A-Za-z0-9_]`：Pi 的 `mcpNamespace()` 会把 `-` 折成 `_`，保留连字符等于多一个撞名来源。
- `_` 既是分隔符又可能出现在插件名里，所以末尾补一段由原始身份推导的短哈希：`a_b`+`c` 与 `a`+`b_c` 折叠后拼写相同，仍分得开。
- 授权记录按 `pluginId`（`<name>@<marketplace>`）存，连接名却不含来源，所以一个连接名只允许归一个安装实例：发现阶段按 `pluginId` 顺序登记。已被别的 `pluginId` 占用的连接名不合并进 `mcpServers`，并记 `plugin_mcp_namespace_conflict`（error）；该插件其余组件（技能、命令）照常。同一插件内两个 server 折叠到同名时记 `plugin_mcp_server_name_conflict`。
- `PluginLoadOutcome.mcpServerOwners` 记录连接名到 `pluginId` 的归属。每次创建 transport 时只从 Pi 选中的宿主扩展注册入口取归属，并写入该代 tap。`mcp.json` 覆盖项无插件身份。重载、重连后的新 tap 按当次实际入口确定归属，能力绑定要求 `tap.owner === binding.pluginId`。
- 非归属者的 `ui.surfaces` 同时被丢弃：否则面板会打开别人的连接读到别人的数据。
- `HostedSession` 暴露 SDK 会话的同一份 tap 注册表。Pi 完成 MCP 初始化后，同一代连接只握手一次。握手未完成时动态能力不可用。资源重载在既有队列锁内替换能力宿主，并使用新的绑定装配。旧连接的迟到响应失效，MCP Apps 页面实例按连接代次校验。

## 能力授权

授权文件：`<pluginStorageRoot>/plugin_capability_grants.json`（`version: 1`，按插件 id 存记录）。

```ts
type PluginCapabilityGrantRecord = {
  pluginId: string; // name@marketplace
  name: string;
  marketplace: string;
  scope: "user" | "workspace";
  capabilities: PluginContributionKind[]; // 已授予
  installDigest: string; // 授予时规范化安装树 sha256
  artifactDigest?: string; // 宿主核验过的下载摘要（zip）
  sourceKind: "official" | "zip" | "local" | "cache" | "inline";
  epoch: number; // 授予/撤销每次 +1
  grantedAt: string;
};
```

- **信任资格**：`zip` 是由宿主校验过发布摘要的 ZIP，`official` 是由宿主播种的官方缓存，`local` 是由用户选择并由本地 Host 导入的受管快照。三种来源都需要显式授予能力。市场目录、Git、npm 和 `plugins.dirs` 保留普通能力。ZIP 摘要用于核对内容完整性。详见[本地安装规约](picode-local-plugin-install.md)。
- **授予**：Renderer 只提交 `pluginId + capabilities`；宿主重新解析安装记录与摘要，摘要与授予时不一致则拒绝（`plugin_capability_stale_install`）。成功后 `epoch+1`。
- **撤销**：删除对应能力并 `epoch+1`；已执行外部副作用不回滚。撤销是提交边界：持久化完成才回执，之后旧 epoch 的请求一律 `plugin_capability_revoked`。
- **升级/降级/重装**：安装树摘要变化 → 授权状态变 `stale_digest`，能力不装配，直到用户重新确认。扩权永远需要重新确认。
- **生命周期**：未授权不启动特权入口；若同一 MCP 服务同时提供普通工具，跟随既有启用状态启动，仅拒绝特权方法（`plugin_capability_not_granted`）。
- 授权、页面权限同意、应用数据保留是三种不同状态；同 id 新安装不继承旧授权（`installDigest`/`epoch` 均不同）。

## 运行通道

需要主动通知、反向请求或上报状态的贡献，走**该会话已有的、由 Pi 持有的 stdio MCP 连接**：宿主在 `createZcodeMcpTransport` 处包装 transport（`pi-host/src/mcp-connection-tap.ts`），用独立字符串 id 空间（`picode:<n>`）复用同一连接发送请求、答复服务器反向请求、接收通知。不新起 MCP 服务，不发起第二次 `initialize`，不让插件连入接受任意会话 id 的本地接口。

- 宿主请求插件：`picode/handshake`、`picode/modelCatalog/refresh`、`picode/backgroundWork/stop`、`picode/session/shutdown`。
- 插件请求宿主：`picode/ask`、`picode/review/open`、`picode/continue`、`picode/backgroundWork/upsert`、`picode/backgroundWork/remove`。
- 插件通知宿主：`picode/status`、`picode/progress`、`picode/backgroundWork/changed`、`picode/result`。
- `picode/*` 方法在 Pi 客户端之前被 tap 消费，不下发给 Pi；非 `picode/*` 消息原样透传，Pi 的工具调用、资源读取与 OAuth 行为不变。
- 版本协商：`handshake` 应答必须是 `{ version: 1, capabilities: string[] }`；缺少字段、字段格式错误或版本不等于当前支持版本时，该连接没有动态能力。宿主只启用授权集合与插件声明集合的交集；宿主主动调用（模型目录刷新、后台工作停止）和插件反向请求/通知都必须属于同一代连接已协商的能力，不得只凭绑定声明放行。未授权能力回答 `plugin_capability_not_granted`，撤销后回答 `plugin_capability_revoked`（不是「方法不存在」）。失败码同时出现在 JSON-RPC 错误的 `data.code` 里，插件不需要匹配文案。
- 连接关闭或会话重载使旧 tap 失效。该代连接上的问卷随之结算，迟到结果丢弃。撤销保留标准 MCP 连接。
- 撤销在会话内立即生效：宿主每个请求前用目标 Host 的授权记录复核 `epoch` 与能力集合。复核同时覆盖通知（状态、进度、后台工作变更）：撤销后不再投影。
- 撤销不摘处理器：摘掉后插件下一个请求只能拿到 `Method not found`，与这里的承诺相反。处理器保留，由每请求的授权复核拦住；连接同时被标记为已撤销，**重连后的新连接仍回答 `plugin_capability_revoked`**。
- 撤销发生在插件等待答复期间时，结果回给插件前再核对一次授权：插件收到 `plugin_capability_revoked`，不会拿到成功回执。
- 管理面持久化新授权代次后，在回执前通知同一目标 Host 中绑定该授权记录的活跃会话。Host 通过 `ExtensionUiHost` 主动取消受影响的待答项，沿用 V4 投影送达 Desktop 连续流及手机远控恢复链路。插件即使没有发送后续消息，旧问卷也会结算，在途及后续请求收到 `plugin_capability_revoked`。
- 限流：状态/进度按 key 合并，配额 64 条状态、32 条进度、每秒 20 次事件；超限丢弃并记一次诊断。工作项上限 64。

## 会话宿主行为

- **模式（mode）**：插件模式进入宿主模式表，由 `session-registry` 统一仲裁——Goal 与其他独占模式同时只允许一个；退出只清插件当前提示段，不重写历史。插件不能写会话快照。
- **工具策略（toolPolicy）**：由宿主在 `tool_call` 阶段裁决，工具按稳定注册身份（`pluginMcpServerName` 生成的连接名）识别，不按显示名。路径参数先按路径语义折叠 `..` 并校验仍落在工作区内，再匹配白名单；`denyShell` 拒绝 shell 入口。无法证明约束适用的入口在策略生效期间直接拒绝：`codemode`/`node_repl`/`js`/子代理，以及**其它 MCP server 的工具**（它们能任意读写，不能借道绕过）。提示词不是门禁。
- **回合信号与续跑（turnSignal）**：续跑请求受 `maxContinuations` 预算，预算按**用户回合**重置（新输入入队即重置），端口拒绝不消耗预算。停止、异常、过期、撤销均不续。
- **问答（ask）**：复用 `ExtensionUiHost` pending + V4 `resolveInteraction`，跨端 `web-remote-replayable`；取消后不保留该交互的答复，迟到/重复答复直接丢弃、不进入排队响应；只有成功投递到当前待答项的取消才结束当前扩展命令的后续问答，迟到/未知 ID 不得影响后续命令；已停止会话不重复写答复。
- **状态/进度（status）**：进入 V4 扩展状态与工具展示投影，不接收任意 DOM/JS UI；复杂界面仍走 `UI_PLUGIN`。
- **后台工作（backgroundWork）**：`pluginId + sessionId + workId` 三元组分离归属，走宿主统一工作项与事件队列（`backgroundWorks` 投影），不复用 `processes:*` 私有事件。停止工作不等于停止对话；会话关闭/插件失效执行清理。
- **审查（review）**：绑定工作区、会话、回合与产物版本；关闭不是批准；内容变化需重新审查。
- **模型目录（modelCatalog）**：经 schema 校验后进入宿主模型目录来源表，插件不写 `models.json`、不替换 stream、不访问宿主凭据；撤销只移除自己的贡献。

## 协议与失败语义

- 管理面继续走 `plugins/*`（`packages/shared/src/picode-protocol`），新增 `plugins/capabilities`、`plugins/grantCapabilities`、`plugins/revokeCapabilities`，均带 `protocolVersion: 1`。旧 Host/壳缺方法时返回 `capability: { supported: false }`，UI 显示"不支持"而不假装成功。
- 会话面保持 `unsupported` 语义：Desktop 远端、独立 Web Host、手机对新能力显示不支持；手机远控复用同一 Desktop Host 的投影与问答，不另起 Agent/插件实例，不从手机授权、不打开 `UI_PLUGIN`。
- 失败码：`plugin_capability_not_granted`、`plugin_capability_revoked`、`plugin_capability_stale_install`、`plugin_capability_untrusted_source`、`plugin_capability_unsupported_version`、`plugin_capability_detached`。错误对象同时携带 `data.code`，文案不是契约。

## 兼容与迁移

- 旧清单、旧安装记录、旧 `UI_PLUGIN` 页面无新增字段时行为不变。
- 修正过时描述：`pi-host/SPEC.md` 原文称"插件市场不再作为能力源、`plugins/*` 已删除"，与现状（市场安装链 + `plugins/*` 管理协议已上线）矛盾，按当前实现更正。
- 迁移现有 Pi 包（Plannotator / `pi-models` / `@aliou/pi-processes`）不在 V1 范围；若迁移 `pi-models`，必须先退出宿主 `models.json` 与运行时双写路径。

## 验证矩阵

| 项                                                                              | 证据                                                                                           | 状态                                                            |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| 清单解析、版本/重复/服务器校验                                                  | `adapters/src/plugins/contributions.test.ts`                                                   | 单测                                                            |
| 安装树摘要、路径逃逸拒绝                                                        | `adapters/src/plugins/install-digest.test.ts`                                                  | 单测                                                            |
| 授权/撤销/epoch、来源资格、摘要失效                                             | `adapters/src/plugins/capability-grants.test.ts`                                               | 单测                                                            |
| 管理协议版本与旧壳降级                                                          | `plugins-dispatch.test.ts`                                                                     | 单测                                                            |
| 同名来源的连接名归属、能力不串                                                  | `adapters/src/plugins/mcp-namespace.test.ts`                                                   | 单测                                                            |
| 连接名符合 Pi 的 server 名校验、折叠撞名分得开、CUA 常量不漂移                  | `adapters/src/plugins/mcp-server-name.test.ts`                                                 | 单测                                                            |
| 归属不符的连接不装配、面板不留                                                  | `adapters/src/plugins/ui-surfaces.test.ts`、`pi-host/src/native-plugin-capabilities.test.ts`   | 单测                                                            |
| 撤销覆盖通知与在途结果、撤销后仍回答 revoked、重连保留撤销与归属                | `pi-host/src/native-plugin-capabilities.test.ts`                                               | 单测                                                            |
| 握手字段完整性、协议版本精确匹配、能力交集及宿主调用门禁            | `pi-host/src/native-plugin-capabilities.test.ts`                                               | 单测                                                            |
| 正式撤销回执前持久化并结算待答项，同名来源切换后重新握手与核对归属              | `bootstrap/src/picode-protocol/plugins-capabilities-lifecycle.test.ts`                         | 真实 Pi 会话和 stdio 样包集成测试。跨端实测未验证               |
| 单连接复用（工具/资源/反向请求/通知/关闭）                                      | `pi-host/src/mcp-connection-tap.test.ts`                                                       | 单测（进程内夹具）                                              |
| 会话能力仲裁（模式/策略/续跑/工作项/问答/目录）                                 | `pi-host/src/native-plugin-capabilities.test.ts`                                               | 单测                                                            |
| 样包：问答→状态→模型目录→门禁（真实 stdio MCP 子进程 + Pi 客户端 + tap 同连接） | `pi-host/src/native-plugin-capabilities.integration.test.ts`                                   | 样包已验收                                                      |
| 样包：后台工作停止                                                              | 同上（`picode/backgroundWork/stop` 走同一连接）                                                | 契约已验收；列表/日志/唤醒未接宿主投影                          |
| Pi 会话里的页面读写与工具附页                                                   | `bootstrap/src/picode-protocol/mcp-ui/hostedAccess.test.ts`                                    | 单测已验收（进程内连接）；Desktop 端到端未验证                  |
| 技能贡献进入 Pi 会话                                                            | `bootstrap/src/picode-protocol/pi-capabilities.ts` `nativePluginSkillPaths`                    | 已接线；命令/提示模板贡献仍只在授权列表里可见，未进 Pi 斜杠菜单 |
| 问答跨端、状态/进度                                                             | `pi-host/src/session-registry.ts` `attachCapabilities`（复用 `ExtensionUiHost` + `publishUi`） | 已接线；跨端实测未验证                                          |
| 审查交接、模型目录写入宿主目录                                                  | 端口未接                                                                                       | 未接线（宿主回答 `plugin_capability_unsupported`，不假装成功）  |
| 真实发布件（UI_PLUGIN 页面 + 工具附页）                                         | 需 Desktop + 已发布件                                                                          | 未验证（本文件不含结论）                                        |
| Plannotator 独立审查产物                                                        | 需固定 CLI 版本 + 无 Pi 扩展 profile                                                           | 未验证                                                          |
| 手机远控新能力                                                                  | 需 Desktop + 手机配对                                                                          | 未验证                                                          |
