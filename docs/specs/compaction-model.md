# 上下文总结模型（compact）

## 产品规则与所有权

- 设置 → 模型设置 → 默认模型增加「上下文总结模型（Compact）」选择，复用 Pi 模型目录。可选择已配置模型，或「跟随会话模型」（默认）；恢复跟随时清除 provider/model 配对。
- 配置属于目标 Host 的 Pi agentDir，保存在 `picode-compaction.json`；不属于 Composer 草稿、不修改 session 主模型或思考档位。旧安装没有此文件时保持原行为。
- Pi Host 在每次原生 compact 摘要请求前读取配置。手动、阈值自动和 overflow 自动 compact 共用该选择；阈值、保留消息、摘要格式、认证、重试、取消、用量和 JSONL 持久化继续归 Pi SDK。
- 所配置模型已从当前目录移除时，派生回退至当前 session 模型；不自动改写持久配置。模型请求失败沿用 SDK 错误路径，不静默重发至其他模型。
- 已开始的摘要请求固定本次模型；配置修改仅影响后续请求。插件显式接管 compact 时保留插件优先级，本配置仅选择 Pi 默认摘要器的模型。
- 上下文 popup 显示 Host 投影的默认 compact 模型（provider/model）及「跟随会话」/「独立配置」来源；不从未提交的 Composer 草稿推测。旧 Host 没有新增字段时省略此行。
- 设置成功持久化后，通过进程内配置变更通知刷新存活 session 的派生投影。会话模型切换后重新派生跟随模型。Desktop continuous 与 Web remote replayable 使用相同 Host 事实，后者通过 snapshot/replay 恢复。

## 接口与事件

- `pi/models/mutate` 的 setDefault 增加可选 `compactionProvider` / `compactionModel`；返回同名可选字段。两者必须同时设置或清空；对非空但不存在的模型拒绝保存。
- V4 `usage.compactionModel?` 为 `{ providerId, modelId, source: "session" | "configured" }`，可加性扩展，不要求旧 Host 提供；无会话模型时可缺省。
- 适配器集中封装 SDK 1.5.0 `_runDefaultCompaction` 兼容边界，仅替换请求的 model 参数；不复制 SDK 压缩实现。真实 SDK 测试覆盖该边界。SDK 不提供此方法时保留原生会话与跟随模型能力，拒绝保存非空独立配置；不应用已有独立配置，popup 如实投影原生会话模型。

```mermaid
sequenceDiagram
  participant UI as 模型设置
  participant Host as 目标 Pi Host
  participant File as picode-compaction.json
  participant Pi as Pi AgentSession
  participant View as Desktop / Mobile
  UI->>Host: pi/models/mutate(setDefault, provider/model)
  Host->>Host: 校验模型配对及目录可用性
  Host->>File: 持久化配置
  Host->>Pi: 通知派生模型已变化
  Pi->>View: V4 usage.compactionModel
  Pi->>Host: 手动 / threshold / overflow 默认摘要请求
  Host->>File: 读取当次配置
  Host->>Pi: 指定摘要模型，沿用 SDK 执行与取消
```

## 验收场景

1. 无配置/清空配置：手动和自动 compact 使用 session 模型；popup 显示同一模型与跟随来源。
2. 独立配置：保存及冷恢复后仍选中；真实 SDK 摘要请求使用指定 provider/model，普通消息继续使用 session 模型。
3. 在会话空闲时保存/清空配置，存活 session 的 popup 立即随 Host 投影刷新；同路径不同 Host 由现有 workspaceIdentity 路由隔离。
4. 配置模型被删除：popup 与实际请求均回退 session 模型，原配置不被覆写；请求失败或取消遵循原 SDK 行为。
5. 不完整配置或不存在的模型保存失败，原文件不变；模型 ID 含 `/` 仍可选择。
6. continuous/replayable 的 snapshot 与增量包含同样的模型事实；仅模型变化、用量相同也发布更新。
7. UI 交互测试覆盖选择独立模型、恢复跟随和弹窗文案；中英文、长模型名及窄屏不溢出。
