# Spec Delta

## Purpose

向原生插件系统化开放覆盖全局导航、左右底三栏工作台、会话流、自定义工具卡、划词与输入框上下文的完整前端挂载点矩阵，执行零贡献零噪音规则，并移除冗余宿主内建入口与特定插件硬编码桥接。

## ADDED Requirements

### Requirement: 开放全局导航、主视图与多标签工作台挂载点
系统 SHALL 开放 `app.sidebar.nav`、`app.mainView`、`app.commandPalette`、`app.dialog`、`workspace.header.actions`、`workspace.sidePane.tab` 与 `workspace.bottomPane.tab` 挂载点，允许插件注册左侧栏一级主视图、全局命令搜索项、顶栏动作、右侧栏并排标签及底部栏（与终端并列）标签。

#### Scenario: 从左侧栏一级入口切换至插件主视图并保留侧栏
- **WHEN** 已启用插件贡献了 `app.sidebar.nav` 与关联的 `app.mainView`，用户点击左侧栏顶部该导航项
- **THEN** 主工作区切换渲染该插件主视图并保留左侧导航栏可随时切回聊天、待办或自动化视图

#### Scenario: 在右侧栏加号菜单与底部终端栏打开插件标签
- **WHEN** 已启用插件贡献了 `workspace.sidePane.tab` 与 `workspace.bottomPane.tab`
- **THEN** 右侧栏 `+` 新建标签菜单及启动页列出该插件面板并支持拖拽排序，底部面板标签栏与内置终端并列展示该插件标签

### Requirement: 开放侧栏树菜单、内置面板与设置页挂载点
系统 SHALL 开放 `workspace.menu`、`session.menu`、`session.row.badge`、`workspace.files.actions`、`workspace.files.menu`、`workspace.git.actions`、`workspace.todos.actions`、`settings.tab` 与 `settings.section` 挂载点，支持对项目、任务、工作区文件、Git/待办面板及设置页进行扩展。

#### Scenario: 右键工作区文件触发插件菜单并打开预览面板
- **WHEN** 用户在左侧文件树右键某个文件并点击插件贡献的 `workspace.files.menu` 动作
- **THEN** 插件收到当前工作区身份与冻结的文件相对路径，并可在右侧栏打开自定义预览标签

### Requirement: 开放会话流、自定义工具卡、划词菜单与输入上下文挂载点
系统 SHALL 开放 `session.header`、`session.capsule.badge`、`session.capsule.section`、`session.tool.renderer`、`session.tool.actions`、`session.message.actions`、`session.selection.actions`、`session.inline`、`session.interaction`、`session.composer.above`、`session.composer.toolbar`、`session.composer.actionMenu`、`session.composer.contextProvider` 与 `session.composer.footer` 挂载点。

#### Scenario: 插件接管自有工具卡片渲染并支持阻塞式用户交互
- **WHEN** 同包 Pi 扩展注册的工具在会话中被调用，且插件声明了匹配该工具的 `session.tool.renderer` 或发起 `session.interaction` 请求
- **THEN** 消息流使用该插件的自定义视图渲染该工具卡，阻塞式交互在底部输入 Dock 原位呈现表单并在用户提交后将结果回传给工具调用

#### Scenario: 插件提供 `@` 上下文数据源注入消息草稿
- **WHEN** 用户在输入框键入 `@` 并选中插件通过 `session.composer.contextProvider` 提供的条目后发送消息
- **THEN** 输入框顶部显示对应的上下文标签，发送时将该插件解析的结构化上下文随用户消息一并交付会话

### Requirement: 所有挂载点严格执行零贡献静默规则
当某挂载点在当前工作区或会话作用域下没有任何已启用插件的有效贡献时，客户端 MUST 不渲染空按钮、空菜单项、空抽屉或多余分隔线。

#### Scenario: 未安装任何插件时界面无插件空入口
- **WHEN** 当前目标 Host 未启用任何原生 GUI 插件，用户浏览左侧栏加号菜单、任务右键菜单、顶栏与聊天流
- **THEN** 界面不出现任何指向空列表的插件入口或占位标签

### Requirement: 移除冗余内建入口并将后台进程插件纯插件化
系统 SHALL 移除侧栏项目分组加号菜单中的内建「项目目录」对话框入口与任务右键菜单常驻的「会话插件面板」入口；并在挂载点完备后以零宿主特判的标准原生插件实现 `pi-processes`，同步移除宿主内的 `pi-process-bridge` 硬编码适配。

#### Scenario: 无宿主硬编码桥接运行后台进程插件
- **WHEN** 宿主已移除 `pi-process-bridge` 特判代码，用户安装启用标准化的进程原生插件并在会话中启动后台进程
- **THEN** 桌面与配对手机均在状态胶囊或底部标签实时显示运行中进程，用户可查看实时日志并停止指定进程而不中断当前对话轮次
