# PiCode 原生插件公开 API 提案

## Why

Plan、UI Design 和 Memory 各自实现了页面桥、工具可见性或分支恢复；新插件即使读懂能力目录，也不能据此判断某个动作在当前客户端是否真的可用。另一方面，插件要发起一次 Agent 评审并在重启后核实结果，需要 Session 所有者提供事实，不能靠插件自己猜上一轮是否跑过。

## What Changes

- 补齐类型化清单、当前会话表面的历史通知和按目标查询能力；为隔离页面提供浏览器 SDK，复用现有协议。
- 提供受控的 Session 创建或绑定、输入接纳、查询、等待、取消及重启恢复；另提供可重新呈现、只能结算一次的人工决定。两者不依赖工作流插件的业务模型。
- 提供本插件工具可见性、分支私有状态、草稿结构化 `@` 引用、宿主内资源定位与用户可绑定的命令。
- 按场景开放结构化模型补全、私有 KV 条件写、Git HEAD、前缀内文件通知、手动运行已有自动化及工作区激活回调。可逐项发布，未接通的客户端或调用路径不得宣称支持。
- 均为可协商的新增接口或原契约接线修正。保留现有清单、GUI 页面协议、会话输入、文本补全、无条件 KV 写和无路径工作区失效通知；不自动扩大旧授权。

## Capabilities

### New Capabilities

| 能力规格 | 覆盖的建议 |
| --- | --- |
| [`native-plugin-authoring`](specs/native-plugin-authoring/spec.md) | A01 类型化作者 API 与 JSON 等价；A02 隔离页面 `connectPage()`。 |
| [`native-plugin-capability-discovery`](specs/native-plugin-capability-discovery/spec.md) | A03 当前插件、当前目标的真实可用性和降级原因。 |
| [`native-plugin-session-observation`](specs/native-plugin-session-observation/spec.md) | A04 接通现行会话挂载点的历史事件；状态事件与历史失效分开。 |
| [`native-plugin-session-execution`](specs/native-plugin-session-execution/spec.md) | A05 受控 Session 执行；A06 执行回执、幂等、游标与恢复。 |
| [`native-plugin-human-decisions`](specs/native-plugin-human-decisions/spec.md) | A07 可恢复的人工确认。 |
| [`native-plugin-resource-navigation`](specs/native-plugin-resource-navigation/spec.md) | A08 在当前客户端打开会话、消息、文件行或 diff。 |
| [`native-plugin-automation-invocation`](specs/native-plugin-automation-invocation/spec.md) | A09 用户手动运行一次已有自动化。 |
| [`native-plugin-workspace-observation`](specs/native-plugin-workspace-observation/spec.md) | A10 Git HEAD 基线；A11 前缀内文件变更。 |
| [`native-plugin-tool-visibility`](specs/native-plugin-tool-visibility/spec.md) | A12 只声明本插件希望展示给模型的工具。 |
| [`native-plugin-branch-state`](specs/native-plugin-branch-state/spec.md) | A13 随当前分支恢复本插件快照。 |
| [`native-plugin-composer-references`](specs/native-plugin-composer-references/spec.md) | A14 草稿首发及已有会话的结构化 `@` 引用。 |
| [`native-plugin-structured-completion`](specs/native-plugin-structured-completion/spec.md) | A15 按 schema 校验的单轮模型补全。 |
| [`native-plugin-private-storage-revisions`](specs/native-plugin-private-storage-revisions/spec.md) | A16 私有 KV 的版本读取与条件写入。 |
| [`native-plugin-command-bindings`](specs/native-plugin-command-bindings/spec.md) | A17 用户绑定插件命令，而非仅显示快捷键提示。 |
| [`native-plugin-workspace-activation`](specs/native-plugin-workspace-activation/spec.md) | A18 显式声明、按工作区代次触发的激活回调。 |

### Modified Capabilities

无。本次不改变已归档的会话历史窗口或 Pi 分支历史投影要求；不修改或重复发布其他在途变更中的原始能力目录、GUI Bridge、模式或工作区文件权限。

## Impact

- 作者入口在 `@picode/plugin-sdk`；权限、安装代次及可信绑定在工作区 CLI；执行由现有 Pi Host / CommandInbox 接纳。协议变动需要同步共享协议、严格运行时解析及 Desktop / 配对 Web 的投影。
- 领域数据仍由 Session、自动化、插件私有存储及 Git/工作区文件的既有所有者提交。Main、relay、页面和 Renderer 不成为第二份业务状态源；同路径不同工作区不能互访。
- 插件负责工作流节点、重试策略和产物；不新增 Host 工作流引擎、通用 Shell、Git 写、调度器管理、内部 RPC 或宿主 React/store 访问。配对手机复用桌面已有本地 Host；不借此变更开放 SSH 工作区插件执行。
