# Proposal

## Why

项目记忆（Workspace Memory）是默认关闭、策略高度可变的扩展能力，目前却硬编码贯穿在 PiCode 宿主的 5 个核心包中（`shared/node`、`services`、`pi-host`、`bootstrap`、`ui`），既加重了宿主维护负担，也让第三方无法以平等方式实现或替换不同的记忆策略。把它迁移为独立可选的原生插件 `picode-memory`（放于 `PiCode_Plugins/picode-memory`），同时能顺势补齐 PiCode 原生插件平台最后 4 块通用基建（分层配置读写、路径受限工作区文件读写、受控后台纯文本模型补全、多插件安全 System Prompt 合并），使插件平台从「会话模式扩展」完整进化为「工作区常驻能力平台」。

## What Changes

- **新增分层配置访问原语（不破坏既有 `plugin.settings.*` 私有存储）**：新增 `plugin.config.read` / `plugin.config.write`（`scope: "workspace"`），基于清单 `userConfig` Schema 提供非敏感配置的「User 全局默认 + Workspace 项目覆盖」合并读取与工作区层覆盖写入；同时为会话内 `pi.gui` 内置只读 `readConfig()`，确保设置在全局详情抽屉、插件管理面板与 Pi Extension 三处共享唯一事实源。
- **新增路径前缀受限的工作区文件访问能力**：新增 `workspace.files.write`（强制声明路径前缀，如 `.pi/memory`）并为 `workspace.files.read` 增加可选 `pathPrefixes` 约束，约束进入安装审查、授权持久化与权限面板；宿主提供有界批量读写（`readBatch` / `applyBatch`）、逐段 symlink/越界/保留设备名/禁止 `.git` 校验、原子写入、统一跨操作文件锁，以及工作区级轻量刷新失效通知。
- **新增受控后台模型补全与长时作业通道**：新增 `app.models.complete`（`scope: "workspace"`, `access: "write"`），底层复用 `completePiPrompt`（继承 OAuth/API Key/代理/自定义 Provider），强制并发=1、速率/字节/超时限制、取消信号与审计日志，同时供 `workspace runner` 与 `pi.gui.completeModel()` 复用；同步允许 `workspace` 作用域贡献读取跨作用域只读 `app.models.read`；为超出 15s 同步 RPC 预算的插件动作提供可取消的异步作业通道，适配 Desktop 实时链路与 Mobile Web 重连恢复。
- **新增多插件安全 System Prompt 合并机制**：在 `session-factory.ts` 扩展链末尾统一收口插件与会话模式写入的 `event.systemPromptOptions.sections`，解决部分 Provider（如 lens/deepseek）丢弃后续 system message 的兼容性问题，防止多插件覆写 `forceSystemPrompt` 互相覆盖。
- **新建 `PiCode_Plugins/picode-memory` 原生插件**：沿用 `<workspace>/.pi/memory/` + `MEMORY.md` 文件格式；支持全局默认关闭但可在 User 设置修改默认开关、项目层覆盖开关/抽取模型/过期天数，并对老项目 `.pi/picode.json`（及 `.pi/zcode.json`）的 `features.memory*` 做一次带不可逆哨兵的兼容导入；提供增强 UI（`workspace.sidePane.tab` 常驻记忆侧栏、`workspace.menu` 与 `app.commandPalette` 入口、`session.capsule.section` 可点状态条 + `session.capsule.badge` 收起徽章、会话内 `/memory` 立即抽取）；支持回合后自动抽取（游标持久化于会话历史）、立即从当前会话抽取，以及无会话「一键整理（Consolidate）」——**先生成增/改/删结构化变更预览与 `expectedSha256` 并发令牌，经用户明确确认后再批量原子落盘**。
- **BREAKING：彻底移除 ZCode 主仓内置项目记忆实现**：删除 `IMemoryService`、`ServiceChannels.Memory`、`packages/shared/src/node/workspaceMemory*.ts`、`packages/services/src/memory/`、`apps/picode-cli/packages/pi-host/src/workspace-memory*.ts`、`session-registry` 后台抽取编排、`preparePiWorkspaceMemory` 及旧全局目录惰性迁移 `migrateLegacyWorkspaceMemory`、`WorkspaceMemoryDialog` 等全套内置 UI 与 i18n；主仓不保留任何对 `picode-memory` 或 `.pi/memory/` 的硬编码，仅保留历史 `setting.json` (`memoryEnabled`) 与历史持久化 intent (`modelExecution.memoryExtraction: "skip"`) 的最小反序列化兼容字段。

## Capabilities

### New Capabilities
- `plugin-layered-config-access`: 面向工作区 runner 与会话 `piExtension` 的非敏感分层配置（User 默认 + Workspace 覆盖）读写原语与安全边界。
- `scoped-workspace-file-access`: 带路径前缀授权约束的工作区文件受控读写（含批量读写、路径安全校验、统一文件锁与跨客户端失效刷新通知）。
- `plugin-background-model-completion`: 受控单轮后台模型补全（`app.models.complete`）、跨作用域模型目录读取、限流审计以及长时可取消异步作业协议。
- `plugin-system-prompt-coalescing`: Pi 会话末尾的多插件安全 System Prompt 段落合并机制，兼顾 Provider 兼容性与多插件组合隔离。
- `picode-memory-plugin`: 独立原生插件 `picode-memory` 的工作区记忆存储、配置迁移、增强 UI、自动/手动抽取与预览确认式整理能力。
- `remove-builtin-workspace-memory`: 从 ZCode 主仓彻底移除内置项目记忆服务、运行时编排与 UI，并守住历史配置反序列化与无关同名模块的边界。

### Modified Capabilities
<!-- None: openspec/specs/ currently has no existing main specs; all behaviors are captured as new capabilities above. -->

## Impact

- **插件 SDK 与契约**：`apps/picode-cli/packages/plugin-sdk`、`apps/picode-cli/packages/contracts`、`packages/shared/src/picode-protocol/`（能力目录、路径约束声明、分层配置/文件写/模型补全/异步作业 wire 协议）。
- **权限与设置适配器**：`apps/picode-cli/packages/adapters/src/plugins/`（`capability-grants.ts`、`install-review.ts`、`settings/owner.ts`）。
- **Pi Host 与 CLI Bootstrap**：`apps/picode-cli/packages/pi-host/`（`session-factory.ts`、`plugin-gui-handles.ts`、`native-plugin-ui-runner*.ts`、`session-registry.ts` 删除内置记忆）；`apps/picode-cli/packages/bootstrap/`（`native-plugin-runtime-runner.ts`、`native-plugin-gui*.ts`、`native-plugin-workspace-files.ts`、`pi-session-record.ts`）。
- **Services / Desktop / Client / UI**：移除 `packages/services/src/memory/`、`ServiceChannels.Memory`、`packages/ui/src/WorkspaceSidebar/WorkspaceMemory*.tsx`、`MemorySettingsViewer.tsx` 及相关 i18n；更新插件安装审查与能力授权 UI 以展示路径前缀约束与新能力文案；更新 `nativePluginAttachment.ts` 与 `guiBridge.ts` 支持长时异步作业与工作区失效刷新。
- **外部插件仓**：新建 `D:\Study\Code\Github\PiCode_Plugins\picode-memory`（标准 `.picode-plugin/`、`SPEC.md`、`src/`、`extensions/`、`runner/`、`ui-src/`→`ui/`、`tests/`、`scripts/pack.py`）。
- **兼容性**：老用户 `<workspace>/.pi/memory/` 目录与 Markdown 文件格式 100% 沿用；老 `.pi/picode.json` 的 `features.memory*` 在安装插件后首次读取时自动兼容导入一次；历史全局目录惰性迁移不再保留；历史 `setting.json` 与持久化 intent 反序列化不受破坏。
