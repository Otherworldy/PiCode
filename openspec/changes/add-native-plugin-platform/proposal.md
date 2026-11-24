# Proposal

## Why

PiCode 原生插件已经能调用宿主问答和状态能力，但扩展应用页面、读取会话、管理项目和修改设置仍缺少稳定的公开契约。需要让插件围绕现有业务服务提供完整功能，并让桌面与配对手机操作同一个会话。

## What Changes

- 发布可协商版本的原生插件 SDK 和能力目录，统一安装审查、授权、作用域、运行时、订阅、撤销和诊断。保留现有 `ask`、`status` 和标准 MCP Apps 契约。
- 同时交付宿主组件描述和插件包内隔离页面。首批入口覆盖胶囊内可交互内容、独立页面、会话面板、导航、项目/session 行、会话输入和内容区、文件/Git、待办/自动化、设置和插件页。发布导航与页面操作及用户手势契约。
- 开放项目和 session 列表读取、筛选、组织和明确的写操作。提供会话内容分页、分支、工具结果、搜索、用户选区和独立授权的附件读取。
- 开放插件设置与存储、宿主白名单设置、命令及上下文、问答通知、工作区文件/Git 读取、任务与运行状态、模型目录、受限平台意图及诊断。将需要更多产品约束的能力列入兼容演进目录。
- 桌面与配对手机交付同等的插件页面、扩展入口和领域操作。真实安装件验收覆盖两种渲染器、零 MCP、权限和断线恢复。

## Capabilities

### New Capabilities

- `native-plugin-runtime`: 版本协商、安装审查、授权、执行端口、订阅与失效。
- `native-plugin-surfaces`: 宿主扩展点、页面操作、两种渲染器与手机远控。
- `native-plugin-projects-sessions`: 项目和会话目录、领域动作与会话内容读取。
- `native-plugin-settings`: 插件配置与存储、设置页扩展、宿主设置键。
- `native-plugin-host-services`: 工作区数据、任务、交互、Agent 与可用平台意图。

### Modified Capabilities

OpenSpec 当前无已归档的 capability。既有行为依据 `docs/specs`，实现时同步受影响的现行规范与开发指南。

## Impact

涉及 CLI 的 contracts、adapters、bootstrap 和 Pi Host，共享协议、领域服务、共享 UI、Desktop 与手机 Web 构建。首期以通用样包验收。`picode-process` 等具体插件迁移、自动化定义写入、模型代理、Git 写入、任意宿主 RPC、任意文件系统与 shell 入口均在本变更范围之外。
