# PiCode 原生插件冷会话历史直读

> **已替代（历史切片记录）**：旧 `nativePlugin/panel` 的 `readHistory` 入口已随 `nativePlugin/panel` 一并退役，只读作用域机制统一由 `nativePlugin/gui` 与存储会话作用域承载。最新开发指南见 [PiCode 原生插件开发指南](../picode-native-plugin-capabilities.md)。

## 产品边界

- 交付 OpenSpec `add-native-plugin-platform` 3.3 的冷会话读取入口：本 Host 没有该会话的 owner 租约时，`session.read` 仍可分页、搜索，并拿到与活会话同一份历史 DTO。
- Host 通过既有 `nativePlugin/panel` 附件帧的 `readHistory` 操作调用 `readNativePluginColdSessionHistory`。受信客户端提交选中的会话与面板引用，Host 用附件与当前安装代次重新验证两者。查询本身只含分页、搜索或概览参数。
- 授权是请求内的：每次读取在自己的调用里取得一次作用域、签发一份绑定、立即归还。选型是「Host 不为未打开的会话长期持有 owner 租约」，因此没有跨请求的冷会话 owner、没有实例注册表、没有 runner 子进程。
- 不启动 Agent、扩展、runner 或 MCP；不建会话记录、不写任何存储；静态冷面板（`session.panel.view`）行为不变，不因本入口获得实例句柄或正文。
- 四份规则各有唯一所有者，本层不复制：可见性/截断/分页/搜索/游标归 `picode-protocol-v4/plugin-session-history.ts`；工作区 key 表达式与比对归 `picode-protocol-v4/native-plugin-history-dispatch.ts`（`authoritativeSessionWorkspaceKey`、`isSessionWorkspaceBound`）；归属证明（两个事实）归 `picode-protocol/native-plugin-stored-session.ts`；授权、租约与签发归 `NativePluginRuntimeAuthority`／`NativePluginAuthority`。

## 入口

```ts
readNativePluginColdSessionHistory({
  attachmentId, contributionId, pluginId,   // Host 装配阶段选定，不来自插件载荷
  workspaceKey, sessionId,                  // Host 已核对的面板目标
  resolveStoredSession, source, readPiHistory?, runtime, signal?,
}, payload): Promise<NativePluginHistoryResult>
```

- `payload` 只接受 `session.read` 的三种严格形状（`nativePluginHistoryRequestSchema`）：`{kind:"overview"}`、`{kind:"page",limit?,cursor?}`、`{kind:"search",query,limit?,cursor?}`。多出任何字段（`sessionId`、`workspacePath`、`pluginId`、`attachmentId`、`bindingId` 等）整帧按无效请求拒绝，且不触发授权、归属解析或会话读取。
- 调用方只能是 Host：`workspaceKey` 来自已认证附件，`sessionId` 来自用户当前选中的会话行，`pluginId`／`contributionId` 来自 Host 装配的代次。入口不把这个形状暴露给插件；插件侧仍只有会话面板与 runner 两条既有通道。
- 返回值与活会话路径同一份 DTO（`{kind:"overview"|"page"|"search"}`）。游标仍绑查询、内容源、分支代次与会话 ID，本层不重写游标。

## 顺序

```text
严格载荷（无身份字段）
  → 读取前授权窗口（同步）：withStoredSessionReadScope → issueBinding(session.read)
      → authority.authorize → 记录这一代的标量 → 归还绑定与租约
  → 归属证明：会话元数据 + 工作区限定 Pi JSONL（两个事实）
  → 冷读：plugin-session-history（durable / jsonl），每个会话先过工作区核对
  → 交付前授权窗口（同步）：重新签发并复核，与读取前那一代逐项比对
  → 交付 DTO
```

- 两个窗口都只在同步区间内存在：`issueBinding` 要求作用域已有 owner 租约，`withStoredSessionReadScope` 只在这个同步回调里借出一次请求内租约。窗口之间不持有租约，所以冷读期间该会话不会被别的面板误认为活会话，也不会顶替真实会话登记。
- 读取前窗口的意义是「先授权再读存储」：撤权、非本附件、旧安装代次与已有活会话都在这里结束，归属解析与正文读取一次都不发生。
- 交付前窗口是 `deliver` 的等价物：读取期间撤权（epoch 前进）、重装／重新装配（安装代次前进）、附件换代（连接代次前进）或该会话被真实打开（作用域已有 owner 租约）都不交付结果。
- 归还是按 `leaseId` 精确匹配的 no-op：即使读取期间真实会话登记取得了新租约，本次窗口也不会清掉它。
- 中止信号在载荷解析后、归属证明后、每次窗口前与正文读取前后各检查一次：已开始的存储读取原地完成，迟到结果不交付。

## 授权

- 绑定目标必须是公开目录里当前契约的 `session.read`（ID 与 `contractVersion`）；作用域是 `session` 且带本次会话与工作区。
- 签发带 `contributionId`：贡献必须由 Host 装配、声明 `session.read`、`scope` 为 `session`，否则 `plugin_runtime_surface_unknown`（调用方按 `plugin_capability_unsupported` 收口）。
- 附件必须是本 Host 为该连接登记的附件，且其工作区等于本次工作区（`normalizeScope` 复核）。
- 复核复用 `NativePluginAuthority.authorize`（`verifyBinding` 的严格版本）：授权库存每次重读，撤权、重装、安装副本换代、附件换代与租约轮换都使绑定失效。
- 交付前比对的是绑定自身的标量（`epoch`、`installIdentity`、`installDigest`、`viewId`、`assemblyId`、附件代次）；不保存绑定、令牌、订阅或事件水位。

## 归属

- 两个事实缺一不可（见 [存储会话只读作用域](picode-native-plugin-stored-session-scope.md)）：`SessionStorePort.getSession` 的权威工作区 key 必须逐字等于本次工作区，`readScopedSessionHistory` 必须在工作区限定目录命中且 header `cwd` 可用。
- 历史读口自己再核对一次会话元数据：读取前窗口与 `source.getSession` 之间元数据可能被改写，工作区不一致时不读正文。
- 比较是严格相等，不做大小写、分隔符或 `realpath` 归一；远端身份、路径形态 ID、撞名目录一律按「该工作区没有这个会话」结束。

## 默认拒绝

| 情况                             | 回执                                                                                                |
| -------------------------------- | --------------------------------------------------------------------------------------------------- |
| 载荷多字段或形状不对             | `plugin_capability_invalid`（不做任何读取）                                                         |
| 目标会话未通过两个事实           | `plugin_capability_detached`                                                                        |
| 归属解析读失败                   | `plugin_capability_unavailable`                                                                     |
| 该会话已有 owner 租约（活会话）  | `plugin_capability_detached`（调用方走活会话路径）                                                  |
| 未授予或已撤销 `session.read`    | `plugin_authority_revoked`（调用方按 `plugin_capability_revoked`／`not_granted` 收口）              |
| 贡献未声明或未装配               | `plugin_runtime_surface_unknown`                                                                    |
| 读取期间会话被真实打开           | `plugin_capability_detached`                                                                        |
| 读取期间授权 epoch 前进          | `plugin_capability_revoked`                                                                         |
| 读取期间安装代次前进             | `plugin_capability_stale_install`                                                                   |
| 读取期间附件换代                 | `plugin_capability_detached`                                                                        |
| 会话不存在、元数据越界、游标过期 | `PluginSessionHistoryError` 的 `history_*` 与 `recovery`（原样上抛）或 `plugin_capability_detached` |

## 成本与限制

- 每次冷读按限定读口读一次转录以证明归属，再按内容源读一次正文（与既有 JSONL 冷读同一条路径，上限 16 MiB，不单独读侧栏 1 MiB 头部）。本期不缓存归属解析：缓存会变成第二份会话状态，也会把已删除或改写的转录当成仍然存在。
- 未获授权的调用在读取前授权窗口就结束，不触发归属解析或正文读取；归属证明只在授权通过之后发生一次。
- 每页仍整份解析一次转录，没有存储层分段读口；进程内历史读取的并发上限仍由 Host 接线处（`pendingNativePluginHistoryReads`）约束。

## 面板协议与验收范围

- 会话行菜单可直接打开「会话插件面板」。对话框持有打开手势冻结的工作区与会话目标，通过现有面板接口列举贡献并打开选中的面板。该入口保持当前会话不变，冷会话读取全程无需恢复运行时。
- `readHistory` 使用已挂接的会话信封、`session.panel` 贡献引用与严格查询，和活会话共享两个并发读取名额。回执使用 `history` 状态及有界 DTO，游标失效时包含重新查询提示。
- 冷面板快照在独立复核 `session.read` 后提供读取入口。用户点击宿主控件时才读取当前活动分支，可分页和搜索。切换会话、关闭面板或连接换代会卸载历史控件并丢弃其本地结果。用户选区、增量、Electron 与配对 Web 验收单独记录。见 [会话历史验收](../../openspec/changes/add-native-plugin-platform/session-history-acceptance.md)。
- 列举面板时，Host 从已认证附件的工作区刷新原生贡献装配。这一步覆盖冷会话的首次发现及会话打开后安装或换代的插件，随后再次核对连接与会话归属。打开与历史读取使用当前装配代次。

## 验收

- 冷读：无 owner 租约的已存会话可分页、可搜索；调用结束后 `readLease` 为空，`createSession` 调用数为 0，注册表里不会多出会话。
- 严格输入：载荷携带 `sessionId`／`workspaceKey`／`pluginId`／`attachmentId`，或 `search` 缺 `query` 时按 `plugin_capability_invalid` 拒绝，且不调用归属解析、授权与历史读口。
- 授权：只授予 `session.panel.view` 时按 `plugin_authority_revoked` 结束且不读正文；贡献未声明 `session.read` 时按 `plugin_runtime_surface_unknown` 结束。
- 活会话优先：作用域已有 owner 租约时不读正文，也不换代。
- 读取中变化：读取期间撤权、重新装配、附件换代或真实打开会话，均不交付结果。
- 工作区隔离：会话元数据指向另一个工作区时不读 `messages`；远端身份不读本地 JSONL。
