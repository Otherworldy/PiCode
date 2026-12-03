# 对话每一步耗时

## 行为

步骤耗时仅显示在思考和工具行；assistant 正文不显示耗时，包括独立响应、纯正文、流式正文、同 response 正文和只读分享正文。Host 仍保留正文行的时间事实，不改变用量及轮次统计。同一 response 按 `assistantResponseId` 优先选择最后一条可见且有可信时长的 reasoning 行，其次为最后一条有可信时长的工具行，不回退到正文。思考结束、工具参数流出现或进入执行后，工具不能抢走已有思考行的 response 耗时；工具执行耗时仍在工具行独立展示。工作块收起时内部思考和工具耗时随行隐藏；正文和操作栏始终照常显示，正文耗时在展开、收起及没有工作块时均不显示，不关联折叠状态。工具执行耗时仍独立显示。缺少 response ID 的旧数据不推测分组。工具摘要显示单个紧凑时长：执行开始前显示所属 response 耗时，出现 `executionStartedAt` 后切换为工具执行耗时，结束后固定为执行耗时。思考和工具行统一显示「首 {ttft} · 总 {duration}」，字号统一为 `text-ui-base`；分隔点沿用项目现有的 `·`，两侧各留一个空格；「首」是本次模型请求到首个有效思考、正文或工具内容的 TTFT，同一 response 的行共享这个固定值；「总」沿用当前 response / 工具执行计时边界。两项都有数据时显示「首 {ttft} · 总 {duration}」；仅有总耗时显示「总 {duration}」，仅有 TTFT 显示「首 {ttft}」，两者都不可得时不显示标签；中英文及无障碍标签都省略缺测项，不显示横线或多余分隔点，不拿行创建时间、恢复时间或工具首输出推测。工具耗时紧跟工具名并位于参数摘要之前；参数摘要最多占工具摘要行可用宽度的 80%，超出部分省略，时长保持单行。运行中的行实时递增，结束后固定为最终值。Streaming reasoning 折叠时由时间线 live-tail ticker 持续更新行级耗时，展开后沿用同一开始时间。V4 reasoning row 只显示投影到该行的权威耗时，不启用通用 Reasoning 组件的本地计时或重复耗时展示；思考标题中的行级耗时紧跟「思考」标签，并置于流式摘要之前；缺少可靠行级边界时不以组件挂载时刻补算。

- 「设置 → 常规 → 显示请求情况」默认开启。关闭后，会话时间线的普通工具、Agent 工具、分组工具摘要及展开项均隐藏整段耗时标签，开启后恢复。这个应用设置只控制工具行的显示，思考耗时、轮次统计和公开只读分享沿用各自的展示规则。
- assistant 请求从 Pi assistant `message_start.timestamp` 起算，包含首 token 等待；正常响应结束优先取 Pi 原始 `durationMs`，实时 legacy event 缺少它时用匹配的 `message_end.at - message_start.timestamp` 收口。失败/中断且未收到 `message_end` 时在 `agent_end` 或新 response 边界冻结到该边界的事件时刻。只有新旧事件可提供可靠时长时才展示，不从行创建时刻或其它消息推测。
- assistant 正文、reasoning 和由该 response 产生的工具行通过 `assistantResponseId` 关联请求耗时；工具行在执行开始前展示该 response 的耗时，执行起点出现后切换为执行耗时，避免同一行堆叠两个无说明数字。执行开始只切换「总」的来源，不重置「首」；无障碍标签说明首字耗时及响应/执行总耗时。custom message、process 通知和子代理结算行不伪装成模型请求步骤。
- 工具执行起止仍由 `tool_execution_start` / `tool_execution_end` 提供；若工具行先在参数流阶段创建，Host 在执行开始时写入独立的 `executionStartedAt`，保留 `startedAt` 作为既有会话累计 `toolMs` 的起点。执行中从 `executionStartedAt` 到 live now 派生，完成后仅在起止时间严格递增时显示差值；相同时间戳不冒充真实零耗时。摘要在 flex 行内收缩并省略，时间值不换行、不溢出。
- 历史 assistant 步骤只读取 JSONL 中 Pi 原始记录的 `durationMs`；旧记录的“落盘时刻 - 请求起点”回退仍只服务于既有聚合用量，不作为精确行级时长展示。历史工具步骤只有具备可信的 `executionStartedAt` 与结束边界时才显示，不把模型请求时间、工具行创建时间或落盘时间冒充工具执行时长。公开分享只投影已测得的 TTFT、已完成的 response 耗时数值及工具执行起止时间，不包含 response id 或活动计时起点；只读分享不推测缺失时长，也不创建活动计时器。
- 轮尾统计行继续只显示既有总净工时和工具次数，不承担唯一的步骤耗时展示。总用时仍排除权限审批、用户提问等等待；逐步耗时不改变轮次总工时或会话累计统计。
- 新增的 V4 row 字段均为 optional，兼容旧 snapshot。旧数据缺少逐步耗时时沿用原展示，不推测。

## 所有权与顺序

TTFT 复用 Host 已有的请求起点，由 `PiToV4Projector` 在首个有效内容到达时独立冻结并投影为 optional `assistantResponseTtftMs`；不新增 UI 计时所有者。步骤的有效首内容口径与既有聚合 TTFT 打点分别保留，轮次/会话聚合的旧判定、公式及计数不变。空增量和不带内容的占位不算首字，后续行及 `message_end` 后才创建的工具行继承所属响应的值；中断、重试和新 response 不串值。无流式增量而 live `message_end.content` 首次返回有效正文、思考或工具内容时，以该事件时刻冻结步骤 TTFT；没有内容不伪造。JSONL 未保存 TTFT 的历史恢复保持缺省；snapshot / gap repair 和公开分享保留已有测量，回放不重新打点。

工作块开合仍由既有 `WorkChunkFold` 唯一持有，仅控制内部工作项。正文沿用原来的独立 flow item，不并入工作块，不派生正文耗时可见性状态。只读分享同样仅在思考和工具上显示已有时间事实。

Pi 事件由 `PiToV4Projector` 投影到唯一的 V4 对话行状态；UI 只读取每行的时间事实，并由 live-tail ticker 派生运行中显示，不保存第二份计时状态。V4 reasoning row 禁用通用 Reasoning 组件的本地计时，只由行级耗时组件显示时间，避免把组件挂载时间与 response 起点同时呈现。

```mermaid
sequenceDiagram
  participant Pi as Pi
  participant Host as PiToV4Projector
  participant UI as ConversationTimeline
  Pi->>Host: assistant message_start(timestamp, id)
  Host->>UI: assistant rows associated with response id and start time
  Pi->>Host: first meaningful text/thinking/tool content
  Host->>UI: assistantResponseTtftMs frozen for this response
  Note over UI: response timing uses one display row; execution timing stays per tool
  Pi->>Host: message_end(durationMs, id) or terminal response boundary
  Note over Host: settle row states, then finalize timing on those same row versions
  Host->>UI: matching assistant rows receive final duration without active start
  Pi->>Host: tool_execution_start(at, toolCallId)
  Host->>UI: matching tool row executionStartedAt = execution start
  Note over Host: startedAt remains unchanged for cumulative toolMs
  Note over UI: each running tool row ticks independently
  Pi->>Host: tool_execution_end(at, toolCallId)
  Host->>UI: matching tool row receives final end time
```

live SDK 没有 `message.id` 时，Host 在 `message_start` 以本地请求边界生成稳定的 response 关联键；它只用于行分组，不写入 `entityId` 或伪装为持久化树节点。完成事实按该请求键保存，不依赖结束事件补 ID；既有工具行继续使用原 response 的时间事实，新 response 不能覆盖它们。历史缺少关联键仍不推测。历史工具的迟到执行不能停止新 live response，也不能加入其首字广播；未知历史关联不等于属于当前请求。没有 `message_end` 的终态按同一批增量收口：先保留行的终态状态，再清除 response 活动起点并写入最终耗时；重复终态不得恢复活动起点或丢失已冻结时长。

assistant 行按 response id 收口，不能把重试的响应时长写到前一次请求的行上。工具行按 canonical toolCallId 匹配流式参数行和执行事件；首次参数流建行即登记工具叶子 ID 索引，执行事件使用原 ID 或带前缀的别名时均匹配原行，不能因别名未命中而错认成当前 response 的新工具。回放不创建活跃计时器；完成行只从持久化的时长事实还原。桌面 continuous 与手机 replayable 共用 Host 投影和同一组行级字段。

## 验收

1. 一次 assistant response 的展示行在思考标题旁或工具摘要中显示「首 {ttft} · 总 {duration}」，字号为 `text-ui-base`；运行中随 ticker 递增，结束后采用 Pi 最终耗时。
2. 一轮内连续的 assistant response 和重试分别保留自己的耗时，不串到上一条消息行。
3. 每个工具调用行在工具名后、参数摘要前显示单个「首 {ttft} · 总 {duration}」标签，字号为 `text-ui-base`：执行起点前为 response 计时，`executionStartedAt` 出现后切换到自己的执行耗时；执行中递增、结束后固定。参数摘要宽度不超过摘要行可用宽度的 80%，超出单行省略。工具被分组渲染时，每个子工具仍显示自己的时长。
4. 工具被聚合/分组渲染时，每个独立工具步骤仍显示各自的紧凑时长；纯工具 response 在执行开始前显示 response 计时，执行起点出现后切换为执行计时；custom message、通知和结算行不显示模型步骤耗时。只读公开分享保留已持久化的行级耗时且不暴露 response 身份或活动起点。
5. 轮尾总净工时、工具次数和等待扣除口径不变；逐步耗时不加入轮次或会话累计总量，工具行级执行起点不改写会话累计 `toolMs` 的原起点。
6. 旧 snapshot 或历史 JSONL 缺少可靠逐步时长时不显示伪造耗时；工具起止时间相同的历史行不显示 0 耗时；重放不生成活跃计时。
7. 正文始终不显示步骤耗时：覆盖同 response、独立 response、缺少关联 ID、纯正文、流式正文及只读分享，工作块展开或收起都不改变这项规则。正文和操作栏照常可见。思考与完成态工具的耗时随工作块隐藏，展开后仍在对应工作行显示；多块分别开合。
8. reasoning 从 streaming 结束后，后续同 response 的工具在参数流、执行中或完成态均不移走思考标题的耗时；没有可见 reasoning 时才由工具承载 response 耗时，不回退到正文。streaming reasoning 自身折叠时持续显示行级耗时；展开不会重新开始计时，折叠/展开期间使用同一开始时间。每个 reasoning 标题最多显示一个「首 · 总」标签，且只能来自所属 response 的行级时间事实；耗时紧跟「思考」标签并显示在流式摘要之前。
9. TTFT 在首个有效内容到达时固定，同 response 的思考、正文及并行/后创建的工具共享；覆盖无 SDK ID、仅结束时有 ID、TTFT 为 0、仅 final content、重复停止、零/无 usage 与已有工具晚执行等场景；无关联键的历史工具迟到也不截断新请求。缺少 `message_end` 时，正文、思考与工具在 `agent_end` / `agent_settled` 同批变为终态并保留 TTFT、最终 duration，清除活动起点；重复终态后这些事实不变。工具转入执行后仍保持该 TTFT，只有「总」切换到执行边界；重试后使用新响应自己的 TTFT，空增量不抢占首字打点。
10. 浏览器交互验收使用真实 `ConversationTurnGroup`：展开时工具和思考显示「首 2 秒 · 总 …」，收起后内部标签一起隐藏，正文在展开、收起及纯正文时均不显示步骤耗时；展开 reasoning 自身不重置时长。运行中两次推进 live 时钟，「首」不变，「总」递增；桌面与手机宽度、中英文各验证一次。普通正文追加和工作块开合期间，正文节点保持、操作栏不重复渲染。缺测历史仅显示实有的「首」或「总」，省略缺测项及多余分隔点，两项都缺失不显示，轮尾仍沿用「用时 … · 调用 … 次工具」。
