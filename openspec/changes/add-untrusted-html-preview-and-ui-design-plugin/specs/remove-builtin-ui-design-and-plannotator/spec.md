## ADDED Requirements

### Requirement: 彻底移除主仓内置 UI 设计模式与 Plannotator 桥接
PiCode 主仓 SHALL 移除内置 UI 设计模式、Plannotator 进程拦截、环境变量注入、工具装载补丁、内置浏览器 glimpse 关闭注入与推荐市场中的 `@plannotator/pi-extension` 条目，且主仓代码不得硬编码引用 `picode-ui-design` 或 `@plannotator/*`。

#### Scenario: 零启用模式插件时界面无内置 UI 设计入口
- **WHEN** 工作区未启用任何模式插件
- **THEN** Composer 模式菜单不渲染 UI 设计勾选或关闭标记，Pi 插件市场推荐列表不包含 `@plannotator/pi-extension` 且正确保留其余推荐插件（如 `pi-ask-me`），进程启动不写入 `PLANNOTATOR_AGENT_TOOL` 或 `PLANNOTATOR_GLIMPSE`

#### Scenario: 保留 `embeddedBrowser.open` 通用实时通道但移除 Plannotator 生产者
- **WHEN** 移除 Plannotator 进程 spawn 拦截与通知 URL 解析后
- **THEN** 主仓不再产生 Plannotator 浏览器重定向事件，通用 V4 live delta `embeddedBrowser.open` 与 UI 消费者保持完好以备后续复用

### Requirement: 旧会话与历史草稿无崩溃兼容
移除内置 UI 设计与 Plannotator 代码后，系统 SHALL 确保包含历史 UI 设计草稿或历史 Plannotator/UI 设计记录的旧会话可正常打开与继续对话。

#### Scenario: 旧草稿 `uiDesignEnabled` 不阻断新建会话或发送消息
- **WHEN** 本地存储中存在包含 `uiDesignEnabled: true` 的历史 Composer 草稿
- **THEN** 草稿反序列化静默忽略该废弃字段，新建会话与首条消息提交正常执行而不抛出未知命令错误

#### Scenario: 历史 JSONL 会话正常重放与渲染
- **WHEN** 打开包含 `custom_message`（`customType: "ui-design", display: false`）或历史 `plannotator`/`annotate` 工具调用的旧会话
- **THEN** 隐藏消息不渲染到时间线，历史工具调用通过通用 Fallback 卡片展示，会话可正常继续对话

#### Scenario: Goal 互斥回归改由通用插件模式覆盖
- **WHEN** Goal 模式与互斥的插件模式同时参与会话切换
- **THEN** 集成与单测通过通用 `setPluginSessionMode` 验证互斥守卫，不依赖已移除的 `setUiDesignMode`
