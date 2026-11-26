# 项目目录的插件只读面（Host 私有帧）

> **已替代（历史切片记录）**：原「项目目录」对话框入口（`ProjectCatalogDialog`）与 `project.row` 挂载点已移除；`projects.list` 能力仍保留在 `PLUGIN_UI_CATALOG` 中，而底层目录服务仅服务内部工作区解析。最新开发指南见 [PiCode 原生插件开发指南](../picode-native-plugin-capabilities.md)。

已打开的本地工作区可在项目目录的 `project.row` 贡献中提供读取动作。用户触发动作时，CLI 分别复核 `workspace.section.run` 与读取授权：`projects.read` 只接受空选择器，`projects.list` 接受显式分页选择器（`{ page }`），两者之外的选择器一律拒绝。关闭项目目录或切换附件会释放区块实例和读取绑定。

## 目的

OpenSpec `add-native-plugin-platform` 3.1 要求插件能读取已授权的项目目录。本切片交付这条链路的第一段：
CLI 插件 runner → 窗口 Host 的私有 stdio 帧 `nativePlugin/readProjects` → 项目目录**唯一所有者**的已提交快照。

目录本身仍只有一个所有者：`mountProjectCatalog` 在 `desktop-local` 服务集合里装配的实例
（`packages/services/src/project-catalog`）。受信附件（桌面窗口、配对手机）走
[只读频道](project-catalog-attachment-read.md)与[动作通道](project-catalog-attachment-actions.md)，
插件走这条帧；两者读到的是同一份快照，不另建目录、副本或第二套 `revision`。

## 所有者与投递

```text
插件 runner（CLI 进程）
  └─ createNativePluginProjectsReader          apps/picode-cli/.../native-plugin-projects.ts
        └─ nativePlugin/readProjects（严格空参数）
              ▼
桌面窗口 Host（picodeAgentService 的 wireClient 分派）
  └─ respondToNativePluginProjectsRequest      packages/services/src/picode-agent/nativePluginProjects.ts
        └─ createPluginProjectsReadReader -> getManagedProjectCatalog(services).getSnapshot()
              │                                    （与受信附件只读面同一入口）
              ▼
        projectNativePluginProjects -> 有界、无路径投影（memberId / kind / revision / truncated）
```

| 环节                  | 语义                                                    | 所有者                        |
| --------------------- | ------------------------------------------------------- | ----------------------------- |
| 请求帧                | 严格空对象：没有工作区、附件、成员 id、路径或初始化标记 | 调用方不能指定目标            |
| 读取目标              | Host 从当前受信附件推导，恒取本窗口目录所有者           | `managedProjectCatalogs` 侧表 |
| 快照与 `revision`     | 直接转发所有者的已提交快照，不按附件或插件重新编号      | 项目目录 app 层单写入队列     |
| 投影字段              | 只有 `memberId`、`kind`、`revision`、`truncated`        | 帧契约                        |
| 无窗口目录 / 非受信端 | 只回答 `unavailable`，不回退到别的窗口目录              | 应答边界                      |

- 可用性只有一处判定：服务集合是否挂载了窗口目录（`shouldMountProjectCatalog`）。独立 CLI、standalone
  Web Host、`desktop-attached-remote`、SSH / WSL / Docker 的 scoped 集合都不注入读口，因此回答
  `unavailable`，不会拿到别的窗口的目录。
- 应答还要求：私有 stdio 传输、该 client 仍是本工作区的 Host 托管主客户端（未被换代或断开）、
  工作区不是远端身份。读取前后各复核一次，读取期间撤权/断开的一律不交付。
- 投影不含 `workspacePath` / `workspaceIdentity` / `workspaceKey` / 别名。插件拿到的是
  `ProjectCatalogNavigationTarget` 形状的引用；打开标签所需的地址仍由 Host 内部解析。

## 有界交付

- 一次读取最多交付 `NATIVE_PLUGIN_PROJECTS_LIMITS.maxProjects` 个成员，超过时置 `truncated: true`，
  不静默截断。分块交付见下节的显式分页；变更订阅见
  [项目目录的插件变更订阅](project-catalog-plugin-changes.md)。
- 重复读取不产生缓存：每次 `getSnapshot()` 都进入所有者单写入队列；不轮询、不写回、不派生新状态。
- 读取失败、目录未装配、帧形状不合法都折叠成同一种 `unavailable`，不把校验细节、异常文本或目录内容
  透给插件。

## 显式分页（`projects.list`）

整份快照之外的第二条读面：`projects.read` 的形状与严格空选择器都不变，分页是同一帧上的显式
opt-in，由独立能力 `projects.list` 授权。

| 环节     | 语义                                                                                                        |
| -------- | ----------------------------------------------------------------------------------------------------------- |
| 能力     | `projects.list`（workspace 作用域、read），已通过 Electron 与配对 Web 验收                          |
| 请求帧   | `{ page: { revision, offset, limit? } }`；省略参数或 `{}` 仍走整份快照分支                                  |
| 读取目标 | 与 `projects.read` 同一个所有者 `getSnapshot()`：没有第二份目录、没有游标缓存或独立分页状态                 |
| 修订号   | 请求里的 `revision` 必须等于所有者当前已提交的 `revision`，不等就整页拒绝                                   |
| 页边界   | `offset` ≤ `maxProjects`，`limit` 缺省 `defaultPageSize`、上限 `maxPageSize`                                |
| 投影     | 与整份快照同形：只有 `memberId` 与 `kind`，没有路径、身份键或别名，顺序即目录提交顺序                       |

- 结果只有三种：`{ status: "page", view }`、`{ status: "failed", code: "revision_conflict" }`、
  `{ status: "unavailable" }`。修订号不一致时不交付任何成员：插件要重读一次整份快照再继续翻页，
  Host 不把更旧或更新的成员混进这一页。
- 区块读选择器就是分页选择器本身（`{ revision, offset, limit? }`），帧上的 `page` 包装由 CLI 适配器加：
  插件拿到的也是这三种终态，整份快照的形状不会从分页路径漏出。
- 帧仍然严格：多一个字段（工作区、附件、`memberId`、路径）或 `limit`／`offset`／`revision` 越界、
  非正整数的请求整帧拒绝并回答 `unavailable`，不读目录、不给校验细节。
- 页位置自洽：`hasMore` 与 `nextOffset` 由 `offset + projects.length` 推导，非空页才可能
  `hasMore: true`；翻到窗口末端（`maxProjects`）即结束，不会给出无法继续的 `nextOffset`。
- 分页不扩大可见规模：仍是同一批 ≤ `maxProjects` 个成员，只是分块交付，`projects.read` 与
  `projects.list` 读到的是同一个所有者的同一份快照。
- 变更订阅不改：`projects.changed` 仍只配 `projects.read`，事件只带修订号；`projects.list` 用
  `revision_conflict` 表达「这一页已过期」。
- 能力目录宣告 `projects.list` 可用。CLI 按本次区块和动作复核分页授权。

## 不属于这条面

- 能力目录已发布 `projects.read` 的 workspace 作用域并标为 `supported: true`（`project.row` 与 `project.menu` 区块的读动作已装配）。项目目录的 `project.row` 原生区块可触发一次有界读取，`project.menu` 菜单贡献只读同一份已提交目录，范围见 [工作区原生插件区块](picode-native-plugin-workspace-surfaces.md) 与 [项目目录行的插件菜单](project-catalog-plugin-menu.md)。`app.page` 的接线待实现。
- 没有游标：分页只有修订号 + 页位置，没有服务器侧游标、快照缓存或续页令牌。变更订阅另走
  `projects.changed` 事件（见 [项目目录的插件变更订阅](project-catalog-plugin-changes.md)），
  帧本身仍是一次读取。
- 不提供登记、别名、排序、移除或打开动作；这些写入口只在 Host 内部与受信附件动作通道上。
- 不修改 agent / web / mobile 重连链路，也不改动 `ServiceChannels.ProjectCatalog` 的注册条件。

## 验收

- 帧契约（`packages/shared/src/plugin-projects.test.ts`）：方法名、严格空参数、显式分页选择器、
  投影字段白名单、成员数量与 id 上限、`available` / `page` / `failed` / `unavailable` 四种结果与页
  位置自洽。
- Host 应答（`packages/services/src/picode-agent/nativePluginProjects.test.ts`）：受信 stdio + 托管工作区
  才回答；无读口、非 stdio、远端身份、换代的 client、工作区不匹配一律 `unavailable` 且只回答一次；
  读取抛错、越界投影、响应发送失败都退出且不补第二个响应；真实 `mountProjectCatalog` 实例上，
  提交（移除成员）后重读拿到同一个所有人的新快照与新 `revision`，序列化结果不含路径与别名；
  分页按 `offset`／`limit` 交付同一快照的连续成员、修订号不一致整页拒绝且不交付成员。
- CLI 客户端（`apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-projects.test.ts`）：
  严格空参数、显式超时、信号透传、不重试、响应严格校验、`unavailable` 折叠成固定文案；分页选择器
  原样发出、只放行 `page` / `failed` / `unavailable` 三种结果，整份快照结果不回落到分页路径。

复现命令（仓库根目录）：

```bash
node_modules/.bin/vitest run packages/shared/src/plugin-projects.test.ts
node_modules/.bin/vitest run packages/services/src/picode-agent/nativePluginProjects.test.ts
node_modules/.bin/vitest run packages/services/src/project-catalog
node_modules/.bin/tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-projects.test.ts
node_modules/.bin/tsc -b packages/services
node_modules/.bin/tsc -p apps/picode-cli/packages/bootstrap/tsconfig.json --noEmit
node_modules/.bin/oxlint packages/shared/src/plugin-projects.ts packages/services/src/picode-agent/nativePluginProjects.ts packages/services/src/node.ts packages/services/src/picode-agent/picodeAgentService.ts apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-projects.ts apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-instances.ts apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-settings-actions.ts apps/picode-cli/packages/bootstrap/src/picode-protocol/server.ts
```

以上只覆盖帧、投影与客户端边界；真实 Electron 窗口与配对手机上的插件 runner 派发仍属未接入部分。
