# Tasks

## 1. 公开契约与运行时

- [x] 1.1 新增版本化的原生 UI、能力、动作与事件契约及公开 SDK，提供生成目录与清单校验入口。验证清单引用、未知版本、兼容降级及 MCP 声明独立解析，记录首批 ID 与版本约定。
- [x] 1.2 接入安装审查和授权界面，分别呈现安装、启用、授权与运行可用状态。验证拒权、权限升级、摘要变化及旧授权复核。同步安装和授权指南。
- [x] 1.3 实现不可变执行资源、作用域绑定、旧代次失效和 client attachment 验证。使用并发安装、同路径不同 Host、撤权及会话重载测试覆盖读取、提交、迟到帧和资源交付。
- [x] 1.4 接入按需 runner、请求校验、限额、订阅租约和清理，并提供测试宿主及结构化诊断。验证异常退出、负荷下的慢消费、最后一个租约释放和旧工具/MCP 回归。

运行时测试和桌面／配对 Web ZIP 面板实测见 [会话面板验收记录](session-panel-acceptance.md)。

## 2. 应用 UI 与交互协议

- [ ] 2.1 实现扩展点目录装配、共享 UI 接入及类型化导航、聚焦和关闭动作。逐个验证胶囊入口和正文、**胶囊展开后自动显示的独立 UI 区块**、独立页、会话面板、项目与 session 行及菜单、会话头部/输入/消息/工具、文件/Git、待办/自动化、设置和插件详情的挂载、目标及窄屏入口。
  胶囊入口和正文、会话页头及输入工具栏已完成 Electron 和配对 Web 验收，并在目录声明可用。见 [会话面板验收记录](session-panel-acceptance.md)。

  已安装插件详情已通过双端 ZIP 验收，覆盖目标隔离、真实手势和配对 Web 撤权后刷新。见 [插件详情验收记录](plugins-detail-acceptance.md)。

  会话消息操作栏已通过双端 ZIP 验收。该扩展点只接受静态贡献，见 [会话消息操作栏规范](../../../docs/specs/picode-native-plugin-session-message-actions.md) 与 [验收记录](session-panel-acceptance.md#会话消息操作栏21)。

  `settings.section` 已通过 [双端 ZIP 验收](app-page-settings-acceptance.md#宿主设置区块与应用级-runner)，目录声明原生设置区块可用；独立的 `settings.page` 不在该验收范围。

  胶囊展开后自动显示的独立区块（`session.capsule.section`）已通过 Electron 和配对 Web 的正负向 ZIP 验收。两端覆盖自动挂载、收起重开、真实动作回执，以及旧入口绑定正文的回归。公开目录目前为 `supported: false`。见 [会话状态胶囊验收记录](../../../docs/specs/picode-native-plugin-session-capsule.md#capsule-21-zip-双端验收记录)。

  隔离候选已通过应用与工作区导航、会话行菜单、实时工具详情和独立设置页的双端 ZIP 验收。会话菜单和设置页在默认目录关闭时不发列表请求，CLI 拒绝返回相应入口。见 [验收记录](verification.md)。
- [x] 2.2 接入 PiCode 通用组件渲染器与动作桥，覆盖列表、表格、状态、日志、表单和按钮。用组件与集成测试验证胶囊内操作、多个插件排序、键盘交互、主题及错误回执，并记录组件目录。见 [会话面板验收记录](session-panel-acceptance.md)。
- [x] 2.3 接入安装包页面资源加载与独立的隔离 bridge。验证越界资源、CSP、伪造来源、旧令牌、页面关闭及跨插件访问，发布页面开发示例。见 [独立页 ZIP 验收记录](app-page-acceptance.md)。
- [x] 2.4 将受授权快照、增量、动作和资源请求接入原桌面 continuous 及配对手机 replayable 路径，更新 shared 协议校验。覆盖断档、配对轮换、跨设备租约、连接换代、命令重试与重复写入约束。面板在同一附件中接收失效信号，换附件后重新授权并读取整份快照。见 [会话面板验收](session-panel-acceptance.md) 和 [会话内容验收](session-content-acceptance.md)。

## 3. 项目与会话 API

- [x] 3.1 建立窗口 Host 持有的持久共享项目目录，首次从既有工作区恢复记录初始化；接入查询、订阅、登记、别名、打开、目录排序与移除。客户端标签开合、标签顺序和焦点保持独立。验证同路径不同身份、确认移除不删文件/历史或强关其他端标签、两端目录收敛，并记录权限范围。

双端目录收敛、标签独立和无 MCP ZIP 分页见 [共享项目目录验收](project-directory-acceptance.md)。目录服务回归覆盖同路径不同身份与仅移除目录记录。

- [ ] 3.2 经 Task/Session 领域服务接入列表与元数据动作。验证创建、已读/未读、标题版本、用户和插件并发、分组/置顶/归档列表更新、重复动作、成功删除已归档项以及拒绝删除已恢复会话，并提供命令示例。

列表读取见 [会话列表 ZIP 验收](session-list-acceptance.md)。重命名、未读状态、置顶、取消置顶、归档、恢复和归档删除已通过双端 ZIP 验收。其余验收与待接入动作见 [会话元数据写入](session-metadata-write-slice.md)。
- [ ] 3.3 实现活会话与无运行时冷会话的统一历史 DTO、分支游标、搜索、用户选区和增量。用老历史分页、实际分支切换、会话未加载及断线场景验证读取范围和授权隔离。

历史 DTO、分支游标、搜索与冷会话直读已落地。隔离 ZIP 双端验收覆盖增量通知、断线后重新订阅、撤销读取授权和用户选区交付。事件与选区的公开目录状态仍待发布确认。见 [会话历史验收](session-history-acceptance.md) 与 [用户选区读取](../../../docs/specs/picode-native-plugin-session-selection.md)。
- [x] 3.4 对附件元数据、预览、字节及工具参数/结果分权。验证大文件限制、越权读取、撤权恢复和无关插件私有字段过滤，发布会话读取权限参考。

已打开会话的桌面／配对 Web 读取与撤权见 [会话历史 ZIP 验收](session-history-acceptance.md)。

会话内容的附件／工具分权夹具、安装投影与 runner 线协议证据见 [会话内容读取分权夹具](fixtures/native-session-content/README.md)；桌面与配对 Web 的实机步骤见 [会话内容验收记录](session-content-acceptance.md)。

## 4. 设置与其他领域 API

- [ ] 4.1 接入插件配置、私有存储和敏感字段配置，支持两种设置视图。验证默认值/工作区覆盖及隔离、迁移回滚、保留配置重装和敏感字段不可回读；文档说明生效时机。

已安装详情和隔离设置页分别完成双端 ZIP 验收。迁移拒绝保留原文件，保留数据重装可读回原配置，敏感字段输入保持为空。

工作区 Git 区块的私有存储读写和 `plugin.settings.changed` 已通过双端候选 ZIP。读写各自校验授权，通知只交付 revision。其余作用域仍待发布或产品决策。见 [插件设置验收](plugin-settings-acceptance.md) 与 [私有存储帧契约](../../../docs/specs/picode-native-plugin-runner-private-storage.md)。

- [x] 4.2 经既有设置服务将主题、语言及任务通知偏好持久化为 Host 共享键，并接入设置页面的唯一提交路径和配对手机重连。测试设备跟随系统的解析、通知权限不变、旧值初始化、未知键、授权及变更事件，发布键及生效时机目录。

桌面与配对 Web 的区块、独立页和应用级 runner 实机结果见 [共享偏好验收](app-page-settings-acceptance.md)。
- [x] 4.3 接入有界文件、Git 读取及监听，测试路径逃逸、资源上限、晚到事件及无权限订阅，同步工作区读取指南。

桌面和配对 Web 的 Git 状态、补丁、文件列表、续页、搜索、分段读取、双端监听和撤权结果见 [Git 区块验收](git-section-acceptance.md) 与 [文件区块验收](file-section-acceptance.md)。

- [x] 4.4 接入待办查询和明确写操作、自动化运行状态、可用模型公开信息。验证领域事件、上下文及敏感字段隔离，记录各能力的写入边界。

模型公开信息、待办列表和自动化列表的桌面与配对 Web 结果见 [公开模型目录验收](model-catalog-acceptance.md) 与 [待办与自动化列表验收](workspace-task-read-acceptance.md)。

- [ ] 4.5 接入命令与输入上下文、通知、问答、确认、进度及用户发起的会话输入。验证真实手势、忙会话接纳、取消与迟到回执，并记录对话交互契约。
  按钮与表单的会话输入已通过桌面和配对 Web 的 ZIP 实测，覆盖空闲提交、忙时排队及取消。见 [会话面板验收记录](session-panel-acceptance.md)。
  声明式命令已通过 Electron 和配对 Web 的 ZIP 验收。两端均在授予后展开命令，撤权后在同一会话投递原文。见 [声明式命令贡献](../../../docs/specs/picode-native-plugin-command-contribution.md)。
  输入上下文通过真实手势写入调用端草稿，撤权及程序化点击均无法写入。现有原生 `ask`／`status` 回归覆盖问答结算、状态与进度。见 [输入上下文验收](../../../docs/specs/picode-native-plugin-composer-input-context.md) 与 [兼容回归](compatibility-acceptance.md)。
- [x] 4.6 接入受控资源打开、复制及文件选择，验证桌面选择与手机本地文件转交的独立语义、取消及未配对请求。记录平台可用性表。

文件选择的宿主手势、桌面工作区引用、手机本地交接和取消已通过 [双端 ZIP 验收](platform-selection-acceptance.md)，未配对请求由附件测试覆盖。复制文本已在桌面写入系统剪贴板，配对 LAN Web 返回平台不可用。[工作区文件受控打开](open-workspace-file-acceptance.md) 已验证 Windows 系统默认应用和配对 Web 的不可用回执；本期不发布 URL 打开入口。

## 5. 整体交付验收

- [x] 5.1 准备一个无 `mcpServers` 声明的通用双渲染器 ZIP。经产品安装并授权，在实际 Electron 和配对手机 Web 构建中验证胶囊内交互、会话面板、通过应用导航打开独立页、通过项目行和设置区执行授权操作、读取历史、保存插件设置及更新白名单宿主设置。执行撤权和断线重连，确认所有原生路径均无需启动 MCP 服务。见 [双渲染器 ZIP 验收](dual-renderer-zip-acceptance.md)。
- [x] 5.2 执行兼容回归，包括现有原生 `ask`／`status`、同包普通 MCP、旧客户端和两种传输模式。在测试中验证原生 UI 不依赖 MCP 连接；同步现行 Host API、UI_PLUGIN 与开发者指南，注明实际支持范围。见 [兼容回归](compatibility-acceptance.md)。
- [x] 5.3 执行受影响包验证、根类型检查、lint、变更架构检查与 OpenSpec strict 校验。记录可复现命令、通过项和未覆盖的平台。见 [验证记录](verification.md)。
