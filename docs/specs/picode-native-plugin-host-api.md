# PiCode 原生插件 Host API

> **迁移提示**：本文档中 `ask` / `status` / `toolPolicy`、`执行与资源视图`、`绑定校验`、`运行时授权装配`、`客户端附件注入` 仍有效；文末关于 `nativePlugin/panel`（`静态原生会话面板`、`面板快照失效观察`、`runner 面板派发`）的历史章节已由统一 `nativePlugin/gui` 协议与 `PluginGuiHub` 取代，最新开发契约请见 [PiCode 原生插件开发指南](../picode-native-plugin-capabilities.md)。

## 调用内的自定义答题页（拟议契约，尚未开放）

`ask v2` / `status v2` 的 `entry + tool` 清单、一次性子进程及 `{type:"result",text}` 均保持不变。旧 GUI 表单仍返回标量值；`plugin.decisions` 仍以所展示内容版本及 `optionId` 结算。上述能力都不赋予选择答案图片或代替用户确认的权限。

新契约 `toolInteraction` v1 将一份同包会话页面绑定到**实际正在执行的工具调用**：插件决定问题、布局、字段与业务校验；Host 拥有等待、可信提交和取消。字段按稳定 ID 关联，可以没有选项或只有图片。新契约的图文结果仅消费用户为该次调用确认的图片引用，不接受本地路径、URL 或普通选文件回执。图片还要求实际传输保留调用关联和字段图文次序；未验证、合并文本或移图到独立用户项的路线只支持文字，不通过试发图片探测。

新声明的原生 `entry + tool` 在路由未接通或未获答题授权时不注册、不启动。同包已注册的 Pi 工具（`registeredTool`）则继续按原权限执行，不弹窗不需要答题授权；请求答题页时才检查答题授权。撤权后不能提交已有待答，不能用答题授权代替图片授权。不要把图片编码进旧帧，也不要在同一次调用失败后自动弹出另一份问卷。详细边界见 [OpenSpec 设计](../../openspec/changes/add-call-scoped-plugin-interactions/design.md)。

**恢复边界**：确认前关闭客户端只释放该端页面、暂存图片和凭据，不替另一端提交；停止或重载工具则废止旧调用。确认将字段摘要和提交键的内容摘要写入当前 Pi 分支后才唤醒工具。同一凭据的重试只对账，不再启动工具；相同键不能替换内容。Host 中途退出时，只有已持久化的答案进入只读历史：尚无原工具结果时标为交付未确认，工具出错标为交付失败。冷读不执行插件或模型。客户端丢失文件后需要重新选择，不从桌面剪贴板或聊天草稿恢复。

## 产品边界

- PiCode 原生能力只能通过 PiCode Host API 执行。`mcpServers` 只承载标准 MCP 工具、资源及 MCP Apps，不为原生贡献握手、注册反向方法或转发原生事件。同一插件可独立声明两类能力。
- 原生可执行贡献共用 `entry`（插件根内的 `.mjs`）和 `tool: { name, description, inputSchema }`。现有 `ask` v2 不改清单形态；`status` v2 也可独立声明与执行工具，不需要声明 `ask`。原生贡献不得填写 `server`。旧 MCP 形态的 `ask`/`status` v1 和 `backgroundWork` v1 标为不支持，不能因已有授权或存在 `mcpServers` 恢复；合法的普通 MCP 声明仍加载。`turnSignal`、`backgroundWork`、`review`、`modelCatalog` 等没有生产宿主处理端口的能力不标为已支持，不新增占位实现。
- 声明式 `skill`、`toolPolicy` 继续由宿主求值，不必启动插件进程，没有 MCP 依赖。会话对外可用前加载工具策略。策略只能收紧既有工具权限；MCP 工具须用完整注册名称匹配策略，不接受同名的短名。撤销时停止应用。未实现原生工具适配的 Agent 不暴露原生工具，也不回退 MCP。声明式 `command` 同样不启动插件进程：启用、已授予 `command` 且安装摘要一致时，才由既有 generated markdown 适配器写成命令文件交给唯一命令所有者；撤销后下一次发现即不再登记。见[声明式命令贡献](picode-native-plugin-command-contribution.md)。

## 运行与状态

```text
安装记录 + 授权库存 → 绑定插件 ID / 安装摘要 / 授权代次 / 贡献 kind
会话工具调用 → 现有工具权限闸 → Host 复核绑定与安装树 → 每调用一个子进程
子进程帧 → Host 按绑定 kind 验权 → 会话问卷 / 状态所有者 → 既有 V4 投影
撤销、关闭或重载 → 终止旧代次 → 清理对应待答项和状态 → 拒绝迟到事件
```

- 宿主绑定会话、声明、插件 ID 和 epoch，不信任插件自报身份或会话。仅装配受信安装来源且有效授权、摘要一致的启用插件。启停在新会话或已有会话重载时生效，沿用[会话资源重载](session-resource-reload.md)；撤销授权不等重载。调用前异步核验当前安装树；工具重名保留已注册工具。授权不构成 OS 沙箱。
- 专用 stdin/stdout JSONL 协议 `version: 1`。Host 写 `{type:"invoke",version:1,args}`；子进程最终写 `{type:"result",text}` 或 `{type:"error",message}`。插件导出 `main()`，待整次调用完成后才返回；普通 Node 直接执行入口时也启动同一个 `main()`。stdout 仅写协议帧。
- `ask` 工具可写一次 `{type:"ask",questions}`，Host 用 `{type:"answer",result}` 回答，其中 `result` 为 `{answers: ...}` 或 `{cancelled:true}`。ExtensionUiHost 先登记再发布待答项，空提交不是取消；用户等待不受非交互阶段超时限制。撤销、取消、停止会话或进程退出会结算待答项，迟到答复不结算其他调用。
- 实时问卷行按实际 `ask` 及本次工具调用关联投影为 `AskUserQuestion`，展示实际发布的题目。Host 随本次调用记录已发布的题目，冷读恢复相同的展示，包含回答、取消和失败的终态。声明 `ask` 能力但没有发问的调用按普通工具展示。旧 `ask_user_question` 名称仅用于历史卡片读取，宿主实时路径和市场推荐不按旧插件名称适配。没有调用 ID 的通用扩展问卷由各自的答复或取消结算。
- 侧栏以当前待答项派生 `pendingInteraction` 和计数。仅在对应 `toolCallId` 的行于待答项登记后进入终态时可排除该待答项。旧问卷、同名工具和裁剪窗口内缺失的工具行均不影响新待答项。问卷的出现、回答或取消即使没有标题、会话状态或时间变化，也要让列表行更新。

```text
ask → ExtensionUiHost 登记 → 会话投影 → sessions-index → 桌面实时行 / 手机恢复快照
答复或取消 → ExtensionUiHost 结算同一 interactionId → 同一路径发布移除
```

验收覆盖旧终态行与新问卷共存、同一回合连续问答、回答或取消后立即清除侧栏、同名普通工具、历史问卷，以及待答和已结算两种快照。
- `status` 工具可写 `{type:"status",key,text}` 或 `{type:"progress",id,label?,current?,total?}`，均为通知，无额外回执。Host 在存量 `ExtensionUiHost` 中投影状态，键按插件及调用隔离，单次调用内重复更新同键；限制频率、键数量及字段大小，调用结束、撤销或失效时清理。仅持有对应绑定的调用可发送该类帧，不能用问答权限写状态或反向借用。
- Desktop 连续流和手机可恢复流保持现有 V4 投影与恢复所有者；没有为原生插件创建额外会话、回放或写入路径。

## 执行与资源视图

```text
持久安装记录（installGeneration）
  → Host 解析并 realpath 安装根（只读，不就地覆盖）
  → 拒绝链接 / 特殊文件 / 越界路径，对整树算摘要
  → 不可变视图 {pluginId, installIdentity, installDigest, viewId, rootPath, 文件表}
  → 资源读取、入口解析、调用前整树复核都只经过该视图
重导入、卸载、内容变化或撤销 → 视图失效 → 旧绑定与旧资源请求失败
```

- 一个视图只对一份持久安装代次有效：`installIdentity` 由 `installed_plugins.json` 的 `installGeneration` 推导，`installDigest` 是创建视图时对整树算出的摘要，`viewId` 由两者拼成。视图按（Host 存储根，插件 ID）缓存，同一安装路径在不同 Host 上互不共享，也不共享绑定。
- 创建视图与每次读取都拒绝符号链接、目录联接、特殊文件与逃出安装根的路径。未知相对路径不读盘、直接拒绝，绝不按请求里的路径绕过视图。
- 读取资源前校验记录代次与安装根身份，读到内容后核对快照里的 sha256 与长度，再校验一次代次：内容被就地改写或安装被替换时返回「安装已失效」并丢弃该视图。执行入口前重算整树摘要，任一处不一致都拒绝，避免用旧包的校验结果运行新内容。
- 撤销、卸载、重导入与会话重载都让视图与绑定代次前进。旧页面令牌、旧入口路径与旧资源引用指向的不是当前视图，请求失败；已越过领域服务提交点的结果保留其真实结果。

## 绑定校验

```text
Host 装配（已认证）
  → 客户端附件（attachmentId、类型、代次、workspaceKey）
  → owner 租约（ownerId、leaseId、代次）
  → 授权快照（kind 级 epoch / 成形状 epoch / 能力集合）+ 安装视图（viewId）
  → 绑定 {hostId, bindingId, scope, attachment, lease, generation}
请求或事件帧
  → 作用域必须是绑定作用域的子集（不能靠请求参数扩大）
  → 重新读取当前授权与安装代次（读取前、提交前、异步完成后交付前）
  → 帧的代次与附件必须是当前的，否则丢弃
```

- 作用域按 app / workspace / session / resource 分别校验：`app` 是 Host 级；`workspaceKey` 取目标 Host 的 `workspaceIdentity?.trim() || workspacePath`；`sessionId` 与用户选中的资源引用必须与绑定一致。插件自报的 `pluginId`、工作区、会话、附件或手势都不作为身份凭据。
- 授权与安装记录仍是唯一权威，绑定只保存签发时的快照：复核时重新读 `plugin_capability_grants.json` 与安装记录，epoch、能力集合、`installIdentity`、`installDigest` 任一变化即拒绝。撤销与重装不需要重载会话就生效，沿用既有 `pluginStorageLock` 写路径，不新建第二份授权状态。
- 客户端附件由 Host 从既有 Desktop continuous 与手机 remote-replayable 连接推导，登记路径见「客户端附件注入」。断开、配对轮换或连接换代后，旧附件代次的请求与迟到帧被拒绝；关闭一端只回收该端的视图租约。
- 超出绑定代次、旧附件或旧安装视图的帧与资源请求一律丢弃，不写入投影。

## 运行时授权装配

```text
CLI Host 进程启动 → 每 Host 一个运行时授权 owner（hostId = Host 插件存储根）
  → 已启用、来源受信且带贡献的插件 × 安装记录 × plugin_capability_grants.json
  → 每（工作区，插件）登记一份装配代次，共用同一份不可变副本（installIdentity / installDigest / viewId）
  → 会话打开或重载 → 该会话作用域的 owner 租约
  → 绑定签发 → 页面资源读取经同一视图（读取前、读取后、交付前各复核一次）
会话关闭 / 进程退出 → 释放作用域租约；进程退出同时释放视图租约
撤销 / 卸载 / 重导入 / 会话重载 → 重新装配；旧绑定与旧资源请求失败
```

- 装配入口是 `bootstrap/src/picode-protocol/native-plugin-runtime-authority.ts`：一个 CLI Host 服务实例只持有一个 owner，对外只暴露按 Host 派生的入参。授权权威仍是授权库存与安装记录，owner 不保存可写的能力状态；每次复核同步重读这两份文件，因此撤销不需要重载会话就生效。
- 代次租约按（Host 存储根，插件 ID）取自既有 `getPluginInstallView`：装配只登记已启用、来源受信且有贡献声明的插件；摘要与授权不一致时不装配，绑定复核按「安装已失效」拒绝，而不是继续用旧副本。
- 装配代次按工作区登记，装配只协调调用方自己那个工作区：一个工作区的启用、停用与重装既不把别的工作区算作已装配，也不退休别的工作区的代次；同一份安装副本只多一份租约，不会出现两份互为「当前」的副本。
- 贡献声明只来自该不可变副本里的受管清单（`.picode-plugin/plugin.json` 优先，其次既有清单路径）：发现结果只用于「该工作区启用哪些插件、来源是否受信」的选择，不当作页面入口与能力声明的快照，否则会被另一份清单里更宽的面板入口或未批准的能力顶替。
- `app` 作用域的目标仍按 Host 级空 key 查授权，但装配代次按认证附件的工作区选择：Host 级批准不能让没装配该插件的工作区借到别的安装代次。
- 页面资源读取绑定「声明的面板入口 + 包内路径」：请求路径必须先归一成包内相对路径，且等于声明的页面入口或落在该入口所在目录内；未知路径、越界路径与未声明的面板一律返回受控错误（`plugin_runtime_surface_unknown` / `plugin_runtime_asset_out_of_surface`），安装视图自身的错误码原样上报。
- 客户端附件与 principal 只能由 Host 从既有认证连接推导，入口只有 Host→CLI 私有帧（见「客户端附件注入」）；不存在接受 Renderer 自报 `attachmentId`、hostId、客户端类型或 workspaceKey 的协议方法或 channel。

## 按需 runner 与执行资源租约

```text
已签发绑定 + 声明为 kind: "ui" 的贡献 → 每个能力一份同作用域绑定
  → generationSnapshotForBinding(binding)：绑定所属工作区的装配代次（viewId/installIdentity/installDigest/copyId）
  → 从该代次捕获的私有副本受管清单读出贡献声明与 runner 入口（调用方只能给贡献 ID）
  → runner 绑定（pluginId / contribution / scope / scopeKey / installViewId）+ 捕获副本的 copyId
  → invoke / subscribe：声明 → 已授予能力 → 授权复核（主绑定 + 动作要求）→ 输入限额（此前无子进程 I/O）
  → acquire 异步取得私有安装视图租约（viewId 与 copyId 必须等于绑定的代次）
  → spawn 前再复核一次授权（异步取得期间可能已撤权、换代或附件失效）
  → spawn 声明的 .mjs 入口（cwd = 该代副本根）→ ready → 写 call/subscribe 帧
  → result / error / event：交付前按调用方复核授权，迟到帧与旧代次事件丢弃
  → 最后一个租约释放 → shutdown → 宽限 → SIGKILL → 子进程真正退出后才 release 视图租约
撤销 / 重装 / 附件换代 / 会话重载 → 复核失败；旧绑定不再启动、不再交付；撤权的消费者被回收租约
```

- runner 只登记宿主签发的绑定：`pluginId`、贡献、作用域、`scopeKey`、代次、`installViewId` 与已授予能力都来自绑定，插件帧里没有身份、作用域或能力字段。动作的 `requires` 必须同时出现在贡献声明与该绑定的已授予集合里；未授予的能力不会因为清单声明而获得执行权限。
- 授权复核是「主绑定 + 动作要求」，不是二选一：每次复核都先核对 runner 的主绑定，再逐项核对动作 `requires` 里每个能力自己的已签发绑定（同一绑定不重复调用授权端口）。启动前、写帧前、`result` 与 `error` 交付前走的都是这同一顺序，因此主绑定被回收、撤权或换代后，即使动作能力的授权仍然有效也不再发送帧、不再交付结果。
- 动作要求只能由同一附件、同一次 owner 租约、同一次装配签发的绑定补上：装配时逐项核对 `attachment`（id 与代次）、`lease`（id 与代次）、`assemblyId` 与安装代次，另一条连接、另一份租约或另一代装配的绑定一律拒绝，不能借用这条 runner 的子进程与授权。共享订阅仍只经 `caller(binding)` 这个已授权的按调用方钩子复用：调用方的绑定必须登记过，事件按调用方各自的绑定复核，不复用主绑定的复核结果。
- 贡献声明与 runner 入口不取调用方参数：装配用 `generationSnapshotForBinding(binding)` 取绑定所属工作区的代次，从该代次捕获的私有副本读受管清单，再从中选出贡献 ID 对应的 `kind: "ui"` 条目与 `runner` 入口。调用方给一份自带清单或自己指定入口都被忽略（没有这类入参）。
- 执行资源是异步取得的私有安装视图租约：`viewId` 与 `copyId` 都必须等于绑定的代次，入口由视图解析成该代副本内的绝对 `.mjs` 路径。取得期间被停止、取消、关闭或撤权时不 spawn，并立即归还租约；停止子进程时先等它真正退出（宽限后 SIGKILL），再释放租约，重装不会在旧子进程仍在运行时删掉它依赖的副本。
- 当 `await` 出现在授权判定之后（取租约、等 ready、等处理函数）时，逐次重查：spawn 前、写帧前、`result` 交付前、`error` 帧交付前各复核一次。`error` 同样是交付物：撤权后插件自报的失败原因也不交给调用方。
- 多个消费者共享同一个子进程订阅帧，但授权按调用方分别复核：每次事件、每个排队项交付前后各查一次该调用方的绑定；一旦复核失败就回收该调用方的租约（不再是只清空它的队列），所以撤权不阻止共享订阅按最后一个有效消费者结束。
- 装配隔离：`bootstrap/src/picode-protocol/native-plugin-runtime-runner.ts` 只依赖运行时 owner 已导出的窄面（`storageRoot`、`hostId`、`authority.verifyBinding`、`generationSnapshotForBinding`）与既有 `getPluginInstallView` / 受管清单读取，不改动 `native-plugin-runtime-authority.ts`。
- runner 路径已把会话面板的已授权动作映射到 Host 装配调用（见「runner 面板派发」）；订阅与其它界面尚未接通，静态原生会话面板仍不使用 runner，也不据此声明独立页面或任何领域数据能力可用。

## 客户端附件注入

```text
Desktop Host 端口（本机窗口 / 配对手机）
  → registry 分配实际连接代次（每接一条连接前进一次，不复用）
  → 端口 facade {attachmentId, connectionGeneration, clientKind}
  → 选中该工作区的实际 owner CLI client（本地 client 或该 workspace 的 scoped client）
  → 私有帧 nativePlugin/attachment {action:"attach", attachmentId, clientKind, connectionGeneration, workspace}
CLI：workspace 是远端 → unsupported-scope（不登记附件、不交付任何原生资源）
  → workspaceKey = workspaceIdentity?.trim() || workspacePath（CLI 自己派生，不读载荷里的 key）
  → 运行时授权 owner 按（连接，工作区）登记附件
端口关闭 / 换代 → {action:"detach", attachmentId, connectionGeneration, workspace} 只回收同代次
```

- 帧只出现在 Host→CLI 的 stdio 通道上（`zcodeProtocolMethods.nativePluginAttachment`）。它不注册成任何 MessagePort channel，也不作为 service 暴露，因此 Renderer 与插件页面既调不到 attach，也不能自报 `attachmentId`、`clientKind`、`connectionGeneration` 或工作区。身份全由 Host 选择：`attachmentId` 来自 Main 建立的实际连接，`clientKind` 按该连接的 clientMode 决定（`desktop-continuous` → `desktop`，`web-remote-replayable` → `mobile`），交付链路（continuous / replayable）由 CLI 按 kind 推导。
- 载荷是 strict：多写一个字段（`hostId`、`principal`、`profile`、`workspaceKey` 等）整帧按 `invalid-operation` 拒绝，不登记第二份附件。工作区 key 由 CLI 按 `workspaceIdentity?.trim() || workspacePath` 重新推导，调用方给的 key 不参与判定。
- `connectionGeneration` 是「实际连接代次」，与 logical session 代次分开：同一个 `attachmentId` 重连（renderer reload、手机重新配对）必然拿到更大的代次。CLI 按附件记录当前代次，同一活动附件的代次、规范工作区标识和 kind 完全匹配时，`attach` 重试返回 `ok` 并复用原授权对象及代次。其余未前进的 `attach` 返回 `stale-generation`，`detach` 代次不是当前值同样返回 `stale-generation` 且不回收。旧端口迟到的 detach 因此不能撤销新连接的附件，也就不能撤销新连接已签发的绑定。
- 附件按（连接，工作区）登记：一个连接可以同时为多个工作区各持一份，附件 id 由 Host 按 `<连接附件 id>#<workspaceKey>` 派生，双方不需要解析它。
- 生命周期跟着该工作区的实际 owner client：attach 与 detach 都发到为这个 workspace 打开的同一个 client（本地或该 workspace 的 scoped client），不为附件另起进程或默认 client；端口关闭时先按自己的代次 detach，再释放服务端口。对在途或回执丢失的登记，关闭端口也沿同一 stdio FIFO 发送 detach，不等待 attach 回执。owner client 已关闭时不补发 detach——附件随连接失效。
- 本机 Host 只服务本机授权：远端 workspace 返回 `unsupported-scope`，不登记附件，也不交付页面资源、执行入口或工具绑定，不把本机授权状态套到另一台 Host；远端 scoped services 没有本机受信 client，端口不建 facade。配对手机经同一 registry 走 `web-remote-replayable`，附件按 `mobile` 登记，复用同一套校验与丢弃规则。
- 结果只有 `ok` 与 `error`（`unsupported-scope`、`stale-generation`、`invalid-operation`、`attachment-failed`）。Host 按 code 记诊断，不据此宣告任何原生能力可用。

## 静态原生会话面板

```text
桌面端口 (continuous) ───┐
                       ├─ 当前端口登记附件 → 本地活动会话 CLI owner → 已装配的安装副本
配对手机 (replayable) ──┘                                         │
                          客户端独立开合 ← 有界组件快照 ← 临时绑定复核并归还 ┘
```

`session.panel.view` 只授权展示声明式 `session.panel`，不授权 `session.read` 或动作调用。客户端选择已知工作区、会话与贡献，Host 从当前端口注入附件身份，等待同一实际 owner 的附件登记完成后，才经私有 `nativePlugin/panel` 请求发现或打开。服务端以该附件、活动会话租约、已装配的安装代次和当前授权裁决。没有活动会话时只有同时被会话元数据与 Pi JSONL 实际路径证明归属的已存会话能拿到静态快照（见 [存储会话只读作用域](picode-native-plugin-stored-session-scope.md)），且不签发执行句柄。快照不带可复用绑定、会话内容、动作授权或事件水位；动作声明 ID 只用于渲染禁用状态。没有活动 owner 时不启动 Agent、runner 或 MCP。桌面直接读取；配对手机连接的是桌面的本地工作区时走同一快照接口，换连接后重读，不重放写操作。SSH 等远端工作区不使用本地插件授权。隔离页面及增量回放是独立的未完成任务。列举与打开另带可选 `slot` 选择器（缺省 `session.panel`，白名单含 `session.capsule.entry` / `session.capsule.body` / `session.capsule.section` / `session.header` / `session.composer.toolbar` / `session.message.actions` / `session.tool.detail`），回执逐项回报解析后的扩展点；授权、附件与会话作用域裁决不随该选择器放宽，白名单也不等于可用性——目录未宣告的扩展点客户端不会列举。需要选中资源的扩展点（`session.message.actions`）的 `open` / `observe` 还必须带手势冻结的 `messageId`：Host 用自己派生的（会话，工作区，消息）重新证明它属于同一会话，证明不了就拒绝而不回退成「不限消息」；该扩展点只接受静态贡献，声明 `runner` 的条目不列举也不打开。见 [会话消息操作栏](picode-native-plugin-session-message-actions.md)。工具附页（`session.tool.detail`）的 `open` / `observe` 必须同时带手势冻结的 `messageId` 与 `toolCallId`：Host 先复用消息操作栏的归属证明，再按工具内容读的同一份可见投影证明这次调用属于该消息，任一不成立就拒绝而不回退成「不限工具」；该扩展点同样只接受静态贡献，且不交付工具参数或结果。见 [工具附页](picode-native-plugin-session-tool-detail.md)。胶囊入口还用清单里的 `bodyContributionId` 显式指向同一插件的正文贡献，Host 只在正文同属一份装配代次且仍获准展示时在列举项上回报它，客户端据此按正文 ID 与 `session.capsule.body` 打开展开体。胶囊扩展点在公开目录宣告可用前不会被客户端列举：入口与正文已宣告可用，胶囊展开后自动显示的独立区块（`session.capsule.section`）只发布契约、仍为不可用。见 [会话状态胶囊的原生插件扩展点](picode-native-plugin-session-capsule.md)。

列举结果按插件 ID、再按贡献 ID 稳定排序，与装配顺序、安装记录顺序和清单声明顺序无关；同一装配代重复读取得到同一顺序，列表上限因此有稳定含义。

静态声明副本可在首次授权前准备，但不加载插件代码，也不向客户端发布声明。活会话中首次授予或撤销权限后，下一次发现或打开按当前授权裁决。插件启停仍随会话资源重载生效。

## 面板快照失效观察

```text
客户端 observe（本轮基线，CLI 签发不透明水位） → open（整份快照） → await（停等）
  生命周期：附件 detach / 会话租约归还 / 撤权 / Host dispose   → invalidated（不推进窗口）
  停等边界复核：当前授权、安装代次或会话租约已换代               → invalidated
  窗口到期（holdMs）没有变化                                     → idle（水位不变）
  未知、跨附件、跨视图或已退休的水位                             → closed
  invalidated / closed 之后必须重新 observe + open：不重放、不复用旧水位
  视图卸载 / 关闭（含静态面板）→ release（只退休自己那份观察）    → closed（幂等）
```

- `observe` / `await` / `release` 是私有帧 `nativePlugin/panel` 上的三个操作，与 `list` / `open` 共用同一份严格 schema（`zcodeNativePluginPanelParamsSchema`）：`observe` 多出 `pluginId`、`contributionId` 与可选 `slot`，`await` 另带 `watermark`，`release` 只带 `watermark`。多写一个附件、代次或其它宿主字段整帧无效，校验也只有共享 schema 一处。
- 基线必须早于快照：客户端先 `observe` 取得水位，再 `open` 读整份快照。这样两次调用之间发生的任何变化都会让这份快照进入待结算状态（最多多读一次），而不会留下「快照已经旧了、水位却还是新的」的窗口。反过来（先 `open` 后 `observe`）会把这段间隔算作新基线，失效信号从此缺一格——本切片不提供这种顺序，也不靠时间戳猜先后。
- 水位由 CLI 签发，内容不透明：形状只允许 `[A-Za-z0-9_-]{1,128}`，协议层不解析、不复用，也不接受调用方自造的编号。水位按「附件 + 工作区 + 会话 + 扩展点 + 插件 + 贡献」绑定，所以别的附件、别的视图或已退休的水位一律回答 `closed`，不能被旧连接、旧标签页或另一台设备接着用。
- 授权与作用域仍由 CLI 独占：`observe` 先按 `open` 的同一份附件、连接代次、规范工作区与活动会话租约解析信封，再用临时绑定复核 `session.panel.view` 与该贡献确实声明的扩展点。没有活动会话租约（含只有存储会话只读作用域的冷面板）、未获授权、撤权后装配里没有该贡献都是可判定的拒绝，不签发水位。
- 一份视图最多一份观察：同一视图重复 `observe` 复用同一水位（`viewId` 或连接代次变了才换代）；同一水位同时只有一个挂起的 `await`，第二个回答 `plugin_capability_busy`；同一附件上的观察数有上限，超出时新的 `observe` 也回答 `plugin_capability_busy`。会话租约归还、附件 detach、撤权与 Host dispose 结算对应观察，不留常驻定时器。
- `release` 是客户端对自己那份观察的归还：视图卸载、标签关闭或换代时（静态面板没有 runner 实例也要发）客户端按自己拿到的水位 `release`，之后同一水位一律 `closed`。它只退休**自己**那份观察：水位属于别的附件时不生效、也不连带结算别人，重复 `release`、未知水位与已退休水位都回答同一个 `closed`，所以重连与迟到清理都不会误伤新视图。归还后该附件的观察名额立即释放，因此同一附件反复开合不同视图不会把上限占满。
- `release` 不要求授权、会话租约或安装代次仍然成立（它最常在撤权、关会话与换连接之后发生），只要求信封里那次连接的附件仍是当前的：附件已经换代或断开时它和别的帧一样按 `plugin_capability_detached` 拒绝，此时旧连接的观察已随附件生命周期结算，不需要客户端再补一次。
- 客户端消费只有一条链路：`observe` 成功就 `open`，然后循环 `await`；`idle` 继续停等；`invalidated` / `closed` 先按自己的句柄独立 `close`（不等待、不复用旧引用），再重新 `observe` + `open` 换一份重新授权的整份快照。重新 `observe` 失败（撤权、租约已归还）就停在不可用，不自动重试，也不把旧快照留在界面上。`observe` 不被该 Host 支持（旧 CLI／旧版本按无效帧拒绝）时退回「只 `open` 一次」的既有读取：面板照常显示，只是没有失效信号。
- 失效与重新打开都只影响读取：动作调用仍是一次手势一次 `invoke`，重新打开不会重放任何已发出的 `commandId`，也不把在途调用改投到新句柄；旧句柄上的回执按既有 `native_panel_invoke_stale` 结束。
- 已建立观察后若停等请求失败，客户端归还当前水位，关闭旧句柄并显示不可用。换附件后由新附件重新读取快照。
- 失效信号只有一个用途：让客户端**重新读取整份快照**。本切片不传增量、不复用旧视图引用、不重放写操作，也不经 MCP 或聊天流下发。新物理连接就是新附件（`<连接附件 id>#<workspaceKey>` 加前进的连接代次），因此重新授权并替换整份快照；旧连接的水位在新连接上按 `closed` 处理。
- 挂起的 `await` 不占 stdio 串行队列：它与 runner `invoke` 一样旁路，否则自己的 detach／会话 close 会被自己挡在后面。停等窗口 `holdMs` 严格小于宿主端口对该帧的请求超时，到点回答 `idle`，不长期占用一条请求；生命周期变化由既有 `NativePluginRuntimeAuthority.onClose` 注册与同步代次复核驱动，不靠 sleep、定时轮询或重订阅。

管理进程与会话进程共享授权库存。授权写入由管理进程完成时，会话进程在已有停等窗口结算时通过权威描述符复核安装与授权代次。进程内撤权、附件断开、会话租约归还和所有者退出可由生命周期信号即时结算。

## runner 面板派发

```text
Host 端口 facade {attachmentId, connectionGeneration, workspace, sessionId, operation}
  → 共享 schema zcodeNativePluginPanelParamsSchema（唯一解析器：list / open / invoke / close）
  → 附件代次与规范工作区 → 附件登记 → 活动会话租约（仅 list/open 要求）
  → open：展示复核（临时绑定）→ 执行授权 → 实例句柄 {instanceId, enabledActionIds}（进程不启动）
  → invoke：归属校验 → commandId 去重 → 动作已发布 → 输入只取该动作表单控件 → 授权复核
      ├─ 声明 submits: session-input → 一次 V4 sendText（同源 admission 与 CommandInbox，不 spawn）
      └─ 其它动作 → 惰性 spawn / 复用 runner
  → 回执只有共享终态 ok / error / rejected 与宿主稳定码
close / 附件 detach / 会话租约归还 / Host dispose → 摘除实例、归还绑定、停止子进程
```

- 私有帧只有一份形状来源：`@picode/shared` 的 `zcodeNativePluginPanelParamsSchema`。派发侧不保留更宽松的递补解析器：多写 `pluginId`、`scope`、`leaseId` 等自报身份字段，嵌套输入或未知 `kind` 都整帧按无效拒绝（`plugin_capability_invalid`），连回执都不发。输入里的宿主字段（`NATIVE_PLUGIN_PANEL_RESERVED_INPUT_KEYS`，如 `sessionId`、`token`）同样在这一层被拒。
- 回执沿用共享协议的 `invoked` 结果：`ok` 已提交，`error` 已越过 Host 边界后执行失败，`rejected` 未越过 Host 的授权或校验边界。`code` 只发布宿主自己的稳定码（`plugin_capability_*`、`plugin_panel_*` 拒绝码、`native_panel_input_*` 输入码、pi-host runner 的 `plugin_runner_*` 执行码）；子进程在 `error` 帧里自报的 code 只作为诊断留在 runner 内部，消息、输出与本地路径都不进入回执。
- 归一化输入只接受该动作自己的表单控件：从打开时的声明快照取 `submitAction` 等于该动作的表单字段，键必须命中，取值类型必须与声明一致（`text` 字符串、`number` 有限数值、`boolean` 布尔，缺省类型按 `text`）。别的动作的字段、未声明键与类型不符得到 `plugin_panel_input_invalid`；按钮等非表单动作带任何载荷得到 `plugin_panel_input_not_accepted`。校验先于惰性启动，被拒绝的调用不启动子进程，也没有任意键值转交可执行入口。
- 归属（附件 + 工作区 + 会话）、`commandId` 去重、动作是否在发布契约内、输入控件与授权复核依次裁决；任何一步失败都不启动 runner。runner 动作的已跟踪命令数与两类调用的在途调用数达到上限时直接拒绝（`plugin_panel_command_limit` / `plugin_panel_busy`）；runner 终态不淘汰，避免重复 `commandId` 重新变成可执行。
- 会话输入连接点不回 runner：动作在冻结视图里声明 `submits: "session-input"` 时，Host 从同一份声明取正文（按钮取固定 `text`，表单取 `textField` 归一后的值，受视图文本上限约束），向实例句柄冻结的会话提交一次 V4 `sendText`。目标会话、插件来源（`source.kind = pluginPanel`）与归属全部取自实例句柄，请求里没有这些字段，也不补模型、模式或投递偏好；命令经会话自己的 admission 与 `CommandInbox` 接纳，同一 `commandId` 只写入一次且不重放。
- 会话输入的回执窗口按实例滚动续期：已结算的输入回执按提交顺序退休，上限与已跟踪命令数共用同一常量，在途输入始终 pin 住，因此长驻面板提交次数超过上限后仍能继续提交，不会因固定额度永久只读。窗口内的重复 `commandId` 原样回放那一份终态；窗口外再次到达的 `commandId` 交回会话 `CommandInbox` 的既有幂等边界裁决（该会话仍保存的键返回原终态、不再写入第二条输入），面板不另立 admission 或幂等表。未越过 Host 边界的拒绝本来就不进会话命令终态表，窗口外的重复调用会重新裁决。暂挂队列确认态回答 `native_panel_input_confirmation_required`，越界后失败回答 `native_panel_input_failed`，其它拒绝收敛成 `native_panel_input_rejected`，正文无效是 `native_panel_input_invalid`；回执不带会话内容或队列快照。客户端在句柄失效时不再发起调用（`native_panel_input_detached`）。
- 关闭幂等：实例先摘除再异步回收子进程；关闭、附件 detach、租约归还与 Host dispose 期间的在途调用按 `plugin_capability_detached` 结算为 `rejected`，不交付迟到结果。
- 交付复核成功与失败一视同仁：`result` 与 `error`（含 runner 自身的中断）交付前都重取当前视图/执行绑定。绑定已归还、已撤权或已换代时，回执按失效原因结算为 `rejected`（关闭得到 `plugin_capability_detached`，撤权得到 `plugin_capability_revoked`），子进程的中断码不作为回执码；只有复核仍通过的执行失败才按 `plugin_runner_*` 交付 `error`。撤掉执行授权时迟到的 `result` 与其重复帧都不交付，已登记的 `commandId` 重放同一份 `rejected` 终态，新 `commandId` 在授权复核处被拒而不启动子进程，展示授权仍在时面板照旧以只展示形态打开。

- runner 面板的读授权按操作分别签发：打开时为动作 `requires` 里的每个读能力各签发一份目标恰为该操作 ID 的绑定；未声明、未授予或没有读口的能力只禁用需要它的动作，不影响其它动作。`session.read`（历史）与六个内容读授权互不隐含，也没有一次覆盖多项的 `grants`。
- `hostRead` 帧只带 `capability` 与内容选择器：既有 ui-runner 已要求该能力属于当次动作的 `requires`、目录里 `access: "read"` 且在本实例绑定集合内；内容读取在该操作自己的绑定上进入 `dispatchNativePluginContent`（见 `picode-native-plugin-content-read.md`），插件传的会话/工作区/路径字段整帧拒绝。
- 实例关闭、附件 detach、会话租约归还、撤权与换代都归还本次实例的全部读绑定；读口由 Host 注入（`createProtocolNativePluginPanel` 第三个参数）且只在面板 runner 层，网页沙箱拿不到。

## 验收

- 静态面板的 Electron 组件回归：`node packages/ui/test/native-plugin-panel-browser.mjs`。受控 Agent 服务下测试桌面/窄屏、禁用动作、端口换代重读与迟到快照丢弃；胶囊场景（`?capsule=1`）在同一渲染进程里挂载真实入口与正文，覆盖 Tab/Enter 手势、一次手势一次调用、可见错误回执与明暗主题令牌切换（见 [会话状态胶囊的原生插件扩展点](picode-native-plugin-session-capsule.md)）；不替代真实 ZIP 安装与配对手机验收。
- 不同插件可分别通过同一执行入口完成问答与状态更新；无 MCP 握手或原生反向处理器。混合插件的普通 MCP 声明继续独立有效。
- 无授权、旧版本、错能力帧、越界或摘要变化均拒绝执行或投影。管理面与会话同进程时，撤销问卷和状态在管理回执前生效；独立管理进程的回执只确认持久化，会话按持久化授权复核拒绝旧调用，不能据回执断定投影已清理。V4 问卷仍支持等待、取消和迟到回执拒绝。
- 纯声明工具策略在没有 MCP 声明时仍生效；未接通的能力不会显示可用或静默成功。
- 同版本重导入、就地改写与并发安装期间读取资源都得到「安装已失效」而不是混代的字节或入口；安装树里的链接、特殊文件与越界路径一律拒绝。
- 同一安装路径被两个 Host 引用时，各自的视图、授权与绑定互不复用；撤权、会话重载与附件换代后旧帧和旧资源请求失败。
- 运行时装配用真实授权库存验证：授予后签发绑定并按私有视图读取页面资源；撤销后同一绑定被拒；同内容重导入换代次后旧绑定按「安装已失效」失败。
- 客户端附件注入用真实 stdio 帧验证：载荷多写 principal 字段被拒；同一 attachmentId 重连后代次前进，旧连接的 attach 与 detach 都得到 `stale-generation` 且新连接的附件仍在；远端 workspace 得到 `unsupported-scope` 且没有登记附件。
- 本机桌面端口与配对手机经同一 registry 各自得到 desktop / mobile 附件，帧发到该工作区的实际 owner client；端口关闭按自己的实际连接代次断开。
- 同一 Host 的两个工作区启用状态不同时，装配一个工作区不改变另一个工作区已签发的绑定；`app` 作用域的 Host 级授权只在装配过该插件的工作区生效。并发装配与安装记录替换后，每个工作区只持有一份当前代次，且都指向同一份副本。贡献声明取自副本清单：发现目录里另一份清单更宽的面板入口与额外能力不生效。
- 按需 runner 用真实 `.mjs` 入口与真实安装视图验证：声明与已授予能力先于子进程；停止与取消发生在取得租约期间时不 spawn；取得租约后撤权则在 spawn 前拒绝；子进程退出后才归还视图租约；共享订阅按调用方撤权后丢弃排队事件并回收该调用方的租约；`result` 与 `error` 帧都在交付前复核。
- runner 面板派发用真实 `.mjs` 子进程验证：回执能被共享 `zcodeNativePluginPanelResultSchema` 读回，终态只有 `ok` / `error` / `rejected`（`succeeded` / `failed` 不再被接受）；子进程自报的 code 不出现在回执里；别的动作的字段、未声明键与类型不符在启动前被拒，按钮动作不接受任何载荷，载荷里补宿主字段则整帧被拒。
- runner 面板的在途调用用真实 `.mjs` 子进程验证（夹具只用确定性信号，不靠固定时长）：子进程先写下「已收到 call 帧」的日志再等测试放行，此时关闭面板得到 `rejected` + `plugin_capability_detached`，关闭后同一实例不再执行且没有第二个 `call` 帧；只撤 `session.panel.run` 时迟到的 `result`（含重复帧）不交付、回执保持 `rejected`，重复 `commandId` 拿回同一份 `rejected`、新 `commandId` 不再启动子进程，展示授权仍在时面板照旧打开且没有执行句柄。

- runner 面板的内容读授权独立：只授予 `session.panel.run` 与一项内容读授权时，要求它的动作可触发、要求另一项的动作不可触发；同一动作同时要求两项而只授予一项时仍不可触发。读取以该操作的绑定进入派发器（子进程看不到绑定与路径），撤权后的下一次读取失败，关闭后不再交付迟到结果。
- runner 的副本来源用真实安装记录验证：贡献声明与入口只从 `generationSnapshotForBinding` 得到的代次捕获副本读取，装配后改写安装树不影响已在跑的 runner，记录换代但 owner 未重新装配时拒绝创建。
- 面板失效观察用真实安装记录、真实授权库存与真实装配代次验证：授予 `session.panel.view` 且有活动会话租约时才签发不透明水位（形状可被共享 schema 读回），同一视图重复 `observe` 复用同一水位，改代次或换连接才换水位；第二个并发 `await` 与超出附件上限的 `observe` 都回答 `plugin_capability_busy`；没有活会话租约、未获授权、装配里没有该贡献时观测不成立。
- 观察的归还用同一份真实装配验证：静态面板（没有 runner 实例）卸载后按自己的水位 `release`，之后 `await` 与再次 `release` 都是 `closed`；撤权之后 `release` 仍然生效（它不重新裁决授权）；别的附件的连接拿同一水位 `release` 不影响原观察，原附件仍能继续停等；反复开合不同视图不再把同一附件的观察上限占满。
- 客户端消费用注入端口的确定性测试验证：`observe` 一定在 `open` 之前发出；`invalidated` / `closed` 之后先独立 `close` 旧句柄再重新 `observe` + `open`；`idle` 继续停等同一水位；卸载只 `release` 自己那次观察，迟到回执不会写进当前视图、也不会重放动作调用；Host 不支持 `observe` 时退回单次 `open`。
- 面板失效观察的结算用确定性信号验证（不靠固定时长等待）：撤权（`revalidateRevokedGrants`）、附件 detach、会话租约归还与 Host dispose 各自在停等窗口未被推进时就得到 `invalidated`；同一水位之后再 `await` 一律 `closed`；跨附件、跨视图与已退休水位也是 `closed`；窗口到期为 `idle` 且水位不变、可继续停等；记录换代（`invalidate`）后下一次停等边界得到 `invalidated` 而不是 `idle`。
