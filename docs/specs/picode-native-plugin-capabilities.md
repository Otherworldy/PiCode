# PiCode 原生插件能力

原生插件与普通 MCP 是两条独立通道。运行入口、协议与验收详见 [PiCode 原生插件 Host API](picode-native-plugin-host-api.md)。

## 范围

在 PiCode 插件清单 `.picode-plugin/plugin.json`、市场安装链、PiCode 私有数据目录和 `UI_PLUGIN` 页面之上，增加**版本化、按能力授权**的宿主接口。插件作者不需要 Pi `ExtensionAPI`，也不需要在宿主进程内加载 `.cjs`。

非目标（V1 明确不给）：

- 不复刻 Pi 扩展 API，不恢复 `.cjs` Agent 加载器，不开放 Pi 事件总线。
- 不给运行时工具替换；`toolPolicy` 只收紧，不能替换实现或放宽审批。Shell 默认随策略收紧（省略 `allowShell` 即拒绝所有 Shell 入口），只有声明式 `allowShell: true` 且未声明 `denyShell` 的策略才让 Bash 等终端入口回落到会话既有权限闸，供只读调研使用；`codemode` / `node_repl` / `js` / `picode_subagent` 不因放开 Shell 而连带放开。
- 不给任意 TUI/worker/API 注入、通用 KV、原始模型请求/headers、密钥容器、包管理控制。
- 不把能力授权描述成 OS 沙箱。插件进程以运行宿主的用户身份运行，拥有该用户已有的文件/进程/网络权限。
- 不再在宿主内为特定插件硬编码桥接或私有管道（如已废弃的 `pi-process-bridge` / `local-ipc-v1`）；同包 Pi Extension 通过 `.picode-plugin/plugin.json` 的 `piExtensions` 声明并由宿主注入隔离的本插件 GUI Bridge 句柄。
- 会话内计划模式与 UI 设计模式已迁出至通用会话模式插件平台与独立原生插件（如 `picode-plan`、`picode-ui-design`）；主仓不再内建 `ui-design-mode.ts` 或第三方插件进程拦截，隔离页若需预览不可信 HTML 必须声明 `platform.untrusted-html-preview` 并走独立第三 HTTP Origin 离线沙箱。
- 面向工作区常驻插件（如 `picode-memory`）新增四项通用平台原语，主仓不硬编码特定插件或业务路径：
  1. **分层配置能力（`plugin.config.read` / `plugin.config.write` + `pi.gui.readConfig()`）**：读写非敏感 `userConfig`（User 全局默认 + Workspace 覆盖），`plugin.config.write` 仅写 Workspace 层，既有 `plugin.settings.*` 私有 KV 存储语义保持不变；
  2. **路径前缀受限的工作区文件读写（`workspace.files.read` / `workspace.files.write`）**：`workspace.files.write` 强制声明 `pathPrefixes` 并落盘入 `PluginUiCapabilityGrantItem` 与审查界面（扩大前缀即 `review_required`），支持有界 `list` / `readBatch` / 乐观并发 `applyBatch`、逐段 `lstat` symlink 与安全校验、跨 runner 与 `pi.gui.withWorkspaceFileLock` 共享锁及 `workspaceInvalidated` 跨端失效通知；
  3. **受控后台模型补全与长时异步作业（`app.models.complete`、`execution: "job"`）**：`workspace` 贡献可混合只读 `app.models.read`，`app.models.complete`（`scope: "workspace", access: "write"`）共享宿主模型运行时并执行并发=1、速率/字节/60s 超时、撤权/断连立即中止及不含正文的 `info` 审计；长时动作走可取消 `startJob` / `getJob` / `cancelJob` 与 `jobUpdated`（90s runner 租约 + 5 分钟结算保留以支持配对手机断线重连恢复）；
  4. **多插件安全 System Prompt 合并（`picode-system-prompt-coalesce`）**：尾端确定性合并多个插件的 `event.systemPromptOptions.sections`，无动态段落时不强制折叠以保留前缀缓存。

## 所有者与事件顺序

```text
市场安装（adapters/marketplace，持 pluginStorageLock）
  → 安装记录 installed_plugins.json（唯一权威）
  → 安装树摘要 installDigest + 安装实例身份 installIdentity（授权时核验）
  → 能力授权 plugin_capability_grants.json（唯一权威，插件 id + kind/能力 ID + epoch）
  → 会话创建：按授权 + 摘要复核装配能力（不匹配 → stale，不装配）
  → Host 加载声明，或调用已绑定的原生插件入口
  → 宿主仲裁：模式 / 工具门禁 / 队列 / 预算
  → V4 投影：Desktop 连续推送；手机按位点恢复
正式撤销 → 持久化新 epoch → 目标 Host 结算活跃会话的旧绑定及问卷 → 返回管理回执
```

- 授权与安装记录的写者只有 CLI 侧插件管理（`bootstrap/src/picode-protocol/plugins.ts` + `bootstrap/src/plugins.ts`），都在 `withPluginStorageLock` 内。Renderer 只发意图。
- 会话侧不持有可写授权副本；每个请求在应用前比对当前 epoch 与授予集合，不匹配即拒。
- 插件侧传入的 `pluginId`/`sessionId` 不作为身份凭据；宿主从调用绑定推导。

## 子代理使用原生插件工具

`agents/toolCatalog` 从目标 Host 的工作区读取当前插件装配，扫描已启用同包 `piExtensions` 在工厂初始化时注册的工具，并加入已授权的声明式 `status` 工具。两者以真实工具名标记为「PiCode 插件」。扫描使用不发布 GUI 状态、不发起交互的临时句柄，只读取配置和工具声明，不触发会话生命周期事件。仅在会话事件中动态注册的工具不在目录中。内置工具、普通 Pi 扩展、同包扩展、声明式 status 按此顺序去重。MCP、派发工具和需要用户问答投影的声明式 `ask` 不进入目录。原生插件的 SSH 边界沿用主会话规则。

子代理角色显式勾选工具后，子会话按同一套目录规则解析 provider，只为命中的同包扩展执行真实会话初始化。旧的「使用全部内置工具」仍只授予内置工具。工具缺失时，设置页保存的显式覆盖返回缺失工具名。子会话通过现有装配端口取得自己的 Session ID、安装视图租约和 GUI 句柄。同包工具使用子会话的 Pi 工具权限门禁。执行入口复核装配是否仍属当前工作区和安装代次，停用或替换后的旧工具调用失败。声明式 status 使用父 Host 的按次回调，沿用调用时授权复核、取消和状态清理。子会话没有独立授权库存。

```text
设置页 → 目标 Host 工作区装配 → 临时扫描 → 来源和工具名 → 角色白名单
派发 → 当前工作区装配 + 角色白名单 → 子会话句柄 → 调用时门禁 → 工具结果
                                                       └→ shutdown/dispose → 释放句柄和安装租约
```

验收覆盖无会话的目录、来源与去重、勾选后实际执行、未勾选时不可用、停用或更新后的旧绑定拒绝调用，以及子会话在完成、失败和取消时释放句柄和租约。桌面实时和手机重连仍使用既有会话投影。

## 安装权限确认

- 设置页从本地 ZIP、目录或市场安装 PiCode 插件时，Host 先预览包和依赖声明的宿主权限。预览期间不写入安装记录、启用状态或授权，也不运行插件。存在权限声明时，设置页列出权限并要求用户在「安装并授权」「仅安装」和「取消」中选择。来源不可授权或宿主尚未支持的权限仍然列出并标明原因。只有来源合格且宿主支持的权限可以授权。没有权限声明时直接继续安装。
- Host 在提交前核对实际安装树与依赖闭包。包内容变化时拒绝旧确认，用户可以重新审阅。确认授权后，按包调用现有授权命令并附上预览摘要。安装完成后授权失败时保留安装并显示授权失败。仅安装不创建新授权，已有授权继续按摘要规则处理。
- 已安装插件的详情直接展示「宿主能力」、权限状态和授权、撤销操作。关闭确认框或切换目标 Host 后，丢弃尚未提交的选择。
- 详情把**安装、启用、授权、运行可用**四个维度分开显示：安装与启用来自库存投影，授权来自授权库存（逐项状态），可用来自公开能力目录的 `available`。未实现的能力仍可逐项批准，但永远标记为不可用，不以「已授权」冒充「已生效」。
- 原生 UI 能力（`kind: "ui"` 声明的能力 ID）在安装预览与详情中按 ID、契约版本和作用域逐项列出，可与旧的 kind 级能力同时审阅。安装先完成，授权在其后单独提交：预览不写入授权，安装失败不产生授权回执。
- 执行类授权（`session.panel.run`）的名称与描述由安装预览和详情共用，必须写明该授权允许以**当前 OS 用户**运行该插件**已安装的 Node 代码**，且不等同 OS 沙箱；不得只说「运行面板」，也不得暗示带来会话内容或其它宿主数据的访问。展示类授权（`session.panel.view`）的文案保持只描述展示。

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

在清单中使用可选的 `contributions: { schemaVersion: 1, entries: [...] }`。条目有独立的 kind 和版本。重复 ID 或无效条目由 contracts 校验，adapters 将诊断投影到插件库存或安装预览。不因旧原生条目失效而停止普通 MCP 服务。

`kind: "command"` 走既有 generated markdown 适配器与唯一命令所有者：启用 + 已授予 `command` + 安装摘要一致时才把条目写成 `data/<plugin-id>/generated-contribution-commands` 下的 markdown 并登记命令根，撤销或内容变化后下一次发现就不再登记。顶层 `manifest.commands` 与 `commands/` 目录的命令行为、优先级不变，声明式条目只补名字。`prompt` kind 未接入。见[声明式命令贡献](picode-native-plugin-command-contribution.md)。

## 能力授权

- 授权文件使用既有 `<pluginStorageRoot>/plugin_capability_grants.json`，以插件 ID 保存能力集合、安装摘要、核验来源及可递增的 epoch。
- 仅宿主核验过发布摘要的 ZIP、官方种子和本地 Host 导入的受管快照可申请原生能力。普通目录、Git、npm 和 `plugins.dirs` 保留普通插件能力。详见[本地安装规约](picode-local-plugin-install.md)。
- 安装树摘要变化使既有授权过期，用户须重新审阅。撤销提交后旧代次失效，已执行的外部副作用不回滚。授权、页面权限同意、应用数据保留是独立状态。
- 管理面使用既有 `plugins/capabilities`、`plugins/grantCapabilities`、`plugins/revokeCapabilities`；不支持的宿主或能力不得显示为可用。

### 协议版本与成形状授权

同一组方法承载两个协议版本，追加字段只增不改：

| 版本 | 请求 | 回应 |
| --- | --- | --- |
| v1（缺省） | `capabilities: kind[]` | 逐 kind 的 `state`，无 UI 能力字段 |
| v2 | 追加 `uiCapabilities: [{id,version,scope}]`、`expectedInstallDigest`、`expectedInstallIdentity`、`uiCapabilityIds` | 追加 `installIdentity`、逐能力的 `available` 与 `uiCapabilities` |

- `plugins/install` 与 `plugins/installLocal` 同样按 `protocolVersion` 协商：缺省或 `1` 的回应形状与旧宿主一致；`2` 在每个 `installedPlugins` 条目上追加该次安装实际落盘的 `installIdentity`。设置页的「安装并授权」必须用这个回执里的身份提交授权，不得在安装后再读一次最新身份；回执与授权之间发生同内容重装（不同代次）时，宿主按旧身份拒绝，不静默重绑到新实例。
- 不带 `protocolVersion` 或带 `1` 的调用拿到与旧宿主完全一致的形状：kind 级语义、枚举与已保存记录都不变。不认识的版本返回 `protocol_version_unsupported`，不按低版本假装成功。v2 形状的字段在 v1 回应中不出现，v1 请求携带 `uiCapabilities` 直接拒绝。
- v2 授权以能力 ID 为单位：`{ id, version, scope }` 必须在公开目录中，版本与作用域必须与目录一致，且必须是本插件 `kind: "ui"` 条目声明过的；任一不满足拒绝整次授权。
- 每条授权额外绑定宿主推导的**安装实例身份**与安装树摘要（v2 请求仍附带发起所在的工作区上下文，以便在 `pluginStorageLock` 内解析与广播）。v2 授权必须同时提交 `expectedInstallDigest` 与 `expectedInstallIdentity`：宿主在同一把 `pluginStorageLock` 内从当前安装记录重算摘要和实例身份并精确比对，任一缺失或不匹配都拒绝整次授权，绝不按最新身份静默重绑。安装实例身份来自安装记录里的持久**安装代次**：`installed_plugins.json` 的两个写入点（市场安装、本机导入）在每次真正写入记录时生成一个新代次，因此同内容、同一毫秒内的再次导入或替换也会换身份，旧批准变为待复核。读取安装记录的路径只读：没有代次的旧记录按记录字段（id/来源/版本/安装路径/安装与更新时间）推导同一身份且不写盘，未被改写的记录保持身份；旧记录下一次被真实写入时才获得代次。
- 成形状授权使用独立的 `ui.epoch`，与 kind 级 `epoch` 分开递增：只授予或撤销 shaped 能力不改 legacy epoch，已装配的 `ask`/`status` 会话绑定继续有效；只改 legacy 也不改 `ui.epoch`。同一次写入可以同时改两边，但各自只增一次，并在同一把 `pluginStorageLock` 内完成。
- v1（缺省）撤销保持旧语义：只撤 kind 集合，不动 shaped 记录；清除 shaped 只能用 v2 的 `uiCapabilityIds`（空数组表示清空该插件的全部 shaped 授权）。v1 请求携带 `uiCapabilityIds` 直接拒绝。
- 逐项状态：`granted`（绑定全部一致且未被撤销）、`pending`（未申请）、`review_required`（能力目录版本变化、路径前缀约束扩大或变更、安装实例被替换或内容摘要变化）、`revoked`（已显式撤销）、`untrusted_source`（来源不合格）、`unsupported`（目录不认识的 ID）。旧 kind 级授权不能顶替 UI 能力授权，反之亦然。
- **插件设置页统一为 Host 级全局授权**：无论是安装时选择「安装并授权」还是在插件详情逐项/一键授权，无论能力声明的运行期 `scope` 是 `app`、`workspace`、`session` 还是 `resource`，授权持久化一律记为空工作区 key（`PLUGIN_UI_GRANT_HOST_WIDE_KEY`），对该 Host 下所有本地工作区全局生效，切换工作区不再重设为未授权；`scope` 标签仅描述插件运行时单次请求可触达的边界（如当前工作区/当前会话），运行时绑定（`NativePluginBinding`）仍把读写严格限定在当前附件所属的工作区与会话租约内，且插件是否启用与装配仍按工作区独立控制。兼容既有的逐工作区历史记录：若磁盘上存在旧版本按工作区保存且仍匹配当前安装代次、摘要、契约版本及路径前缀的有效授权（且未被撤销），读取时同样按全局已授权生效，并在下一次授予或撤销写入时收敛为全局单一条目。
- **全局撤销结算**：显式撤销一条能力时删除该能力 ID 在全局与历史工作区上的全部条目，并记为 Host 级撤销标记（`workspaceKey: ""`），所有工作区同步失效。旧 kind 级撤销语义不变：只撤 kind 集合，不动成形状授权。
- **管理边界**：成形状（v2 载荷：`uiCapabilities` 或 `uiCapabilityIds`）的授予与撤销只能由本机 Desktop Host 的附件提交。手机远控、Desktop 远端 workspace 和独立 Web Host 的管理面在服务端拒绝这类载荷并给出明确错误，界面对这些目标显示「不支持原生 UI 能力授权」，不展示授权／撤销按钮，也不把 v2 状态说成可用；legacy kind 级授权与安装管理在这些目标上保持原语义。本机桌面判断与页面沙箱一致：目标不是远端 workspace，且平台提供桌面专用端口。
- 本期通过统一 `nativePlugin/gui` 协议、`PluginGuiHub` 与 30 个标准挂载点打通双向通信与容器承载：
  - `renderer: "native"` 与 `renderer: "page"` 均可用于面板（`app.mainView`、`workspace.sidePane.tab`、`workspace.bottomPane.tab`、`app.dialog`、`settings.tab`）及嵌入式区块/工具卡容器（`session.capsule.section`、`session.header`、`session.tool.renderer`、`session.inline`、`session.interaction`、`session.composer.above`、`workspace.git.actions`、`workspace.files.actions`、`settings.section`）；
  - 轻量触发项、徽章、命令项与 `@` 上下文源（`app.sidebar.nav`、`app.commandPalette`、`workspace.header.actions`、`workspace.menu`、`session.menu`、`session.row.badge`、`workspace.files.menu`、`session.capsule.badge`、`session.tool.actions`、`session.message.actions`、`session.selection.actions`、`session.composer.toolbar`、`session.composer.actionMenu`、`session.composer.footer`、`session.composer.contextProvider`）仅支持 `native` 元数据描述，禁止实例化 `iframe`；
  - 清单与 `PluginUiNode` 支持全链路多语言（`displayNameI18n` / `descriptionI18n` / `toolLabels` / `titleI18n` / `{ $i18n, params? }`）、`icon`、`stepGlyph`、`collapsible`（`section | composerDrawer`）、`text.strikethrough`、紧凑行/按钮（`size: "xs"`、`active`）、`elapsedSince`、`log.presentation: "panel"` 及根节点 `when` 静默；隔离页 `guiBridge` 自动推送只读 `hostAppearance`（`theme` / `locale`）；`session.tool.renderer` 固定保留 `<ToolLayout>` 折叠摘要外壳；
  - `picode-process`（独立插件仓库 `D:\Study\Code\Github\PiCode_Plugins\picode-process`）已使用同包 `piExtensions` + 统一 GUI 4 挂载点（`session.row.badge`、`session.composer.toolbar`、`session.capsule.section`、`workspace.sidePane.tab`）完成纯插件化验收，PiCode 主仓已移除 `pi-process-bridge.ts`、`ProjectCatalogDialog` 与 `NativePluginSessionPanelMenuItem` 等冗余宿主入口。

## MCP 连接归属

- 标准 MCP 工具、资源和 MCP Apps 仍使用 Pi 所持连接。`pluginMcpServerName` 生成 Pi 可接受的平铺名称，冲突不合并。连接归属由宿主从实际注册入口绑定；用户的 `mcp.json` 覆盖无插件身份。
- MCP Apps 实例按 owner 和连接代次隔离；重连和重载后旧响应失效。原生授权不依赖连接存在，也不改变普通 MCP 的启停。

## 验收

- 安装回执（v2）按每个已安装插件返回实际落盘的安装实例身份；回执与授权之间同一内容被重装成新代次时，用旧回执身份提交的 shaped 授权被拒绝，宿主不会按最新身份重绑。
- 只改 shaped 授权或撤销不改变 kind 级 epoch，已装配的 `ask`/`status` 绑定继续有效；v1 缺省撤销只撤 kind，shaped 记录保持不变；v1 请求携带 `uiCapabilityIds` 被拒绝。
- 同内容重装（含同一毫秒内再次导入）后 v2 状态为 `review_required`，重新批准绑定新实例；读取旧安装记录、未重写的记录不会改变身份，也不会写盘。
- 在同一 Host 上，任一工作区批准任意成形状能力（`app`/`workspace`/`session`/`resource`）或通过历史兼容迁移读取后，同一 Host 下的其他工作区即同步看到 `granted`；撤销某项能力后所有工作区同步变为 `revoked`；同时未启用该插件的工作区仍然无法装配或借用其他工作区的运行时绑定。
- 手机远控与独立 Web Host 提交 v2 载荷被服务端拒绝，界面不展示成形状授权入口；同一目标上的 legacy kind 级授权仍按原语义成功。
- 统一 `nativePlugin/gui`（`picode-process-0.1.0.zip` 与多挂载点 `renderer: "page"` 样包）：本地 ZIP 安装、同包 `piExtensions` 加载与重载卸载、流式日志与 `stop` 调用不中断当前对话、窄屏抽屉自适应与零插件零空入口均通过单测与协议集成验证。
