# 对话每一步耗时

## 行为

每个可见步骤行分别显示其所属耗时：assistant 文本/思考行显示 Pi assistant response 耗时；同一 response 产生多条行时，每行都显示同一 response 耗时。工具摘要显示单个紧凑时长：执行开始前显示所属 response 耗时，出现 `executionStartedAt` 后切换为工具执行耗时，结束后固定为执行耗时。所有助手、思考和工具行统一显示「用时 {duration}」，字号统一为 `text-ui-base`；不再把耗时裸写为「· {duration}」或因行类型显示不同的可见说明。助手耗时紧邻正文之前，工具耗时紧跟工具名并位于参数摘要之前；参数摘要最多占工具摘要行可用宽度的 80%，超出部分省略，时长保持单行。运行中的行实时递增，结束后固定为最终值。Streaming reasoning 折叠时由时间线 live-tail ticker 持续更新行级耗时，展开后沿用同一开始时间。V4 reasoning row 只显示投影到该行的权威耗时，不启用通用 Reasoning 组件的本地计时或重复耗时展示；思考标题中的行级耗时紧跟「思考」标签，并置于流式摘要之前；缺少可靠行级边界时不以组件挂载时刻补算。

- assistant 请求从 Pi assistant `message_start.timestamp` 起算，包含首 token 等待；正常响应结束优先取 Pi 原始 `durationMs`，实时 legacy event 缺少它时用匹配的 `message_end.at - message_start.timestamp` 收口。失败/中断且未收到 `message_end` 时在 `agent_end` 或新 response 边界冻结到该边界的事件时刻。只有新旧事件可提供可靠时长时才展示，不从行创建时刻或其它消息推测。
- assistant 正文、reasoning 和由该 response 产生的工具行通过 `assistantResponseId` 关联请求耗时；工具行在执行开始前展示该 response 的耗时，执行起点出现后切换为执行耗时，避免同一行堆叠两个无说明数字。阶段差异仅用于无障碍标签；可见文案统一为「用时 {duration}」。custom message、process 通知和子代理结算行不伪装成模型请求步骤。
- 工具执行起止仍由 `tool_execution_start` / `tool_execution_end` 提供；若工具行先在参数流阶段创建，Host 在执行开始时写入独立的 `executionStartedAt`，保留 `startedAt` 作为既有会话累计 `toolMs` 的起点。执行中从 `executionStartedAt` 到 live now 派生，完成后仅在起止时间严格递增时显示差值；相同时间戳不冒充真实零耗时。摘要在 flex 行内收缩并省略，时间值不换行、不溢出。
- 历史 assistant 步骤只读取 JSONL 中 Pi 原始记录的 `durationMs`；旧记录的“落盘时刻 - 请求起点”回退仍只服务于既有聚合用量，不作为精确行级时长展示。历史工具步骤只有具备可信的 `executionStartedAt` 与结束边界时才显示，不把模型请求时间、工具行创建时间或落盘时间冒充工具执行时长。公开分享只投影已完成的 response 耗时数值及工具执行起止时间，不包含 response id 或活动计时起点；只读分享不推测缺失时长，也不创建活动计时器。
- 轮尾统计行继续只显示既有总净工时和工具次数，不承担唯一的步骤耗时展示。总用时仍排除权限审批、用户提问等等待；逐步耗时不改变轮次总工时或会话累计统计。
- 新增的 V4 row 字段均为 optional，兼容旧 snapshot。旧数据缺少逐步耗时时沿用原展示，不推测。

## 所有权与顺序

Pi 事件由 `PiToV4Projector` 投影到唯一的 V4 对话行状态；UI 只读取每行的时间事实，并由 live-tail ticker 派生运行中显示，不保存第二份计时状态。V4 reasoning row 禁用通用 Reasoning 组件的本地计时，只由行级耗时组件显示时间，避免把组件挂载时间与 response 起点同时呈现。

```mermaid
sequenceDiagram
  participant Pi as Pi
  participant Host as PiToV4Projector
  participant UI as ConversationTimeline
  Pi->>Host: assistant message_start(timestamp, id)
  Host->>UI: assistant rows associated with response id and start time
  Note over UI: each row ticks from the same request start
  Pi->>Host: message_end(durationMs, id) or terminal response boundary
  Host->>UI: matching assistant rows receive final duration
  Pi->>Host: tool_execution_start(at, toolCallId)
  Host->>UI: matching tool row executionStartedAt = execution start
  Note over Host: startedAt remains unchanged for cumulative toolMs
  Note over UI: each running tool row ticks independently
  Pi->>Host: tool_execution_end(at, toolCallId)
  Host->>UI: matching tool row receives final end time
```

assistant 行按 response id 收口，不能把重试的响应时长写到前一次请求的行上。工具行按 canonical toolCallId 匹配流式参数行和执行事件。回放不创建活跃计时器；完成行只从持久化的时长事实还原。桌面 continuous 与手机 replayable 共用 Host 投影和同一组行级字段。

## 验收

1. 一次 assistant response 的每条正文/思考行都在所属正文之前或思考行标题旁显示「用时 {duration}」，字号为 `text-ui-base`；运行中随 ticker 递增，结束后采用 Pi 最终耗时。
2. 一轮内连续的 assistant response 和重试分别保留自己的耗时，不串到上一条消息行。
3. 每个工具调用行在工具名后、参数摘要前显示单个「用时 {duration}」标签，字号为 `text-ui-base`：执行起点前为 response 计时，`executionStartedAt` 出现后切换到自己的执行耗时；执行中递增、结束后固定。参数摘要宽度不超过摘要行可用宽度的 80%，超出单行省略。工具被分组渲染时，每个子工具仍显示自己的时长。
4. 工具被聚合/分组渲染时，每个独立工具步骤仍显示各自的紧凑时长；纯工具 response 在执行开始前显示 response 计时，执行起点出现后切换为执行计时；custom message、通知和结算行不显示模型步骤耗时。只读公开分享保留已持久化的行级耗时且不暴露 response 身份或活动起点。
5. 轮尾总净工时、工具次数和等待扣除口径不变；逐步耗时不加入轮次或会话累计总量，工具行级执行起点不改写会话累计 `toolMs` 的原起点。
6. 旧 snapshot 或历史 JSONL 缺少可靠逐步时长时不显示伪造耗时；工具起止时间相同的历史行不显示 0 耗时；重放不生成活跃计时。
7. streaming reasoning 折叠时持续显示行级耗时；展开不会重新开始计时，折叠/展开期间使用同一开始时间。每个 reasoning 标题最多显示一个「用时」值，且只能来自所属 response 的行级时间事实；耗时紧跟「思考」标签并显示在流式摘要之前。
