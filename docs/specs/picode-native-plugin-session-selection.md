# PiCode 原生插件会话用户选区读取（3.3 中间状态）

## 产品边界

- 本切片交付 OpenSpec `add-native-plugin-platform` 3.3「Session history and search」里**用户明确交付的消息选择**这一段的生产 seam：能力 ID `session.selection.read` 与派发模块 `apps/picode-cli/packages/bootstrap/src/picode-protocol-v4/native-plugin-session-selection.ts`。分页、搜索、游标与冷会话历史仍归 [历史授权交付](picode-native-plugin-history-dispatch.md) 与 [冷会话历史直读](picode-native-plugin-cold-session-history.md)，本文件不复制那套 DTO。
- 只读、按需、只按绑定会话：插件拿到的是用户在会话里**明确交付**的可见用户/助手正文选段，不是任意正文，也不是"当前屏幕上选中的东西"。思考、工具载荷与其他插件私有状态都不进入结果。
- `workspace.selection.read`（资源作用域，用户选中的文件/Git 项）与本能力是两条独立授权，互不隐含；带文件路径的选段只属于前者，本能力不发布它。
- 能力目录先登记 ID，`supported` 保持 `false`：宿主不会因为 ID 存在就宣告可用。真实手势接纳点、桌面与配对 Web 验收完成之前不切换。

## 交付事实的来源

```text
composer（用户点击「加入当前任务」）
  → buildPromptWithConversationSelections：正文末尾追加 `# userselect:` 块
  → 会话提交 → 权威转录（用户消息正文）
  → 插件 hostRead(session.selection.read)
  → 从可见用户行正文解析交付块 → 逐条证明 → 有界 DTO
```

- 交付块语法只有一份实现：`@picode/shared` 的 `formatDeliveredConversationSelectionsBlock` / `parseDeliveredConversationSelections`（`packages/shared/src/conversation-selection-delivery.ts`）。UI 拼接正文、Host 解析正文都调它，不各写一套正则；两份实现对同一份落盘正文给出不同解释是禁止的。条目上限 8 也来自同一模块（`CONVERSATION_SELECTION_MAX_COUNT`）。
- 新的输入上下文组把选区块放在代码注释、网页、PPTX 和插件上下文之后。Host 可从组的正文尾部读取选区。历史渲染器同时识别旧顺序，恢复的 Goal 输入仍按既有长度边界分别渲染各组。
- 因此「交付」这个事实归权威会话转录所有：它随用户消息落盘，读取不依赖 UI 内存、不依赖渲染器在线，也不需要任何选区登记表或订阅水位。
- V4 `sendText` 在接纳前使用同一个尾块解析器。带 `pluginPanel`、`pluginUi` 或 `genUi` 来源的代发输入若携带选区交付块，命令校验失败，无法进入空闲提交或忙时队列。
- 既有 Pi JSONL 文本无法证明历史交付块由哪个入口写入。能力仍保持目录禁用，既有转录的来源边界和真实双端手势验收需在启用前落实。
- 旧的 `# Conversation selections:` 块带内部身份（会话、行号、内容类型），只作历史渲染的兼容路径，Host 不解析、不发布。

## 身份与授权

```text
Host 装配（真实连接 + 真实会话 + 授权库存）
  → NativePluginAuthority：附件 → owner 租约 → issueBinding（能力 session.selection.read / 作用域 session）
  → 本适配器：绑定 = 唯一身份来源；载荷是严格空对象
  → verifyBinding（读取前）→ getSession → 工作区核对 → 可见正文
  → deliver（读取后、交付前再复核）→ 结果交给 Host 通道
```

- 目标会话是 `scope.sessionId`，工作区是 `scope.workspaceKey`。绑定目标必须是公开目录里当前契约的 `session.selection.read`（`family:"capability"`：同 ID、同 `contractVersion`），作用域必须是 `session` 且带非空 `sessionId` 与非空 `workspaceKey`；目录不认识该 ID、旧契约版本、legacy kind 绑定、工作区级/资源级作用域一律拒绝。
- 载荷是 `strictObject({})`：会话、行号、消息 ID、工作区分支、插件、附件、时间范围都没有入口。插件不能指定"读哪一条"，也不能用某条消息 ID 探别的内容。
- 授权复用既有 `NativePluginAuthority.verifyBinding` 与 `deliver`（由调用方注入，不新建第二份授权状态）：读取前复核一次，`deliver` 在读取前后各复核一次。撤权、重装、安装副本换代、附件换代与租约轮换都会让本次读取失败，已读内容不交付。
- 工作区核对复用 `isSessionWorkspaceBound`（与会话列表、历史读取同一表达式：`workspaceID?.trim() || path || directory`，严格相等，不归一化、不前缀匹配）。取不到工作区 key 时 fail closed。

## 证明链

交付块里的文本是用户选的，选段来源在块里**没有**记录；所以每条选段都要用可见正文重新证明：

1. **交付行（物理行）**：在活跃分支上从新到旧找第一条带交付块的可见用户行（`userInput` 且 `origin:"realUser"`；JSONL 源还要求稳定 entry id）。它的 `messageId` 与 `createdAt` 就是这次交付的物理身份，插件不能指定。
2. **证据行（当前行）**：每条选段必须出现在**更早**的可见行正文里（用户或助手正文，严格 `substring`）。比对的是**可见正文**：更早的用户交付行按 `parseDeliveredConversationSelections` 去掉自己的 `# userselect:` 块，块里的旧选段 JSON 因此不能给后面的选段作证。交付行自己一定含这段文本，同样不参与自证。同一段正文在多行出现时取最近的一行（当前行）。
3. **冻结附件/会话**：两份身份都来自同一次读取的绑定会话与工作区；插件载荷既不参与寻址，也不能扩大范围。

- 能作证据的只有可见用户/助手正文：`userInput(realUser)`、可见 `assistantText`（排除子代理结算行）、JSONL 稳定行、持久消息按 `getConversationMessageProjectionPolicy`。结构行、思考行、工具行既不是交付者，也不作证据。
- 证明不了的条目一律不发布，只计入 `excludedCount`（只有数量，没有内容）：文件选段（带 `path`）、空文本、只在思考/工具里出现的文本、块里的重复或超限条目。
- 发布条目只有 `{ messageId, role, text, truncated }`：`messageId` 与 `session.read` 的 messageId 同一表达式，`text` 按历史单条上限截断并标记。不发布路径、行号、附件 ref、思考或工具字段。
- 一次读取最多发布 8 个选段（与编排端上限同一来源），超出部分计入 `excludedCount`。
- 结果 DTO 只有两种形状，声明在 `packages/shared/src/picode-protocol/native-plugin-session-selection.ts`（`zcodeNativePluginSessionSelectionResultSchema`）：
  - `{ kind: "selection", sessionId, delivery: { messageId, createdAt }, selections: [...], excludedCount }`；
  - `{ kind: "empty" }`：活跃分支上没有可读交付块，插件不能据此推断任何正文。
- 证明在可见正文原文上做，发布时才截断：原文读口是 `plugin-session-history.ts` 的 `readPluginSessionVisibleText`（与历史分页同一份来源选择与可见性判据），`toHistoryEntries` 仍只在发布时套用单条上限。

## 内容源与冷读

- 与 3.3 历史同一优先级：`active`（调用方持有该会话的 V4 投影行）→ `jsonl`（工作区限定的 Pi 转录）→ `durable`（持久消息）。来源由宿主按"谁是转录所有者"选择，插件不能指定。
- 读取按需发生：没有请求就不读转录；不缓存结论、不建订阅、不留事件水位。冷读不 resume Agent、不建 runtime record、不启动扩展、runner 或 MCP。
- 会话已加载时只读投影行，不读持久消息；冷读沿用 JSONL 的工作区限定目录与 header `cwd` 归属证明，以及持久侧的分支选择（rewind 后旧分支的交付块不发布）。

## 接线

- CLI 面板实例在打开时按动作 `requires` 为该能力单独签发绑定（与 `session.read`、六个内容读并列）；缺少读口与未授权同义，只禁用需要它的动作。动作仍是「写 + 真实手势 + `requires` 包含 `session.panel.run`」：追加这一项读授权不扩大执行权。`session.read` 不隐含它（面板用例覆盖了这一条）。
- runner 的 `hostRead` 只在本实例登记过该绑定、且绑定复核通过时交付，读前读后各复核一次（`native-plugin-runtime-runner.ts` 的 `SESSION_SELECTION_CAPABILITY` 分支）。
- 读口以 `readSessionSelection` 追加为面板装配的最后一个位置参数（在既有的会话历史、内容读、会话输入与冷历史之后），避免改变既有位置参数的语义。
- Host 侧 `server.ts` 只做一段端口注册（与 `session.read` 同一注入形状）；派发与证明全在 `native-plugin-session-selection.ts`。`plugin-session-history.ts` 暴露同源的"可见正文原文"读口，不与历史 DTO 各写一套来源选择。

## 错误

- 自有码：`selection_request_invalid`（载荷不是严格空对象）、`selection_capability_invalid`（目标不是当前 `session.selection.read` 契约）、`selection_scope_invalid`（不是带会话与工作区的 session 作用域）、`selection_workspace_mismatch`（会话属于别的工作区）、`selection_workspace_unverifiable`（会话没有可核对的工作区 key）。
- 会话不存在沿用 `history_session_not_found`，JSONL 读不出沿用 `history_jsonl_unreadable`：同一份解析器，不自造第二套码。
- 授权错误保留 `NativePluginAuthority` 的结构化 `code`（`plugin_authority_*`）；本层不包装、不降级、不改写文案。

## 验收场景

- **用户选段可读**：用户在助手消息里选一段并加入当前任务，随后读取得到该段正文、`role:"assistant"`、证据行 `messageId`，以及交付行的 `messageId` 与 `createdAt`。
- **思考与工具不外发**：交付块里只在思考行出现的文本、只在工具卡出现的文本都不发布，只体现在 `excludedCount`。
- **交付行不能自证**：块里带一段只出现在交付行自身的文本（本来不在任何更早可见行里）时不发布，不因"块里写着"就当真。
- **目标不被载荷改写**：载荷带 `sessionId`/`messageId`/`workspacePath`/`rowId` 或多任何字段时按 `selection_request_invalid` 拒绝，且不触发会话读取；拿别的会话或工作区作用域的绑定读取按 `selection_capability_invalid`/`selection_scope_invalid` 拒绝。
- **工作区绑定**：绑定工作区与会话权威目录不一致时按 `selection_workspace_mismatch` 拒绝，`messages` 与 JSONL 都不被调用；会话缺工作区 key 时按 `selection_workspace_unverifiable` 拒绝。
- **冷会话按需读**：无挂载页面的已授权会话同样能读到最近一次交付；读取只调用 `getSession`、`messages` 与限定 JSONL 读口，不建运行时、不启动 Agent。
- **分支切换**：rewind 之后旧分支的交付块不再发布，活跃分支上的交付块照常证明（证据行只在活跃分支里找）。
- **撤权/换代**：读取前复核通过、撤权发生在异步读取期间时，交付前复核失败，本次调用不交付任何选段。

## 限制与仍未接入

- 目录 `supported` 仍为 `false`，3.3 也未勾选：渲染器真实手势接纳点、桌面与配对 Web 的选区验收尚未做。
- 只有"最近一次交付"：没有按消息 ID 取历史交付的选择器，也没有 `session.selection.changed` 订阅。更早的交付需要明确用例再加，不提前发布形状。
- 文件选段仍只属于 `workspace.selection.read`（该能力同样未接入），本能力不发布路径。
- 长会话的 JSONL 冷读仍每页整份解析一次（与 3.3 历史同一限制），本切片不引入分段读口。
- 证明是严格子串：选段的渲染文本若与落盘正文的空白不一致（跨多个 Markdown 块的选区），证明会失败并计入 `excludedCount`，不会放宽成模糊匹配。
