# 打开耗时

时间线第一次把某个 `sessionKey` 的行提交进 DOM 后，打一行 `ui.v4.conversation.first_frame`。`firstFrameRenderMs` 只算这次渲染到 layout，不算宿主读 jsonl 或建 Pi 会话。没有行不打。草稿（`sessionKey` 为 `draft`）不打。换会话再打一次。生产构建走 lifecycle 日志。宿主三段耗时见 `apps/picode-cli/packages/pi-host/SPEC.md`。

## 待生效引导取消

- 可取消入口只对 reserved + steering 的 GUIDE 展示；submitting 阶段尚无 SDK 队列对象，不显示取消按钮。取消按钮放进对应用户气泡的悬浮操作组，使用图标按钮和无障碍名称；鼠标悬停或键盘聚焦时显示对应的取消/重试提示，不显示行内文本；触屏设备直接显示操作组。只读视图不提供入口。
- 待生效期间用户气泡左侧显示带无障碍名称的加载图标，替代独立的“等待引导当前任务”状态文字；取消收口失败时仍显示可重试状态文字。
- SDK 撤回成功但 durable cancelled 收口失败时，队列投影保留 `cancelSettlementPending` 条目，显示可重试的取消收口状态；重试只提交账本收口，不再次操作 SDK 队列。只读视图不提供操作入口。
- 消费已获胜、普通队列项和已移除条目不展示为可取消 GUIDE。

## 对话工作折叠

## 行为

一个 turn 里的 assistant 正文（`assistantText`）是工作折叠的边界，不进折叠内容。

- 正文始终显示在块外。
- 两段正文之间的工具和思考各自成一块，单独折叠，互不影响。
- 只有空白的 assistant 正文不是边界，也不显示。工具回合里模型常带一段 `\n\n`，它不能把连续终端调用切成多块。
- 每块标题只报自己的工具次数和时长（「调用 N 次工具，工作 …」），块一结束就固定，不跟着整轮计时走。
- 正在工作的那一块报当前动作；工时和次数不在这里，归轮尾那行。这一块默认展开，箭头随时可点，跑着也能收起。第一块结束得早时只报那次调用的耗时，不会顶着累计工时一直走秒。
- 动作按 dsh 的 `ProcessActivity` 分类（`v4/workChunkActivity.ts`）：读、读图、搜索、写、改、命令、代码、网页搜索、网页抓取、子智能体、计划、提问、技能，其余工具落到「正在调用工具」；工具名按 snake_case 归一，`Read` 与 `read` 是同一个动作。
- 每个动作备三条同义文案，按「块 key + 净工时」每 8 秒顺次轮换（`workActivityPhraseKey`）。不取随机数：同一块同一个工时永远算出同一条，否则每秒重渲染都在闪字；不同块起头不同，跨对话不重复。
- 状态分三种：参数还在流（`inputStreaming`）说「准备…」，开始执行说「正在…」，等审批说「等待你的操作」。准备态只有一句，不参与轮换。
- 判定先看还有没有在跑的工具；explore 的父阶段会跨过子工具 success，所以这块是当前阶段时，落定的子工具仍报它的动作。没有在跑的工具才取最后一条看得见的行，空的思考行（`reasoning_start/end` 的空 block）不参与。
- 轮尾运行行只显示「转圈图标 + 本轮净工时 + 整轮工具次数」，例如 `⟳ 用时 2 分 11 秒 · 调用 20 次工具`（`chat.loading.workStats`）。逐步耗时归属各 assistant 文本/思考行和工具调用行，不在轮尾重复显示当前步骤。工具数按整轮 `assistantWorkRows` 的 `toolCall` 行累计，用户中途插话形成多段也合计整轮。
- 图标和数字都用中性色阶：图标 `text-foreground-subtle` 实色转圈，数字走与工作块标题同一套扫光（`zcode-working-shimmer`，底色 `foreground-subtle`、高光 `foreground`）。扫光是 `background-clip: text`，只包数字，不能包住图标。秒数走等宽数字位，宽度不跳。
- 重试提示沿用轮尾运行行的样式：同一个中性色转圈图标、`text-ui-base`、`gap-1.5` 和 `zcode-working-shimmer`，不再额外增加高度、横向内边距、字重或另一套渐变。第一次重试就展示次数，存在失败记录时仍可点击展开详情。
- 重试提示只读 Host 的 `control.apiRetry`。Host 恢复输出并清空该字段后，当前行立即恢复工时 / 工具次数；UI 不保留重试状态副本，不用计时器或历史正文猜测恢复。历史轮不展示当前会话重试状态。
- 中断轮的「已停止」挂在最后一块工具块上。
- 没有可折叠的工具块可切时（例如一轮只有正文），状态行同样只报动作（「正在回答」），工时和次数仍只在轮尾。
- 时长报的是净工作时间：「这个活干了多久」，不是用户等了多久。权限审批、`ask_user_question` 提问和 workspace hook 审核的等待不算工时。等待区间由 CLI 投影按 `permission_requested`/`permission_resolved`、`workspace_hook_review_requested`/`workspace_hook_review_settled` 的事件时间戳累计，客户端不自行判断谁在等。运行中整轮用 `waitedMs` 加当前 `waitingSince` 继续扣，等待期间秒数不走。
- 后面的块标题同样写出这一块的工具次数和时长，始终有箭头，可以单独收起。
- 工作已经结束的工具区默认收起。轮次还在跑时，只展开最后一块、且后面还没有 assistant 正文的工具区；正文一出现，前面的工具区就收起。用户仍可手动展开已结束的块。轮次结束后全部默认收起。
- `ask_user_question` 留在折叠外，收起工作块时问卷还在。
- `<process_event>` 通知（Pi process 插件的 `pi.sendMessage` custom message）借 `assistantText` 行承载，但**不是正文**：它不切开折叠、不当最终答复的动作挂点、不进分享/复制的正文拼接，也不把块标题改成「正在回答」。「这是不是正文」只认 `v4/processEventText.ts` 的 `isAssistantBodyTextRow`，不要在别处再写 `kind === "assistantText"`。
- 通知折进工作块里，当一条状态行：图标列与「思考」「终端」对齐（`ActivityIcon` + 一行 subtle 色文本），只显示 `<summary>`；长了截断，悬停看全文。原始 XML（`command`/`exit_code`/`matched_line`）不上屏。分享页的只读时间线同一口径。
- 纯 Computer Use response 里的正文仍留在 CUA 分组内，不用它切开分组。
- 压缩分隔线，以及折叠区外的插件 UI 卡片，不进这些块。
- 分段时长与整轮同一口径：`workSegments[].activeMs` 同样排除等待，运行中用 `workSegments[].waitedMs` 加 `waitingSince` 扣。
- 一块里的连续工具项内容区限高 `min(400px, 50vh)`，超出在块内滚动，能滚的方向上给 24px 渐隐（口径照 dsh 的 `ChatGroupSeat`）。只有一块里至少两个工具项时才套这层限高，单张工具卡不套：它自己的输出区已经限高，再加一层只是多一条滚动条。
- 限高容器只装工具和思考，不装正文。正文混进滚动框会让读正文也得先在框里滚一遍。
- 压缩摘要（`timelineMarker` 的 compact / branchSummary）展开后套同一个限高容器，但不吸底：它动辄几千字，不限高会把后面的轮次顶出几屏；摘要是静态内容，没有尾部可跟。
- 运行中的块自动吸底，新工具一出现就在视野里；读者自己往上滚过之后停止吸底，直到重新滚回底部。已结束的块不吸底，保持读者自己的位置。
- 块内滚到边界时把滚动交还给页面（`overscroll-behavior-y: auto`），不能把指针锁在块里。
- 块内只纵向滚：`overflow-x: clip`，不因为内容横向溢出一冒出横条，也不给这一层加宽度上限。横向溢出交给工具卡自己的输出区处理。
- assistant response 耗时在对话时间线中按 `assistantResponseId` 去重：优先由同 response 最后一条可见且有可信时长的 reasoning 行显示；没有可见 reasoning 时才由最后一条有可信时长的工具行承载，不回退到正文。reasoning 结束以及后续工具出现、开始执行或完成都不移走思考标题的 response 耗时，工具执行耗时仍独立展示。耗时随唯一 owner 行受折叠状态控制，不在折叠外的正文行重复显示；工具一旦开始执行，执行耗时继续独立显示。缺少 `assistantResponseId` 的旧数据不推测分组，仍按可信行字段展示。思考和工具步骤的可见耗时统一为「首 {ttft} · 总 {duration}」，统一使用 `text-ui-base`。「首」只读所属 response 的 `assistantResponseTtftMs`，首个有效内容到达后固定，同一 response 共享；缺值时整项省略，不自行估算。「总」沿用现有响应/执行计时，缺值也整项省略；仅有首字数据显示「首 {ttft}」，仅有总耗时显示「总 {duration}」，两项都有才使用中点分隔，两者都不可得时不显示标签。中英文及无障碍标签采用同样规则，不显示横线占位。assistant 正文不显示步骤耗时，包括独立响应、纯正文、流式正文和只读分享；正文与操作栏照常显示；工具摘要在工具名后、参数摘要前显示耗时，执行开始前显示 response 计时，出现 `executionStartedAt` 后切换为执行计时；阶段信息仅保留在无障碍标签中。工具参数摘要最多占摘要行可用宽度的 80%，超出单行省略，耗时保持单行。耗时不单独占一行。实时行由时间线 live-tail ticker 派生，完成行只读投影到 V4 row 的最终时长；分享只读时间线同样显示已持久化的行级时长。V4 reasoning row 禁用通用 Reasoning 组件的本地计时，每个思考标题最多显示一个、且只来自行级时间事实的耗时；耗时紧跟「思考」标签并显示在流式摘要之前。缺少可靠起止字段的旧行不推测。逐步耗时不参与轮次净工时与会话累计统计；工具执行起点单独存储，不改写累计 `toolMs` 所用的 `startedAt`。
- reasoning 的持续时间在折叠和展开时都由行级 live-tail ticker 继续更新；折叠只影响正文是否挂载，不暂停或重置计时。
- reasoning row 的旧 `durationMs`（相邻事件推导的片段跨度）不替代 assistant response 耗时，也不作为缺少 response 测量时的回退。
- assistant text/reasoning 内容段可以先于所属 response 结束；只要行上仍有 `assistantResponseStartedAt`（Host 尚未结算该 response），即使 row 已是 `complete` 也继续用 live-tail 时钟展示 response 耗时。Host 结算 response 时清除此起点并写入最终 duration；缺少可信起点的历史行仍不推测。
- 时长报的是净工作时间：「这个活干了多久」，不是用户等了多久。权限审批、`ask_user_question` 提问和 workspace hook 审核的等待不算工时。等待区间由 CLI 投影按 `permission_requested`/`permission_resolved`、`workspace_hook_review_requested`/`workspace_hook_review_settled` 的事件时间戳累计，客户端不自行判断谁在等。运行中整轮用 `waitedMs` 加当前 `waitingSince` 继续扣，等待期间秒数不走。

每一块的开合状态只活在对应 UI 组件里，不是会话事实。刷新后回到上面的默认开合。

块内滚动位置和「是否贴底」同样只是 UI 局部状态，不进协议，也不跨会话记忆。

# 本轮用量

## 行为

- 在每轮对话末尾的操作栏里渲染一个用量 pill，位置紧跟在复制、反馈、fork、hook 按钮之后，消息时间戳之前，与 dsh 同一处。标题写「用量 N tok」，N 是本轮总 token 数（未缓存输入 + 缓存读取 + 缓存写入 + 输出）。
- 点 pill 从上方弹出明细，再点外面或再点一次收起。弹出层列出：提供方 / 模型、缓存命中率、未缓存输入、缓存读取、缓存写入（为 0 时省略）、输出、本轮吐字速度。开合状态只活在这个 pill 里，换会话或刷新后回到收起。
- 操作栏常显，不依赖悬停。它排在所有轮内内容（包括 `assistantTailRows`）之后，占文档流高度，不做浮层，否则会压住下一轮。
- 缓存命中率是 `cacheReadTokens / (inputTokens + cacheReadTokens + cacheWriteTokens)`。Pi 的 `usage.input` 不含 cache，三类互不相交，相加就是这一轮的 prompt 总量。不能用 `cacheReadTokens / inputTokens`：实测 `input=22`、`cacheRead=3840` 会算出 17400%。
- 吐字速度是 `outputTokens / (llmDurationMs - ttftMs)`。分母是首 token 之后的解码时间：工具执行、等待审批都在首 token 之前或之外，自然不进分母；思考 token 计入 output，所以思考那段的解码时间留在分母里。`ttftMs` 缺失，或者扣完不足 100ms（墙钟差值不可信）时退回总时长。输出为 0、或算出来不足 1 tok/s 时不显示这一行。
- 卡片只统计当前会话自己的模型调用。子代理在独立会话里跑，它的 token 不计入父轮的这张卡。
- 提供方与模型取本轮最后一次模型调用。一轮里换过模型时卡片只显示最后一次，不按调用拆开。
- 运行中的轮同样显示，数字是本轮到现在为止的累计值，随每次模型调用更新。
- 历史会话重开后卡片照旧显示。用量和时长跟着 assistant 消息一起落 jsonl，重放时从消息本身读，不从重新计算的时间戳猜。

## 所有者

步骤耗时仅由思考与工具展示；正文始终不显示，独立响应、纯正文、流式、旧数据和只读分享一致。工作块开合只控制内部工作项，正文仍是独立的 flow item，内容与操作栏保持原样，不增加正文与工作块的状态关联。

本轮用量的所有者是 CLI 投影（`apps/picode-cli/packages/pi-host/src/projector.ts`）。它从 Pi 的 `message_end` 读 `usage`、`timestamp`、`durationMs`，累加进 `turnHeader` 行的 `usage` 字段，客户端只读不算。

步骤 TTFT 由 Host 在收到首个有效文本、思考或工具内容时冻结；live 没有增量时，最终内容到达也构成首输出。该 response 的步骤行共享 optional `assistantResponseTtftMs`，之后创建的工具继续继承，首字耗时不受工具执行阶段或折叠影响。SDK 没有消息 ID 时，Host 生成只用于分组的本地请求键，不把它当作持久化消息节点。轮次及会话聚合 TTFT 沿用原有 `firstTokenAt` 事件判定，与步骤的有效内容口径分别管理，命中率、总量和解码统计保持不变。历史重放没有首 token 时刻时缺省，UI 省略「首」，仅有首字数据则省略「总」，两者均缺失时不显示标签，中英文及无障碍标签一致；snapshot 重连及分享保留测得的值。

`cost` 不参与这张卡：订阅制下目录价和实际账单不是一回事，模型配置里的 `ZERO_COST` 也会把它按 0 写出。

## 失败

`usage` 缺失（legacy 消息、provider 不报用量）时不画 pill，不拿 0 填充。`usage` 全零（失败、中断、deferred 回填的调用）时整次跳过：它既不占 token 也不占时长，否则一次失败尝试会把整轮的首 token 等待抹掉。`durationMs` 缺失时只隐去吐字速度那一行，其余字段照常显示。

# 会话统计

## 行为

- 在输入卡片正下方渲染一行居中的统计，位置与 dsh 的 composer dock 一致。从左到右：会话 pill、token pill、Pi 扩展状态图标。空会话（累计 token 与轮次都为 0）时不渲染任何分析项，整行隐藏。
- 会话 pill 写「N 轮 M 步」，有解码速度时接上「· X tok/s」。点击从上方弹出明细，列出模型用时、工具调用用时、首 token 平均（TTFT）、输出速度（TPS）——与 dsh 的会话统计面板同一组指标，每项有值才显示。一条耗时都拿不到时 pill 不是按钮，纯文本展示，不弹空面板。token pill 写「X tok · 缓存命中 Y%」，X 是会话累计总 token 数。点击弹明细：缓存命中率、未缓存输入、缓存读取、缓存写入（为 0 时省略）、输出，标题右侧给精确总量。弹窗里每个 token 数都带 `tok` 单位，纯数字看不出是 token 还是次数。再点外面或再点一次收起，开合状态只活在这个 pill 里。
- 数字简短显示（`7.9K`、`1.2M`），弹窗里给精确值带千分位。字号比正文小一档，用三级文字色，数字用等宽数字（`tabular-nums`）避免跳动。
- 行宽不够时标签省略号截断，图标不缩；不换行、不横向滚动。pill 内部必须是 flex 容器：纯文本分支用裸 `span` 时 `h-6`、`gap`、`items-center` 对 inline 元素全部失效，图标与文字会折成两行。
- **一步 = 一次产生了用量的模型调用。** 失败、中断、deferred 回填的调用 Pi 给全零 `usage`，不计步也不计 token，与本轮用量的过滤同口径。**一轮 = 一次开轮**，重试再发的 `agent_start` 不开新轮，也不重复计轮。
- 时间指标只累加真实可得的时长，缺数不拿墙钟估。模型用时取 `message.durationMs`；解码时长是「总时长 − 首 token 等待」，只在两者都有时累加；输出速度是 `decodeTokens / decodeMs`；工具耗时取工具行 `startedAt` 到 `endedAt` 的差值——重放 jsonl 时这两个时间共用同一个落盘时间戳，所以历史会话的工具用时会偏低，宁可为 0 也不编。
- 缓存命中率是 `cacheReadTokens / (inputTokens + cacheReadTokens + cacheWriteTokens)`，与本轮用量同口径。分母为 0 时不显示这一段，不留 `0%`。
- 统计只算当前会话自己的模型调用，子代理在独立会话里跑，不计入父会话这行。
- 历史会话重开后数字仍然是全量。Pi 回放把 jsonl 里 assistant 消息的 `usage` 搬回 `message_end`，同一个投影逐条累加，与实时同一条代码路径。
- 重放是幂等的。切分支、编辑重发、子代理 historyWatch 重画都会重新 replay 整份 jsonl，而累计量不在行里、`reload` 不会自动清它——所以 `reload` 必须先归零再重放，否则同一份历史会被反复累加，切一次分支数字就翻一倍。
- 回退与切分支一律走整份重放，不用「只删尾部行」的快捷路径：删行只清掉可见内容，而累计量是从事件流累加出来的，拆不回单个行，不重放就会把被回退掉的那条分支继续算在总数里。

## 所有者

会话累计量的所有者是快照的 `usage.cumulative`（`packages/shared/src/picode-protocol-v4/snapshot.ts`），由投影单点写入，客户端只读不算：

- Pi 路径：`apps/picode-cli/packages/pi-host/src/projector.ts`。`recordTurnUsage` 在累加本轮用量时同步累加 `cumulative` 与 `steps`，`startTurn` 累加 `turns`。
- store 物化路径：`apps/picode-cli/packages/bootstrap/src/picode-protocol-v4/product-projection.ts`，`onModelComplete` 累加 token 与 `steps`，`onTurnStarted` 累加 `turns`。

不引入种子：冷恢复时 Pi 投影本来就要逐条重放 `message_end`，累计量自然补齐，再写一份 seed 就会出现两个写入方。`usage.contextWindow.usedTokens > 0` 那类早退门只该管上下文水位，不该拦累计量。

计数不在种子里。`seedUsage` 只补 token 水位，轮次与步数保持当前值；旧 Host 发来的快照没有这两个字段时 schema 按 0 补齐，不能让整帧校验失败。

## 失败

`usage` 四项全零的调用整次跳过，不占步数也不占 token——包括冷恢复合成的零用量 `ModelComplete` 占位事件，否则重开一次历史会话步数就白涨一轮。累计量单调递增，不因轮被中断或失败回退。历史会话若 jsonl 里本来就没写 `usage`（早期会话），累计值从 0 起算，不拿上下文水位反推。

# 分支摘要

## 行为

- 完成后的分支摘要默认收起。点分隔线展开或收起，文案带「查看摘要」，与压缩摘要同一套开合。
- 总结进行中（「正在总结被丢下的内容」）分隔线上没有停止按钮。停止只走输入框的停止按钮。

## 所有者

开合状态只在这一行的分隔线组件里，不是会话事实。刷新后回到收起。

# 输入框待办抽屉

## 行为

- 设置「显示待办」不再显示历史 `TodoRead` / `TodoWrite` 工具行。这些行在消息流里始终不渲染，包括嵌在分组里的整张工具卡。消息流里也不再放待办卡。
- 开关打开，且当前快照的 `plannotator-progress` 能解析出条目时，待办用待发信息同款顶条：圆角顶边、边框、不透明 `#f0f0f0`，底边垫在白底输入框后面，不包住输入框。默认收起，只留当前项和完成数。点这一行展开全部条目，再点收起。高度沿用工具卡的折叠动画，箭头在 300ms 内转 90 度。
- 开关关闭、widget 缺失或没有可解析条目时不画抽屉。分享流程换成分享底栏时，抽屉跟着输入框一起让开。
- 不把 widget 写成工具行，不进会话历史，不改协议。清单只跟当前快照里的 widget。重开后要等插件再次 `setWidget`。
- 状态面板的待办段不受这个开关影响。两处可以同时出现。

## 所有者

widget 文本的所有者是 Pi extension UI（`setWidget` → 快照 `extensionWidgets`）。抽屉只读这份快照，不另存一份清单。开关是应用设置 `messageStreamShowTodos`。展开或收起只活在这个抽屉里，换会话或刷新后回到收起，不是会话事实。

## 失败

解析不出 `☑` / `☐` 行就当没有清单，不画空抽屉，也不报错。

# 状态面板里的子智能体

## 行为

- 正在运行的一行只显示角色名（`subagentType`，例如 `scout`，中文界面显示「侦察」），不显示任务摘要，也不把工具名 `subagent` 当成角色。角色名为空时留空，不回退到摘要。角色名右侧同一行是这次子会话的用量 pill。
- 用量 pill 写「总量 + 单位」（`83K tok`，24px 高，和模型 chip 同高），点击在卡片内展开或收起明细；点它不打开子会话。没有 `usage` 时不画 pill。
- 等待或阻塞且没有用量时，pill 的位置换成一个小胶囊状态文字（复用 `subagentDirectory.status.waiting` / `blocked`，虚线边框）。
- 时长独占一行。模型、思考档和停止排在下一行，高度都是 24px。停止是同高的图标按钮，不带「停止」文字，也不和下拉框挤在同一行里换行。
- 时长后面接吐字速度（`42 tok/s`）。没有输出、没有时长或不足 1 tok/s 时整段不出现。
- 卡片底部贴一条 3px 的用量构成条：缓存（读取 + 写入）、未缓存输入、输出三段，宽度按 token 占比，颜色依次用 `--color-usage-chart-1` / `--color-usage-chart-2` / `--color-usage-chart-3`。总量为 0 时不画。
- 展开的明细是两列六格：缓存命中率、未缓存输入、缓存、输出、吐字速度、总用量，下面一行三色图例。开合只活在这个面板里，换会话或刷新后回到收起。
- 数字只由 `turn-usage` 的派生函数算：总用量 = 未缓存输入 + 缓存读取 + 缓存写入 + 输出；命中率 = 缓存读取 ÷ prompt 总量，没有 prompt 时写「—」，不写 0%；吐字速度低于 1 tok/s 不显示。token 固定用 K/M 单位，不跟 locale 走。
- 点分区标题「智能体」打开子智能体目录。右侧箭头仍只负责展开或收起这一区，并且一直可见。没有父会话或没有目录回调时，标题恢复成展开开关。
- 「已结束」页脚仍打开同一个目录。

## 所有者

运行中的子智能体事实仍是会话快照。分区开合仍在 SessionPane 的 `agentSectionOpen`。打开目录仍走已有的 `onOpenSubagentDirectory`，不另开一条路径。

子会话用量挂在 `snapshot.subagents.running[].usage`（`TurnUsage` 形状）：Pi 宿主订阅子会话的 `message_end` 在活表里累加，`publishSubagents` 去抖后把累计值写进快照；内核路径（`materializeSubagentProjection`）不产用量，对同一子会话沿用上一次的 `usage`，冷恢复 seed 则缺席，UI 自动退回原来的三行。UI 只格式化，不重算口径。

## 失败

目录打不开时不画一个点了没反应的标题。停止仍只在这一行有唯一的活会话控制句柄时出现。

没有 usage 时 pill、构成条和明细都不渲染，卡片回到三行；明细里的缺失值写「—」。用量不写进 `EndedSubagent`：结束后的卡片不在这个面板里。

# 子智能体角色名的展示语言

## 行为

内置角色的名字是英文 wire 名（`worker`、`evidence-auditor`），它同时是 `picode_subagent` 的 `agent` 入参、`.role` 文件内容、设置页 md 文件名和日志里的值。界面按当前语言展示它们，但不改这些名字本身。描述同样处理。

- 中文界面显示中文名（`worker` → 「实现」，`evidence-auditor` → 「证据核对」）和中文描述；英文界面仍是源定义里的原文，观感不变。
- 只翻内置角色。用户自建角色、插件角色和宿主兜底值（`subagent`）原样展示：那些名字和描述是人给的，不是词条。
- 词条缺失时回退 wire 名或原文，不把 i18n key 打到界面上（`formatMessage` 缺 key 会原样返回 id）。
- 子会话没有自己的标题时，宿主拿角色名当标题，侧边面板 tab 因此会显示成 `worker`。只有整串等于内置角色名才翻译，任务标题是自由文本，不做词条匹配。
- 翻的是展示：点角色名打开的侧栏、日志、`~/.pi` 里的文件、派发参数、以及拼进 `picode_subagent` 工具说明的角色目录（`host-capabilities.ts` 的 `- <name>: <description>`）都还是原文。换语言不会让历史会话指向另一个角色。

## 所有者

`packages/ui/src/lib/subagentDisplayName.ts` 是唯一所有者。词条放在两个 locale 文件的 `subagent.builtin.<name>`（名字）与 `subagent.builtin.<name>.description`（描述）下，不放进 `@picode/shared` 的角色定义：那份定义同时供 CLI、宿主和系统提示词消费，翻译进去会污染提示词和派发名。

改名字表时两边一起改：`BUILT_IN_SUBAGENTS` / `BUILT_IN_SUBAGENT_NAMES`（`packages/shared`）是角色清单与英文原文，locale 文件是展示名与译名。英文描述词条必须与源定义逐字一致，有测试卡住这一点。

## 展示点

返回角色名的入口调 `subagentDisplayName`，返回描述的入口调 `subagentDisplayDescription`：

- 子智能体工具卡摘要行（`ToolCallBlocks/renderers/subagent.tsx`）与 Agent 卡（`renderers/agent.tsx`）。
- 状态面板运行列表（`v4/ConversationStatusPanel.tsx`）。
- 后台结算卡（`v4/ConversationSubagentSettlementCard.tsx`）。
- 子智能体目录（`app-shell/SubagentDirectorySidePane.tsx`）。运行区读取当前目标的 V4 活表投影，结束计数、条目和游标一起取自已成功加载的目录页。初次加载、失败（可重试）和成功空态有独立反馈，刷新保留现有条目。Host 后台扫描失败时，即使目录版本未变化也显示失败和重试。分页在途的失效信号合并为一次补查，版本不一致从首屏恢复已加载范围。lease 和查询共享解析后的 workspace identity、remoteSessionId、父会话及连接代次，切换目标或手机恢复订阅后拒绝旧请求的提交和清理操作。
- 侧边面板 tab 标题与类型标签（`app-shell/SidePaneTabTrigger.tsx`、`app-shell/sidePaneTabPresentation.ts`）。
- 设置页内置角色列表的名字与描述（`settings/SubagentsSection.tsx`）。
- `/` 与 `@` 提及列表（`mentions/providers/subagentsMentionProvider.ts`）：标签走展示名，描述走展示描述。

搜索两边都认：设置页的 `haystack` 同时放 wire 名、展示名、原文描述和展示描述，用户搜 `worker` 和搜「实现」都能命中。提及列表的关键词同理。`value` / `markdown` 仍是 wire 名：用户插入到输入框的是真正的派发名。

## 失败

没有词条不是错误：回退 wire 名或原文，不在界面报错。角色名为空时各展示点自行处理（摘要行只留「子智能体」，标题回退到通用文案）。

# 子智能体工具卡的摘要行

## 行为

- `picode_subagent`（派发子智能体）没有专用卡面：详情、结果和展开交互沿用未知工具的兜底卡。
- 摘要行不显示 wire 名 `Picode_subagent`，也不显示兜底卡的扳手图标和「工具调用」主文本：显示「子智能体」、子智能体图标（与 Agent 卡同一枚 Bot）、派发的角色名和状态文字。角色名按名字着色，读不到时不显示，摘要行只留「子智能体」。运行态的扫光仍走兜底卡。
- 分享页与只读时间线同样按这个名字认领，不把 wire 名印给匿名分享读者。

## 所有者

- 工具名认领与角色名读取：`packages/ui/src/lib/subagentToolNames.ts`。工具名比对 `toolName` / `kind` / `title` / raw 里的 wire 名（抹掉大小写与分隔符）；角色名是工具输入里的 `agent`（流式半截 JSON 解析不出来就当没有）。
- 角色名的展示名：`packages/ui/src/lib/subagentDisplayName.ts`。内置角色按 `subagent.builtin.<name>` 词条翻成当前语言（`worker` → 中文「实现」），词条缺失时回退 wire 名；用户自建与插件角色不翻，原样展示。
- 卡面：`packages/ui/src/ToolCallBlocks/renderers/subagent.tsx`，由 `resolveRenderer.ts` 在 family 分流之前认领。
- 文案：`chat.toolCall.kind.subagent`（中文「子智能体」/ 英文 `SubAgent`）。

## 失败

`picode_subagent` 不登记进 `packages/shared` 的已知工具表：登记成 `agent` family 后这张卡会落到 Agent 卡上，而 Agent 卡按 `subagent_type` 一类键读角色、且不渲染工具输出，于是派给谁和子智能体的回答都会消失。名字认领必须排在 family 分流之前，登记前后两种世界都要成立。

# 会话投影常驻

## 行为

- 会话内容属于 renderer 的内存投影，不属于当前显示它的页面。切视图或切到别的会话再切回来时，已经有过的内容必须原地可见，不能重新进入「加载会话」。
- 投影按 `conversation/<sessionId>` 存在数据层里，pane 通过租约引用；同 session 多 pane 共享同一份投影（只读多视图）。
- 租约在 commit 的布局阶段取得，不在 paint 之后的 passive effect 里取得。命中常驻投影时，新会话的内容在浏览器第一次绘制之前就已就位，`v4-history-loading` 占位不会被画出来。只有真正的冷订阅（首次打开该会话、投影已被淘汰、连接换代）允许出现这个占位。
- 引用归零的投影共用一个最多 32 项的常驻池。没有在运行的投影有 30 分钟空闲上限；池子超过 32 项时，优先按最久未用回收普通空闲项，尝试降到 16 项。三个数字与 CLI session 常驻池（`session-resident-pool.ts`：target 16 / high water 32 / idle 30min）同标度。
- 已应用的会话投影按既有运行相位派生判为 `running` 或 `prewarming` 时，即使没有 pane 引用，也继续收帧，不受普通空闲时间淘汰。后台开始运行时取消空闲计时，退出运行后按当时的时间重新计时。没有投影，或订阅已失效且重新订阅失败的条目，仍可按空闲项回收；同一订阅的断档恢复失败不代表它已失效。剩余的后台运行投影若仍超过 32 项，只回收超出上限的最久未用项，避免被静默删除的会话永久占满池子；连接销毁时清理所有投影。
- 引用归零不等于停会话：退订只关视图订阅，CLI 里的 session 继续跑。保活只复用当前工作区连接的原投影和订阅；桌面 continuous 继续收实时帧，Web remote replayable 仍经原有水位恢复，不增加订阅或改变断档处理。
- 聊天区保活期间仍是完整子树，内部带 z-index 的元素会浮起来（输入区 dock、回到底部、状态面板都在 `z-10` 以上），所以聊天区自己必须是层叠上下文（`isolate`），否则它们会盖到待办/自动化页上、且 `pointer-events-auto` 的后代仍可点。
- 应用内主视图切到待办、自动化时不卸载聊天区：这两个页面以覆盖层盖在聊天区之上，聊天区保持挂载，用 `inert` + `pointer-events-none` 屏蔽交互，并把前台遥测判为不可见。设置页与插件商店本来就是常驻覆盖层。

## 所有者

- 投影内容的所有者：`conversationProjectionStore.ts`，一个 topic 一个实例。除诊断用的 `liveProjectionStores` 统计外没有第二份副本；`store/zcodeSessionStore*` 只存 task meta、runtime、权限弹窗等，不存 rows。
- 投影生命周期（引用计数、空闲队列、淘汰、退订）的所有者：`sessionDataLayer.ts`。pane 只持租约，不自行缓存或清理 rows。
- 连接（transport + 数据层）的所有者是 `workspaceConnectionRegistry.ts`，按 endpoint + workspaceIdentity 分桶，有自己的 keep-warm，与本节的同会话常驻互不影响。
- 当前主视图由 `app-shell/WorkspaceShellLayout.tsx` 的 `workspaceMainView` 决定。覆盖层与否不改变 pane 绑定：pane id 是稳定的 `workspace-main`，切会话只换 `sessionId` prop。

## 失败

- 常驻投影的重新订阅失败（CLI 重启后内存会话消失等）：落在 store 的 `status: "error"` 与 `retry()`，不进会话级错误 UI，也不在后台静默重试到成功。
- 淘汰时退订抛错：只记 warn 并丢弃该 store，不影响其它会话的投影。
- 覆盖层显示期间聊天区仍可能收到帧：这是预期行为。`inert` 只关交互，不冻结投影，也不停订阅。
- 跨 workspace tab 切换仍会卸载整棵 workspace 树，回来走 workspace 连接重建。这是显式选择（不同 workspace 的会话目录不同），不属于本节的保活范围。

## 顺序与验收

```text
pane 切走 → SessionDataLayer 释放租约 → Host 帧更新原 ConversationProjectionStore
  → 仍在运行：保留原订阅，切回直接复用
  → 退出运行：进入普通空闲回收，之后切回允许冷订阅
```

- 端到端场景（桌面、手机远控各一次）：在同一工作区让会话 A 开始长任务，看到首段输出后切到 B；在 A 仍运行时推进超过普通空闲期限，并让 A 收到新的输出。点回 A，首屏直接显示包含新输出的历史，不出现 `v4-history-loading`，也不为 A 再发一次订阅。A 在后台结束后，在新的空闲期限内切回仍命中原投影，超过期限后允许冷加载。

# 扩展命令回执弹窗

## 行为

- 扩展命令的 `notify` 聚成 `snapshot.extensionNotice` 的一个模态弹窗，内容来自宿主快照，不在界面上另存一份副本。
- 关掉弹窗要把这条回执交回宿主（`dismissExtensionNotice {noticeId}`），不能只在本组件里记一个「已关」的 id。切走会话再切回来、换一端打开同一个会话，都不许把已经关掉的那一条重新弹出来。
- 关闭先在本组件立刻收起，再发命令；命令失败只记 debug，不把弹窗重新打开。
- 同一会话里又来了新回执（宿主换了一个 id）就重新弹窗，这是新输出，不是旧的那条。

## 所有者

- 回执内容与「有没有关掉」的所有者：宿主投影快照的 `extensionNotice`。`ExtensionCommandChrome` 只渲染它，并把自己当场收起的那一次当乐观反馈。

## 失败

- 关闭命令被拒绝或传输失败（旧 CLI 不认这条命令、会话已被删除、传输断开）：弹窗已经收起，不影响其它功能；下次切回会话这条回执可能再出现一次，不重试、不弹错误提示。同一个 id 后续追加的文本在这个端因此也看不到（宿主那边的 id 没换），直到重挂会话——这是「关掉不再自己重开」换来的代价。
- 关闭是会话内的串行命令，排在该会话前面那条命令（回退、压缩等）之后才落地；本端照常乐观收起，其它端会晚一步才消失。

# Composer Goal 模式

## 行为

- Goal 是 Plan 与 UI 设计旁边的会话执行模式，不是 `SubmissionMode` 的成员，也不改变普通模型权限档位。
- Goal 的关闭按钮及菜单取消勾选在已有 unfinished / queued Goal 时也可用；关闭通过 `clearGoal` 提交当前 targetId（无目标为 null）与全部 Goal queueItemId，等待无失败原因的 accepted / duplicate ACK 后才清除本 scope 的草稿选择。失败、noop、过期 scope 和结果未知均保留草稿及附件并反馈错误；使用已有模式切换 pending 门禁，等待中不允许重复关闭或提交。切换 pane / session / workspace 后，旧 ACK 不得修改新 scope 的草稿、pending 或错误提示；pending 随原绑定代次持有，切换后新 scope 立即恢复可操作，新 scope 开始的操作不能被旧 finally 清除。交互验收须挂载实际 SessionPane，覆盖延迟关闭 ACK 后切换 scope、在新 scope 输入和新旧 ACK 交错。仅本地未提交的 Goal 选择仍直接关闭草稿。Stop / pauseGoal 继续保留可恢复目标；关闭才结束目标，关闭后的 Host goal:null 解除 Plan/UI 互斥。
- 未提交的 Goal 选择保存在当前 Composer draft scope。新建任务 scope 和 session scope 相互隔离；其值只表示本地提交意图，不代表 Host 已有 Goal。
- Host 投影中的未完成 Goal（状态不是 `verified`）或 Goal queue item 表示 Goal 正在生效。Composer 以该投影派生选中态；Goal 投影为 `verified` 后自动退出 Goal 模式。不得从 draft 复原覆盖 Host 的运行事实。
- Goal 模式首次提交时，编辑器可见文本是 canonical objective。V4 `sendGoalCommand.text` 存 objective，`initialInputText` 存同一条首发输入的完整文本（含 `composerPromptContexts` 的隐藏尾块），`displayText` 只用于用户可见的原始提交文本。缺省 `initialInputText` 的旧命令回退到 `displayText ?? text`。
- Goal queue 撤回只走 `deleteQueueItem`：accepted/duplicate ACK 且无失败/未命中原因后，pane binding 未变化、Composer 无冲突时恢复；`noop` 或携带 `queue.itemMissing` 等原因的重放 ACK 不允许恢复已消费输入。不允许对 Goal 调用 `editQueueItem`。撤回草稿由既有 per-scope draft owner 保存 canonical objective 与完整首发输入，附件由既有 session-owned attachment owner 恢复 ready refs；共享 refs 随草稿保留。五类隐藏尾块按原文保留，不从展示引用伪造 origin identity，也不进入 canonical objective。用户再次发送才创建新 commandId，旧 durable intent 不变，不自动重发；失败保留草稿，成功消费本次上下文。
- 撤回后附加新上下文时，新上下文先编码为完整尾块组，再以长度标记拼接原始尾块；解析按边界分别调用既有解析器，按编码顺序展示，旧、新上下文各出现一次，历史正文不泄漏隐藏块。多组的派生展示 ID 按组区分，不回写原始输入。恢复数据不强制命令类型：用户显式退出 Goal 草稿选择后，仍保留上下文，按当前模式提交；撤回草稿发送时在首个异步操作前冻结命令类型，不受准备期间的新模式选择覆盖。
- 首发附件使用既有 `attachments` refs，共享导入使用 `context_refs`；页面/选区/代码评论等 composer context 继续使用现有尾块编码，不并入 objective。Host 把这条输入持久化为同一个 command/input identity 的首条用户 transcript input，随后启动首次 Goal continuation。后续 continuation 沿用会话历史，不新建或重复附加首发输入。
- 已有未完成 Goal 时，普通 Composer 输入仍走 `sendText`，按现有 guide/queue admission 引导当前目标；不得自动变成目标替换。只有用户显式发送 Goal 命令才设置/替换目标。
- Plan、UI 设计与 Goal 互斥。未完成 Goal 时 Composer 模式控件、`/plan` shortcut 与 `/plannotator-plan-mode` dispatch 拒绝切到 Plan/UI；Host `setUiDesignMode`、Goal command 和 Plannotator `sendText` admission 作对应 guard。进入 Goal 前先退出现有 Plan/UI；Plan extension 与 UI 设计关闭均等待对应命令 accepted；首发仍检查 Host 扩展状态投影，未退出时拒绝提交。Host 对仍启用的其他 native 模式 fail closed。
- 兼容 `/goal <objective>`、`/goal replace <objective>` 与 `/goal resume`。兼容命令与 Composer Goal mode 共用同一 Host lifecycle，不创建第二条执行路径。

## 所有者与顺序

```text
Composer per-scope draft (unsubmitted selection only)
  → exit current Plan/UI mode; wait for authoritative inactive state
  → sendGoalCommand (stable commandId, objective + initial input + refs)
  → V4 CommandInbox validates/deduplicates the command
  → Pi HostedSession Goal controller serializes Goal transition and HostQueue admission
  → SessionStorePort durably records admitted input / canonical Goal; Pi JSONL remains turn transcript
  → Pi Host submits the first visible input with the same sourceCommandId
  → persisted Pi input identity reconciles/promotes the durable input ledger idempotently
  → Pi Host owns completion verification, pause/stop races and continuation scheduling
  → Goal snapshot/queue projection drives Composer mode
  → verified snapshot clears active Goal mode
```

- 对 Pi `HostedSession`，Pi Host Goal controller 是唯一的生命周期与续跑决策 owner；同一 hosted session 不再调用 `legacyApp` 的 Goal 方法，也不另建 bootstrap/Core continuation 路径。旧 `ZCodeApp` record 只保留其既有 runtime 行为，不与 HostedSession 共用一个 Goal。
- `SessionStorePort` 是 Goal 与输入账本的持久化 port，现有 SQLite `session_target` / `session_input` / verification entries 为 durable facts；不增加第二张 Goal 表。Host queue 与 Pi session 负责调度和运行，snapshot/projector/UI 只是派生视图，不缓存另一份 accepted Goal state。
- Host admission 先以稳定 `sourceCommandId` 写入 durable `session_input`，再确认 accepted；busy queue item 保留 `sendGoalCommand` kind、canonical objective、`initialInputText`、attachments/context refs、model selection 与 identity。promotion 必须使用已有 ledger 的一致重放/冲突拒绝合同。HostQueue 删除/自动 drain/sendQueuedNow 都按 typed intent 分派，禁止把 Goal 降级为普通 `sendText`。
- Pi JSONL 是 Pi turn transcript 的写入权威。消息 identity 持久后再幂等收口 SQLite session_input/transcript mirror；进程在两步之间退出时按 `picodeInput.sourceCommandId` 与 ledger 对账，不生成替代 commandId 或重复 user row。未 promotion 的 volatile queue 不因重启自动恢复，遵循既有对账边界。
- Host 在每轮结束后按现有 Goal completion verification 语义验证：验证前后重读最新 target，目标被暂停/替换/清除时丢弃迟到结果；无有效 nextAction 的 verifier 失败不得自动续跑。继续、暂停、停止、完成与 background-task defer 均由该 HostedSession Goal controller 串行裁决。`resumeGoal` 仍是显式恢复，不因冷打开自动启动新的模型轮次。
- Desktop continuous 与 Web/mobile replayable 都连接同一个 HostedSession owner；恢复投影不得重放未提交 volatile queue。

## 失败

- 切入 Goal 的退出命令未 accepted（含传输结果未知）时不得选中 Goal；切换等待期间同步阻止新的模式选择和 Composer 提交。退出成功前不乐观清除原模式选择。Goal 首发再次检查 Host Plan/UI 状态，冲突时不派发。
- Composer/SessionPane 回归需覆盖实际使用的输入组装、Goal 派发与模式退出边界：完整上下文/附件与独立 objective、预热失败仅派发一次、未完成/queued 锁定及 verified 释放。
- UI/Goal/Plan 冲突由 Host 结构化拒绝；Renderer 保留未提交正文、附件及选择，展示现有命令失败反馈，不静默清除 Goal。
- session input promotion 前失败不会启动首次 continuation；promotion 与 message/parts 原子提交，之后 continuation 恢复通过原 input/message identity 与会话历史读取上下文，不重复创建用户输入。
- HostedSession 的首发能力、typed Goal queue promotion、pause/resume、completion verification、snapshot projection 和恢复语义必须由 Pi Host capability 支持；bootstrap 命令 handler 不能对 hosted record 调用 `legacyApp`。若必要的 Pi transcript identity 或 SessionStorePort capability 缺失，命令必须在 accepted/启动前以结构化错误失败，不能先写入半个 Goal。
- Pi Host 的 completion verifier 不得把 provider 错误当作 `passed`；失败只能按现有 Core verifier 的 fail-open/nextAction 规则逐项迁移并有测试，不得在本迁移中顺手改变验证产品语义。
