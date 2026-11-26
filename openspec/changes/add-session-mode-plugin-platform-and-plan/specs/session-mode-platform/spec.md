## ADDED Requirements

### Requirement: 声明式会话模式贡献与目录投影
PiCode 插件 SDK 与宿主 SHALL 支持 `kind: "mode"` 贡献声明，并通过 `nativePlugin/gui` `listContributions` 将已启用插件的模式目录投影给桌面端与配对手机 Web 端。

#### Scenario: 清单解析与多语言校验
- **WHEN** 插件在 `.picode-plugin/plugin.json` 中声明 `kind: "mode"` 条目（含 `modeId`、`title`、`titleI18n`、`description`、`descriptionI18n`、`icon`、`exclusive`、`exclusiveGroup`、`slashCommand`）
- **THEN** `validatePluginManifest` 接受该条目并保留多语言与互斥元数据，且 `"mode"` 位于 `PLUGIN_CONTRIBUTION_HOST_READY` 集合中
- **AND** 若 `modeId` 非法或重复，校验返回 error 级别诊断并拒绝该条目

#### Scenario: 零启用模式插件时零额外 UI
- **WHEN** 当前工作区没有启用任何声明 `kind: "mode"` 的插件
- **THEN** `listContributions` 返回空 `modes` 数组
- **AND** Composer 模式下拉菜单不渲染任何插件模式项或多余占位

#### Scenario: 模式列表双端投影与本地化
- **WHEN** 用户启用声明 `kind: "mode"` 的插件后，桌面端与配对手机 Web 端拉取同一工作区的 `listContributions`
- **THEN** 两端均收到相同的 `modes[]` 元数据，并按各自客户端 `locale` 解析 `titleI18n` 与 `descriptionI18n`

### Requirement: 宿主唯一裁决的会话模式状态与互斥
宿主 SHALL 是每会话活跃插件模式（`activePluginMode: { pluginId, modeId } | null`）的唯一事实源，通过 V4 协议命令与快照在桌面端与配对手机端之间保持一致，并保证互斥规则。

#### Scenario: 已有会话切换插件模式与互斥仲裁
- **WHEN** 客户端发送 V4 `setPluginSessionMode({ mode: { pluginId, modeId } })`（携带有效 `baseRevision`）
- **THEN** 宿主校验该插件已启用且声明了 `modeId`；若与当前未完成 Goal 冲突则返回 `guard.goalModeActive` 拒绝；若与其他已激活的同 `exclusiveGroup` 模式或内置 `ui-design` 互斥，则先原子关闭旧模式再激活新模式
- **AND** 宿主发布 `config.activePluginMode` 增量，桌面端与配对手机 Web 端同步显示该模式的勾选状态与工具栏可关闭标记

#### Scenario: 新建任务草稿预选与首发原子激活
- **WHEN** 用户在 `sessionId == null` 的新任务草稿页勾选某个插件模式并发送首条消息
- **THEN** 草稿仅在本地暂存 `activePluginMode`，发送首条消息时随 `createSession.config.activePluginMode` 传给宿主
- **AND** 宿主在首条用户消息进入模型回合之前原子激活该模式及其绑定 `toolPolicy`

#### Scenario: 插件斜杠触发词路由
- **WHEN** 插件的 `kind: "mode"` 声明了 `slashCommand`（如 `"plan"`）且用户在输入框输入 `/plan <任务>`
- **THEN** 客户端将快捷命令解析为激活该插件模式并发送 `<任务>`（而非硬编码 `/plannotator-plan-mode` 字符串）
