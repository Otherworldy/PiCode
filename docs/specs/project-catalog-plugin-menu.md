# 项目目录行的插件菜单与选中成员动作（`project.menu`）

> **已替代（历史切片记录）**：原「项目目录」对话框入口（`ProjectCatalogDialog`）与 `project.menu` 挂载点已移除。最新开发指南见 [PiCode 原生插件开发指南](../picode-native-plugin-capabilities.md)。

OpenSpec `add-native-plugin-platform` 3.1（项目目录接入）与 2.1（扩展点装配、类型化导航与聚焦）的
下一窄片：把 `project.menu` 挂到项目目录的**选中成员**上，并交付这一片上唯一被授权的动作——
复用应用既有的打开/聚焦算法。查询面（`projects.read` / `nativePlugin/readProjects`，严格空参数）
与变更订阅（`projects.changed`）已交付，见[项目目录的插件只读面](project-catalog-plugin-read.md)
与[项目目录的插件变更订阅](project-catalog-plugin-changes.md)；本切片不改它们的帧与语义。

## 目的与边界

- 菜单**归宿主**：触发按钮、条目顺序、分隔、焦点归还、i18n 与窄屏可达性都由应用决定，插件只提供
  `project.menu` 贡献的标题与内容。插件不能移动菜单、改顺序，也不能把菜单项变成宿主没有实现的动作。
- 本片唯一新增的**动作**是「打开/聚焦这个成员」，由宿主用既有的应用算法执行（见下）。菜单贡献在本片
  只能读（`projects.read`），不能登记、改别名、排序或移除目录成员。
- 不移出、不删除工作区目录或会话历史，不新建目录副本，不写第二份 `revision`，不跨端同步标签或焦点。
  移除仍由应用发起并保留现有确认语义。

## 所有者与投递

```text
项目目录对话框（本客户端，tabStore 持有标签）
  └─ 行 = 目录快照成员（Host 所有者已提交快照，只读投影）
       └─ 宿主自有菜单（仅本端已开标签的本地成员，与 project.row 同一判定）
            ├─ 「打开/聚焦」→ 宿主动作：resolveOpenTarget(memberId) → 本端标签按身份键匹配
            │                                        └─ 命中 activateTab / 未命中本地成员 openLocal
            └─ 「项目插件」→ 成员作用域区块
                 └─ listSections(slot: "project.menu", workspace=该标签)
                      └─ openSection(slot: "project.menu", memberId, workspace)
                           ▼
                     CLI 区块实例：冻结 { memberId, workspaceKey }
                           ▼
                     projects.read（既有私有帧，严格空参数）→ 同一份已提交投影
```

| 环节         | 语义                                                                 | 所有者                    |
| ------------ | -------------------------------------------------------------------- | ------------------------- |
| 菜单挂载点   | 宿主自有菜单，只在**本端已开标签**的本地成员上出现                   | 项目目录对话框（客户端）  |
| 成员引用     | 只有 `memberId`：来自目录快照的成员 id，不含路径、身份键或别名       | 目录快照（Host 所有者）   |
| 实例目标     | `openSection` 的 `memberId` 在打开时冻结，动作帧与输入不再携带目标   | CLI 区块实例              |
| 目录内容     | 仍只有一处：窗口 Host 项目目录所有者；菜单不缓存、不派生第二份目录    | `managedProjectCatalogs`  |
| 打开/聚焦    | 本端标签按身份键匹配，未命中时只开本地成员；不写目录、不动别端       | 本客户端 `tabStore`       |
| 读授权       | `projects.read` 与 `workspace.section.run` 逐次复核                  | CLI 绑定 / 目录读口       |

## 宿主自有菜单

- 挂载条件与 `project.row` 完全一致：只有**本窗口已打开标签的本地成员**才有菜单。没有已开标签的成员、
  远程成员以及目录里的其它行都不渲染菜单，也不发 `listSections`——否则列表请求会连到还没运行的 agent
  把它唤醒。判定由同一处工作区目标解析给出，界面不各自复制规则。
- 菜单是宿主的组件与条目：一项「打开/聚焦」（宿主动作），一项「项目插件」（展开该成员作用域的
  `project.menu` 区块）。插件贡献的标题仍由既有列举返回，宿主不解释、不改写。
- 目录读取失败时菜单按行卸载，恢复读权限后随行重新挂载；关闭对话框即卸载全部实例。

## 选中成员引用（安全边界）

`memberId` 是**选择器，不是授权**：

- 只在 `openSection` 上接受，且槽位必须是 `project.menu`。`project.row`、`session.row`、其余工作区槽位、
  独立页面与 `invoke`／`close` 带上它都是无效目标，整帧拒绝（共享 schema 与 CLI 注册表各一层）。
- 长度上限与该 id 的公开口径一致（`NATIVE_PLUGIN_PROJECTS_LIMITS.maxMemberIdChars`），空白值拒绝；
  不解析、不做路径猜测、不读取文件系统。
- 打开时冻结进区块实例，并计入实例复用键：同一附件、工作区、插件与贡献但换了成员就是另一个实例，
  旧实例不再复用。
- 之后**不再出现**：`invokeSection`、动作输入（`memberId` 是输入保留键）、runner 帧与 `projects.read`
  请求都不含它；插件永远看不到成员路径、身份键或别名。
- 存在性与地址仍由窗口 Host 的项目目录所有者裁决：CLI 没有目录，因此这里既不校验成员是否仍在目录里，
  也不把它当授权凭据。目录侧解析（`resolveOpenTarget`）只发生在受信应用附件上。

## 最小动作：打开/聚焦

宿主动作直接复用应用既有的打开/聚焦算法（`planProjectCatalogMemberOpen`）：

```text
resolveOpenTarget(memberId)（窗口 Host 所有者 → 成员寻址信息）
  ├─ 本端已有同身份键标签（workspaceIdentity?.trim() || workspacePath）→ activateTab
  ├─ 本端没有标签且成员是本地 → openLocal(workspacePath)
  └─ 其它 → unavailable（不新建标签、不建连接）
```

- 「同工作区身份」按身份键匹配，同路径不同身份不会被当成同一个标签。
- 标签开合、顺序与焦点保持在本客户端：动作不写目录、不关闭别端标签、不跨端聚焦，也不产生第二套
  `revision` 或目录副本。
- 动作结果只留在客户端；插件侧拿不到路径、身份键或标签句柄。

## 权限与能力目录

- `project.menu` 贡献执行读动作仍需 `workspace.section.view` + `workspace.section.run` 与 `projects.read`
  三项真实授权；撤权后动作不可用，重新打开区块才会重新发现。
- 菜单贡献在本切片**没有任何写绑定**：项目目录读能力表不把 `project.menu` 映射到目录写动作，
  别名、排序、移除仍只在窗口 Host 内部与受信应用动作通道
  （[应用动作通道](project-catalog-attachment-actions.md)）上，移除的确认由应用发起。
- 公开能力目录发布 `project.menu` 槽位为 `supported: true`。菜单内的贡献仍需各自的读取和运行授权。

## 不属于这条面

- 插件触发打开/聚焦或任何目录写：需要单独授权的绑定与类型化导航结果，本切片不新增该帧字段。
- `session.menu` 与插件侧分页的渲染入口；`nativePlugin/readProjects` 的整份快照分支仍是严格空参数的一次有界读取（分页分支见 [项目目录读取契约](project-catalog-plugin-read.md)）。
- 目录登记、初始化、别名、排序、移除与 `resolveOpenTarget` 的语义变更；标签与焦点的跨端同步。

## 验收

- 共享帧（`packages/shared/src/picode-protocol/native-plugin-page.test.ts`）：`memberId` 只在
  `openSection` + `project.menu` 上有效；空白、超长、别的槽位、独立页面、`invokeSection` 与私有帧的
  交叉组合一律拒绝；投影/请求帧不含成员目标（读 API 向后兼容）。
- 输入保留键（`packages/shared/src/picode-protocol/native-plugin-panel.test.ts`）：`memberId` 不能作为
  动作输入字段。
- CLI 实例（`apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-settings.test.ts`）：
  冻结成员后才签发实例；换成员重新签发；动作帧与输入不带目标；读帧仍是严格空参数。
- 挂载与动作（`packages/ui/src/WorkspaceSidebar/ProjectCatalogDialog.test.tsx`、
  `packages/ui/src/WorkspaceSidebar/projectCatalogOpen.test.ts`）：菜单只挂在已开标签的本地成员上；
  `project.menu` 打开时冻结同一身份键标签的 `memberId` 与工作区；打开/聚焦按身份键命中标签、未命中时
  只开本地成员、身份不匹配时不误命中。
- 能力目录（`apps/picode-cli/packages/plugin-sdk/src/native-ui/catalog.test.ts`）：`project.menu` 声明 workspace 作用域和 native 渲染器。

复现命令（仓库根目录）：

```bash
node_modules/.bin/vitest run packages/shared/src/picode-protocol
node_modules/.bin/vitest run packages/ui/src/WorkspaceSidebar
node_modules/.bin/tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-settings.test.ts
node_modules/.bin/tsx --test apps/picode-cli/packages/plugin-sdk/src/native-ui/catalog.test.ts
```

产品验收通过无 MCP ZIP 在 Windows Electron 和配对 Web 打开同一成员的菜单、读取目录并聚焦项目。
