# Tasks

## 1. Host 会话路径解析

- [x] 1.1 在 Pi Host 增加按 workspace identity 与 session ID 查询实际 JSONL 路径的能力，优先复用 resident session 的 `sessionFile`，并覆盖当前 Pi 与 legacy Hosted 文件；添加 Host 测试验证命中真实路径和未找到时返回 unavailable。
- [x] 1.2 将 Host 路径查询接入现有 Host/RPC 协议及本地、远程路由；添加协议/路由测试，验证远程 workspace 由 owning Host 返回路径，且不回退到本地 workspace 拼接。

## 2. Task service 与 UI 消费

- [x] 2.1 更新 task service 接口和 adapter，使用 Host 返回的 Pi JSONL 路径并表达路径不可用；添加 service 测试覆盖存在、缺失和远程场景，确认不再生成 `.zcode-session` 路径。
- [x] 2.2 统一修正 session 列表、顶部菜单的“复制任务路径”和任务反馈上下文，路径缺失时禁用复制并从反馈中省略；添加 UI 测试验证复制内容、反馈路径和 unavailable 行为。
- [x] 2.3 验证“复制日志路径”仍使用 Agent structured-log 路径且与 Pi JSONL 路径区分；添加或更新 UI/service 测试覆盖两类路径不串用。

## 3. 集成验证

- [x] 3.1 运行受影响包的目标测试，并执行 `pnpm typecheck` 与 `pnpm lint`；修复本 change 引入的失败并记录验证结果。
