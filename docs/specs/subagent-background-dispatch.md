# `picode_subagent` 后台派发

## 背景

`picode_subagent` 是同步的：`host-capabilities.ts` 的 `execute` 直接
`await input.runSubagent(profile, task, signal)`，工具不返回，Pi 的 agent loop 就不会发起
下一轮请求。主代理因此只能在**同一轮**里靠批次并发（`pi-agent-core` 默认
`toolExecution: "parallel"`）一次性派出多个子代理，然后一起等。

Pi 提供了后台派发的原语：`AgentSession.sendCustomMessage(message, { triggerTurn, deliverAs })`
（`pi-coding-agent/dist/core/agent-session.d.ts`）。streaming 时排队，空闲时 `triggerTurn`
直接开新 turn。`process` 工具已经在用同一套机制，所以后台进程能"派出去继续干活"。

协议和 UI 也已经预留：`toolCallRowSchema.backgrounded` / `subagentRowSchema.backgrounded`
存在，UI 按 `row.backgrounded !== true && status === "running"` 判断某行是否阻塞 turn 完成；
`live-subagents.ts` 的 `subagentControlWorks()` 能把 running 子会话产成可单独 Stop 的
`kind: "subagent"` backgroundWork。

缺的只是 pi-host 侧：没有后台分支，没有完成通知。

## 状态所有者

**`pi-host/src/subagent-background.ts` 的 runner**，作用域是单个父会话。

- 它持有本会话在跑的后台子会话集合（`Map<token, { childSessionId?, abortRequested }>`）。
- 它负责并发计数、占位、通知、取消。
- `live-subagents.ts` 的 `running` 表**保持进程内全局**，不参与后台生命周期判定：那张表是
  "谁还活着"，面板和 Stop 用它；它不是"哪个父会话派了谁"。因此不新增
  `abortAllLiveSubagents()`——全局表做不到按会话隔离，多窗口会互相误杀。

`runZcodeSubagent` 只负责在子会话建立后回调真实 `childSessionId`（`onStarted`），不持有
任何后台状态。

## 参数契约

```ts
picode_subagent({
  agent: string;                    // 必填，角色名
  task: string;                     // 必填，完整任务
  run_in_background?: boolean;      // 缺省 false，现有同步语义不变
  model?: string;                   // 本次指定模型，provider/model；不带档位
  thought?: string;                 // 本次指定档位；模型留在角色/继承
})
```

`model` 与 `thought` 都是这次调用的临时覆盖，优先级高于设置页里角色固定的模型与档位，
前后台同一套规则。只给 `model` 时角色自己的档位继续用。格式不对（后缀正好是档位名、缺 provider）
或档位不在 `off`/`minimal`/`low`/`medium`/`high`/`xhigh`/`max` 里时，`execute` 直接返回参数错误文本，
不启动子会话；模型目录里没有这个模型时由 `runZcodeSubagent` 返回
`subagent failed: model … is not available`，不回退到角色或父会话。档位在七档内、但目标模型的
`thinkingLevelMap` 没声明它时同样失败，并返回该模型支持的档位：
`subagent failed: thought "minimal" is not supported by lens/deepseek-v4.1-flash; supported: low, high, max`。
前台这一次调用就能看到这句报错；后台已经先返回了启动说明，失败会随后作为一条结果
通知到达（与 `tools not available` 同一条路径）。

优先级完整链、以及档位在 `model` 缺失时如何回落，见 `pi-host/SPEC.md` 的子会话模型优先级段落。

- `false` / 缺省：`execute` 等到子代理给出最终答案，返回该文本。同一批工具调用中的多个
  子代理由 Pi 并行执行，整批结束后父模型才继续；每份正文只属于原来的 `toolCallId`，
  不另发完成通知。需要并行结果时优先用这条路径，不把“并行”等同于“后台”。
- `true`：`execute` 在子代理**启动后**立即返回一段说明文本，不含子代理正文。
  说明文本不携带 `childSessionId`：`createAgentSession` 是异步的，`execute` 返回时 id 还不存在。

后台分支**不把父工具的 `AbortSignal` 传给子代理**：工具已经返回，signal 的语义到此为止。
取消只走两条路：

1. 状态面板 Stop → `abortLiveSubagent(childSessionId)`（已有）。
2. 父会话 `dispose` → runner 的 `abortAll()`。

`gateTool` 仍在 `execute` 里同步执行。需要用户批准的派发会先阻塞等批准，批准后才返回。
后台语义是"批准后立即返回"，不是"绕过批准"。

并发上限每会话 6 个在跑。超限直接返回错误文本，不启动子会话、不排队。

## 通知格式

子代理 settle 后，runner 调 `notify(notification)`，由 `session-factory` 落成一条 custom message：

```ts
live.sendCustomMessage(
  {
    customType: "picode_subagent_result",
    display: true,
    content: notification.text,
    details: notification.settlement,
  },
  { triggerTurn: !parentStopped, deliverAs: "steer" },
)
```

- `display: true` 是必需的：`jsonl-history.ts` 只把 `display !== false` 的 `custom_message`
  回放成消息，否则历史里看不到结果。
- `details` 是同一份事实的拆开版（`{agent, status, childSessionId?, text}`），
  宿主投影写到 `assistantText` 行的 `subagentSettlement`，UI 据此画工具卡。
  两边共用同一次截断，卡片正文与模型正文不会在边界上对不上；字段不全时回退普通正文行。
- 对齐 `nicobailon/pi-subagents` 的前台结果与后台唤醒边界（参考提交
  `4aa4ddb0ecb7ad56a6c9e56c96f39f7877a1550f`，`src/shared/parent-wake.ts`）：
  后台结果以扩展提供的任务结果进入上下文，正文明确要求继续已授权的父任务。
- `deliverAs: "steer"` 使用 Pi 1.5.0 的安全队列边界：当前模型响应和整批工具执行完成后，
  在下一次模型请求前消费。它不 abort 父会话，不取消或跳过同批工具，也不等待父任务先输出最终答复。
- 空闲且未停止时 `triggerTurn: true` 自动续跑；用户停止后 `triggerTurn: false` 只记录结果，
  文本明确禁止自行恢复。父会话的停止保持由会话适配器拥有，在调用 SDK abort 前置位，
  后续显式输入成功启动才解除；SDK 报告 aborted 也置位。SDK 在 `agent_settled` 中暂存的
  唤醒可能已经提前返回，适配器按同一消息对象在真正重入时再次检查停止/关闭，不能沿用旧的
  `triggerTurn: true`。手动 compact 同样不自动恢复被中断的任务。
- 手动压缩期间等待 SDK `waitForIdle()` 再投递，避免结果插入压缩中的上下文；关闭后跳过迟到投递。
- 投递失败记录诊断，不改变子代理结果。结果幂等仍由 runner 持有，不新增另一份结果队列。

```mermaid
sequenceDiagram
  participant C as 子会话
  participant R as 父会话 runner（结算所有者）
  participant S as Pi AgentSession（执行和消息队列所有者）
  participant M as 父模型
  C->>R: 最终结果（一次结算）
  R->>S: sendCustomMessage（携带结构化卡片事实）
  alt 父会话运行且未停止
    S->>S: 等当前模型响应及整批工具完成
    S->>M: 下次请求附上结果，继续原任务
  else 空闲且未停止
    S->>M: 开始续跑
  else 用户已停止
    S->>S: 只持久化结果，等下一次显式输入
  end
```

桌面 `desktop-continuous` 与手机 `web-remote-replayable` 共用以上 Host owner 和持久化消息。
客户端只投影结算卡，不各自开启父轮次；重放不重新派发子代理或重新唤醒父会话。
状态和投递仍按父会话实例隔离，沿用 Host owner/lease、workspace identity 和远程路由边界。

正文形状（模型看到的那一份，完整保留）：

```
子代理 "<agent>" 已完成（success | failed | cancelled）。
childSessionId: <id>
<正文，超过 16 KB 截断并标注>
```

`failed` 带错误文本；`cancelled` 不带正文。三种状态都发，否则模型会永远等一个不会来的结果。

状态归类靠 `runZcodeSubagent` 的两个返回值字面量，二者从 `host-capabilities.ts` 导出
（`SUBAGENT_CANCELLED_TEXT` / `SUBAGENT_FAILED_PREFIX`），不在两个模块各写一份。已知代价：
一个恰好以 `subagent failed:` 开头的**成功**正文会被归类成失败。

**幂等**：一次派发只 settle 一次，闭包里的 `settled` 布尔即令牌。手动 Stop 让
`session.prompt` 抛错或提前返回，走的是同一个 settle 路径，因此不会出现
"取消通知 + 完成通知"两条。`settled` 先于 `notify` 置位，所以 `notify` 自己抛错也不会二次通知。

**关闭**：`abortAll()` 同时把 runner 标记为 closed。之后 `start()` 直接拒绝（返回“会话正在关闭”），
`settle()` 跳过投递——否则结果会被塞进一个正在关闭的会话，甚至起一轮无人收听的请求。

## 取消路径

| 触发 | 行为 |
| --- | --- |
| 面板 Stop | `abortLiveSubagent(id)` → 子会话 `abort()` → 走 settle → `cancelled` 通知 |
| 父会话 `dispose` | `runner.abortAll()`：已拿到 id 的直接 abort；还没拿到 id 的占位标 `abortRequested`，`onStarted` 落地时立即 abort；同时关闭投递 |
| 子代理自己失败 | settle → `failed` 通知 |
| 进程被杀 | 无通知。与 `process` 工具同级，不做跨进程恢复 |

`session.abort()` 在没有 activeRun 时是 no-op。所以 `runZcodeSubagent` 在 `await session.prompt`
**之前**也要检查一次取消——否则“子会话刚建好就被关闭”这条路径会照常跑完整轮，
最后只报告成“已取消”。

## 验收场景

1. `run_in_background: true` 时，`execute` 在子代理给出答案前返回。
2. 返回文本含角色名与"后台"语义，不含子代理正文。
3. 子代理成功 / 失败 / 取消，各只发一条通知，状态正确。
4. 第 7 个并发派发被拒绝，且没有启动子会话。
5. `abortAll()` 只影响本 runner 派出的子代理。
6. `abortAll()` 发生在 `onStarted` 之前时，真实 id 一到就立刻 abort，仍只通知一次。
7. 缺省参数仍走同步分支，返回值与今天一致。
8. 超过 16 KB 的正文被截断并带标注。
9. 子代理结果在实时对话里以一张结算卡片出现（不必重载），摘要行可打开子会话详情。
10. 后台派发的工具卡摘要行带“后台”角标；同步派发不带。

11. 同一批两个前台调用确实同时运行；一个先完成时父模型仍等待另一个，最终收到对应 id 的两份工具结果。
12. 后台结果在父模型响应或同批工具执行期间到达，不 abort 主请求、不漏工具；下一请求已包含结果。
13. 后台结果在父会话空闲时到达，自动续跑一次；两个连续结果不启动重叠的父请求。
14. 用户 Stop 后子代理仍可结束并记录结果，但不得唤醒父会话；下次显式输入可读到结果。
15. 压缩期间不启动父请求；关闭后迟到结果不投递。实时和重放均保持同样的结算卡与原父轮次。

16. 后台通知在 `agent_settled` 扩展中被 SDK 暂存，随后用户 Stop：释放扩展后只记录结果，不启动新请求。

## 实时与回放口径

结果在 live 与重载后必须长得一样：

- **live**：`projector.ts` 把 `role: "custom"` 且 `display !== false` 的 `message_start`
  画成 `assistantText` / `complete` 行（`appendCustomMessageEvent`）。带 `details` 时
  还写 `subagentSettlement`。
- **回放**：`jsonl-history.ts` 把同一条 `custom_message` 连 customType 与 details 一起重放，
  走同一个 `appendCustomMessageEvent`；只回放正文的话，刷新后卡片就退化成一大段文本。
- `display: false`（如 ui-design 的提醒）只进上下文，不占画面。

## 结算卡片的画法

`subagentSettlement` 在的 `assistantText` 行不是正文，UI 按工具卡的形状渲染：

- 摘要行：子智能体图标 + 「子智能体」 + 角色名 + 状态词（复用目录的 status 文案）。
- 角色名就是右侧子会话详情的入口（`TID_V4_SUBAGENT_OPEN_SIDE_PANE`）。点击必须
  `preventDefault` + `stopPropagation`：摘要行本身是展开触发器，否则会边开侧栏边折叠。
- 报告正文收在展开区，默认收起；没有正文时不给展开箭头。
- 它不是模型答复：`isAssistantBodyTextRow` 把它排除，所以不切工作折叠、不当最终答复、
  不挂复制/分叉/重试动作（`projector.syncActions` 同样排除它）。
- 但它也不进「已工作」折叠：那是这一轮唯一可见的结果，收起来比铺一段正文更难读。

## 后台角标

后台分支在工具结果里带 `details.backgrounded: true`；`projector.toolEnd` 把它写到
`ToolCallRow.backgrounded`（协议字段本来就有，只是一直没人设置）。

UI 侧：`toolCallRowToLegacyNode` 桥接成 `raw.backgrounded`，`readSubagentBackgrounded` 读它，
`SubagentToolCallBlock` 据此给摘要行挂一个 `kindDetail` 角标（`chat.toolCall.subagent.background`）。
角标只说“这次派发是后台的、结果稍后到”，不表示“还在跑”。

## 不做的

- `get_subagent_result` 之类的 pull 工具：通知已带正文，第一版不做拉取。
- 并发排队：超限直接拒绝，不维护等待队列。
- 跨进程恢复：后台子代理是进程内状态。
