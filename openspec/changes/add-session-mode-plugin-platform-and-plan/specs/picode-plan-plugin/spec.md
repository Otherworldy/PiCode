## ADDED Requirements

### Requirement: `picode-plan` 标准原生插件
独立插件工程 `D:\Study\Code\Github\PiCode_Plugins\picode-plan` SHALL 以标准 PiCode 原生插件形态实现完整的 Markdown 计划模式，支持中英双语，并复用 Apache-2.0 `@plannotator/ui` 的 Markdown 标注组件打包进隔离 `renderer: "page"`。

#### Scenario: 计划生成与只读约束
- **WHEN** 用户在安装并启用 `picode-plan` 后激活计划模式并提交需求
- **THEN** 模型仅能调用只读工具探索代码库并通过 `plan_submit` 提交 Markdown 计划，任何写文件、Shell 或子代理越权调用均被宿主声明式 `toolPolicy` 阻断
- **AND** `plan_submit` 持久化计划内容，申请 `reviewHold`，并打开 `plan-review` 面板

#### Scenario: 双端 Markdown 批注、修订与批准自动实施
- **WHEN** 用户在桌面端侧栏 Tab 或配对手机 Web 端全屏 Sheet 的 `plan-review` 页面内打开计划审阅
- **THEN** 页面 1:1 参考 Plannotator 原版布局与交互设计：包含单行透明磨砂顶栏、右上角 `DecisionControl` 联合分裂决策药丸（0 批注默认绿色 `Approve` + 下拉「附注批准 / 要求修改 / 暂不决策关闭」；有批注自动切换紫色 `Send Feedback` + 下拉「附带总评发送 / 携带批注批准 / 忽略批注批准确认弹窗」）、左侧目录 `TableOfContents`、居中对称纸张 `Viewer` + `StickyHeaderLane` + `AnnotationToolstrip`（`showHelpLink={false}`）+ 修订对比 `PlanDiffViewer`、以及右侧原版 `AnnotationPanel` 批注面板
- **AND** 页面自动同步宿主 `hostAppearance`（亮/暗主题与语言），并在严格 `native-plugin-page` CSP 下无报错运行（无内联脚本、无内联样式注入、无外网请求、无 YouTube help iframe）
- **AND** 点击「发送修改意见」结算 reviewHold、保持计划模式并将结构化批注发回模型修订计划
- **AND** 点击「批准并实施」结算 reviewHold、退出计划模式并触发模型按批准计划开始实施
- **AND** 点击「关闭」仅结算 reviewHold，保持计划模式不误判批准

#### Scenario: 会话内计划进度待办清单（从主仓提取至 `picode-plan`）
- **WHEN** 模型调用 `plan_progress` 上报步骤完成状态
- **THEN** `picode-plan` 使用通用原生插件 UI 原语（`collapsible` + `stepGlyph` + `text.strikethrough`）在 `session.capsule.section` 渲染可折叠胶囊计划进度，并在存在未完成步骤时于 `session.composer.above` 渲染输入框上方可折叠进度抽屉；无计划步骤或全部完成后抽屉静默隐藏
- **AND** PiCode 主仓不再承载会话内旧待办清单 UI（`ComposerTodoDrawer`、`messageStreamTodoModel`、`ConversationStatusPanel` 的 `PlanStatusSection`），保留独立的工作区待办看板（`TodoListPane`）与旧历史会话只读不崩溃兼容

### Requirement: 清除主仓内置 Plan 与 Plannotator Plan 特判
PiCode 主仓 SHALL 移除内置 Plan 开关、Plannotator Plan 专用补丁与 `PlanDetailSidePane`，且禁止宿主代码硬编码引用 `picode-plan` 的插件 ID、工具名或表面 ID。

#### Scenario: 未安装计划插件时主仓无 Plan 入口与特判
- **WHEN** 工作区未安装或未启用 `picode-plan`
- **THEN** Composer 模式菜单不显示内置 Plan 开关，宿主不探测 `@plannotator/pi-extension` 或拦截 `/plannotator-plan-mode`

#### Scenario: 历史旧会话打开不崩溃
- **WHEN** 用户打开包含旧版 `planEnabled` / `EnterPlanMode` / `ExitPlanMode` 记录的历史会话
- **THEN** 协议解析与对话时间线渲染不抛错且正常显示已有对话消息
