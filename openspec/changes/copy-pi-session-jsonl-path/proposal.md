# Proposal

## Why

“复制任务路径”目前复制的是拼接出来的 `{workspacePath}/{taskId}.zcode-session`，而不是 Pi Host 记录的当前会话 JSONL 文件路径。相同的错误路径也会进入顶部菜单和任务反馈表单，导致用户复制或提交的会话定位信息无效。

## What Changes

- 将任务会话路径统一定义为 Pi Host 当前会话实际记录的 JSONL 文件路径，由权威服务端提供，不由 UI 拼接。
- 修正左侧 session 列表和会话顶部的“复制任务路径”入口。
- 修正任务反馈表单中的任务会话路径信息，使其与复制路径一致。
- 保持“复制日志路径”语义独立，不把 Agent 结构化日志路径替换为会话 JSONL 路径。
- 覆盖本地、远程 workspace，以及旧 Hosted 会话等路径解析场景；具体在设计中明确路径查询及文件尚未落盘时的行为。

## Capabilities

### New Capabilities

- `pi-session-file-path`: Defines the authoritative Pi session JSONL path returned and consumed for task-session path actions.

### Modified Capabilities

（无）

## Impact

- `packages/pi-host`：提供当前会话记录的实际 JSONL 路径，并处理本地、远程和兼容存储位置。
- `packages/services`：将 Pi Host 路径能力接入任务服务，替代伪造的快照路径实现。
- `packages/ui`：统一修正任务路径复制和反馈表单中的路径消费点。
- 协议/API：可能需要为路径查询增加或调整接口，具体边界在设计阶段确认。
