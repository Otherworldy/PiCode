# Design

## Context

V4 的步骤时长来自会话行，轮尾的档位来自最近一次实际请求。两处渲染分别处理正在运行、历史与不同轮尾布局。设置服务已经向时间线提供 `showRequestDetails`。

## Goals / Non-Goals

同一份设置快照决定思考计时的展示形式和轮尾档位的可见性。Host 保持计时与请求事实的所有权，只读分享沿用自己的行级展示入口。

## Decisions

- 思考行读取现有行上下文。关闭明细时，通过 `ReasoningTrigger` 的标题插槽呈现响应总耗时。两种展示共用响应计时和行归属，live-tail 时钟照常运行。没有总耗时则呈现默认标题。
- 三种轮尾布局都从同一行上下文向 `TurnChatLoadingSlot` 传入设置。该组件统一决定是否加入思考档位，沿用现有分隔点拼接和重试分支。

```text
Settings service -> shared settings snapshot -> V4 row context
                                              |-> ReasoningTrigger timing
                                              `-> TurnChatLoadingSlot thinking level
```

## Risks / Trade-offs

- 轮尾有多个入口。用定向测试检查只有运行信息、普通工具流、分段工作三种布局，浏览器用例覆盖实际开关切换。
- 已完成的工作块可能处于收起状态。回归用例显式展开历史项，检查简洁标题与耗时明细能切换以及思考内容仍可展开。

## Migration Plan

已有设置值直接生效，缺省继续开启。
