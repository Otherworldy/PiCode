# 工作区原生插件区块

> **已替代（历史切片记录）**：旧 `native-plugin-sections`（`workspace.row` / `project.row`）已由统一 `nativePlugin/gui` 下的 `session.row.badge`、`workspace.git.actions`、`workspace.todos.actions`、`workspace.files.actions` 等容器挂载点取代。最新开发指南见 [PiCode 原生插件开发指南](../picode-native-plugin-capabilities.md)。

会话行以工作区路径、身份和远端连接 ID 判断目标是否变化。同一行重渲染时复用目标，展开的区块保留实例与操作状态。分组视图在普通行容器内使用块级元素，其它会话列表使用列表项。

工作区区块在首次挂载、工作区目标或附件服务变化时发现。行内改名、排序和其他局部界面状态更新在区块仍挂载时保留已展开实例。切换选中会话、离开侧栏视图或虚拟行卸载时释放会话行区块。该行重新挂载时重新发现贡献。项目目录读取失败时卸载行内区块，恢复读权限后重新发现。

工作区 Git、文件、待办、自动化和项目目录行复用原生区块的列表、打开、执行和关闭协议。挂载点为 Git 面板 `workspace.git.actions`、文件树 `workspace.files.actions`、待办 `workspace.todos.actions`、自动化 `workspace.automations.actions`、项目目录对话框的行 `project.row` 和当前选中任务行 `session.row`。`listSections` 接受显式工作区槽位且无需插件 ID。`openSection` 同时需要工作区槽位、插件 ID 和贡献 ID。原有应用设置区块请求保持原形状。只有原生渲染器的工作区作用域贡献能进入工作区槽位。

工作区区块按工作区、附件代次、槽位、插件与贡献归属。`workspace.section.view` 展示声明视图，`workspace.section.run` 允许启动受信 runner。Git 动作独立要求 `workspace.git.read`。没有匹配能力绑定时，动作标记不可用。展示授权可单独签发。列表按插件 ID 与贡献 ID 排序，并与既有区块共享实例上限。UI 挂载到 Git 面板、文件树、待办页与自动化页并复用现有原生组件。待办与自动化不新增 UI 页签：区块堆叠在各自既有表面之上，随主视图切换卸载。桌面和配对手机使用各自现有附件；离开面板或换目标释放实例。

项目目录行只给本窗口已打开标签的本地成员挂 `project.row`。成员按身份键（`workspaceIdentity?.trim() || workspacePath`）匹配已开标签，区块目标的工作区路径、身份与远端会话取自那个标签，因此不会把同路径的另一个身份当成同一行。没有已开标签的成员、远程成员以及目录里的其它行都不渲染区块，也不发 `listSections`——否则列表请求会连到还没运行的 agent 把它唤醒。区块沿用 `WorkspaceNativePluginSections` 的既有守卫布局（有界高度、内部滚动），不新增面板或页签；关闭对话框随卸载释放实例。同一批成员上的插件菜单（`project.menu`）与选中成员动作见[项目目录行的插件菜单](project-catalog-plugin-menu.md)：它按同一判定挂载，只在展开时用成员冻结目标打开区块。

会话行 `session.row` 只挂在本窗口已打开标签的本地、非临时工作区中当前选中的任务行上。任务行会出现在时间线、置顶区、purpose 分组（项目 / 对话）和左侧分组视图（`WorkspaceGroupedTasksSection` 的顶层行与 group 内行）中，同一会话在这些表面重复渲染时只挂一次：每个列表按工作区 key 与 taskId 找到第一个 active 行，其余行不渲染区块。置顶查询与 timeline / 项目列表互斥（`pinned = 1` 与 `pinned = 0`），因此置顶和 purpose 表面不会各挂一份；分组视图与这些表面由同一侧栏模式切换互斥渲染，一个视图里任务只出现一次（拖拽浮层那份不挂），所以只按行自身的 active 判定即可挂唯一一份。区块作为行交互层之外的兄弟节点渲染（分组视图中即行容器内、可点击行元素之后），点开或执行区块动作不会选中任务或重新打开会话，也不进入 dnd-kit 的拖拽/放置节点；行高由虚拟列表的 `measureElement` 量回，区块高度计入同一行。未打开的会话、对话 purpose 的 app 管理临时 cwd 以及远程工作区都不挂载，也不发 `listSections`，避免唤醒未运行的 agent。区块的读取授权绑定该行已打开的工作区（`session.list`）。

归档视图同样为当前打开的选中会话提供 `session.row`。按工作区身份和会话 ID 匹配唯一选中行，再从当前标签取 purpose，沿用本地非临时工作区限制。归档查询与置顶及时间线查询互斥。区块以归档行的兄弟节点挂载，点击区块内控件不会触发任务行选中。恢复或删除结果由任务服务事件驱动列表刷新，以及区块随目标离开列表卸载。

`session.row` 的 `openSection` 可以带一个可选的选中会话 ID（旧客户端不带，行为不变：只展示）。带该字段时 CLI 先按认证附件的工作区 key 核对该会话在本 Host 仍有活动 owner 租约（租约键同时含工作区 key 与会话 ID，同路径不同身份、另一工作区或已关闭的会话都不命中），核对通过才把 `{ sessionId, workspaceKey }` 连同当时的租约 ID 冻结进这个区块实例；核对失败按 `plugin_page_instance_detached` 拒绝整个打开，不签发只带部分目标的实例。该字段只在 `session.row` 有效，别的槽位或独立页面带上它是无效请求。`invokeSection` 帧与动作输入仍不含会话、工作区或附件目标：冻结只发生在打开时，之后的动作不读“当前选中行”这类环境状态。同一附件、工作区、插件与贡献按冻结的会话复用实例；换了选中行、或同一会话的 owner 租约换代（会话重开）都算另一个实例，旧实例不再可写也不被复用。本切片的读面不写入；会话行写入见[直接写契约](picode-native-plugin-task-services.md#会话行单会话写接线私有-stdio-写帧-nativepluginwritesessionmetadata)。

```text
Git 面板 / 文件树 / 待办页 / 自动化页 / 项目目录行 / 选中任务行 → 认证附件 → CLI 当前工作区与安装代次 → 区块绑定
用户点击 → CLI 已打开区块 → 同一调用内的 workspace.git.read 绑定（Git 动作）
         → 私有 stdio → 已连接工作区的 Host Git 投影 → 复核并交付
```

私有读帧携带 CLI 绑定当前工作区的 identity/path 和严格的 Git 选择器。窗口 Host 比对当前 stdio 客户端的工作区，拒绝远端客户端和路径漂移。选择器内部没有工作区字段。超时、断开或撤权时只回复不可用。

验收覆盖同路径不同身份、同身份不同路径、跨槽位或附件打开、无读取授权、撤权后的迟到结果及两个客户端分别关闭自己的区块。项目目录行的挂载由 `packages/ui/src/WorkspaceSidebar/ProjectCatalogDialog.test.tsx` 覆盖：已打开标签的本地成员挂载并按身份键取目标、未打开的成员不挂载、同路径不同身份不误挂、仅有路径的本地标签不带身份挂载、远程成员即使标签已打开也不挂载。会话行的挂载由 `packages/ui/src/native-plugin-sections/SessionRowNativePluginSections.test.tsx` 覆盖：选中本地会话挂 `session.row` 且作为列表项的兄弟节点渲染、未选中不挂载、对话 purpose 临时 cwd 不挂载、远程附件与远程身份不挂载、宿主无服务时不渲染；重复行的唯一挂载点由 `packages/ui/src/native-plugin-sections/sessionRow.test.ts` 覆盖。分组视图的行挂载由 `packages/ui/src/workspace-grouped-tasks/task-item.test.tsx` 覆盖：选中行挂一份 `session.row` 且位于可点击行元素之后、未选中行不挂载、同 taskId 但 workspace 身份不同不挂载、对话 purpose 不挂载、远程附件不挂载、拖拽浮层不挂载。真实界面上区块以既有 `data-testid="native-plugin-workspace-section"` 渲染在 `data-testid="project-catalog-members"` 的对应行内；会话行区块以 `data-testid="session-row-native-plugin-section"` 渲染在选中任务行之后。运行可用性随真实挂载发布。

这些表面都只在本窗口的本地、非临时工作区发现区块。远程工作区与临时外部目录没有这些区块入口；项目目录行额外要求该成员已有打开的标签；会话行额外要求该任务正是当前选中且已打开的会话，且不来自对话 purpose 的临时 cwd。判定由同一处工作区目标解析给出，界面不各自复制规则。
