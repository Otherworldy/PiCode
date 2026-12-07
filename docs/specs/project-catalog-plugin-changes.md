# 项目目录的插件变更订阅（`projects.changed`）

> **已替代（历史切片记录）**：原「项目目录」对话框入口（`ProjectCatalogDialog`）与 `project.row` 挂载点已移除，`projects.changed` 事件本身保留在 `PLUGIN_UI_CATALOG`。最新开发指南见 [PiCode 原生插件开发指南](../picode-native-plugin-capabilities.md)。

OpenSpec `add-native-plugin-platform` 3.1 要求项目目录「接入查询、订阅」。查询面
（`projects.read` / `nativePlugin/readProjects`）已交付，见[项目目录的插件只读面](project-catalog-plugin-read.md)。
本条只补**订阅**：已打开的 `project.row` 区块在授权 runner 里收到一次有界的目录变更失效，然后自行重读同一次查询。

目录不因订阅多出第二份状态：

```text
窗口 Host 项目目录所有者（单写入队列 + v2/project-catalog.json）
  └─ onChanged（已提交的提交事件，唯一提交源）
       └─ projectCatalogChangeFeed（本进程内的结构适配，不缓存）
            └─ WorkspaceChangeObservation（每实例每事件一份订阅、单槽闩锁、停等接收）
                 └─ 私有 stdio 帧 nativePlugin/workspaceChanges（event: "projects.changed"）
                      └─ CLI 事件键订阅（事件 × 工作区身份键一份）
                           └─ 区块 runner 租约（事件 + 读取授权精确配对）
                                └─ hostWorkspaceChangesEvent { revision }
```

| 环节        | 语义                                                                | 所有者                       |
| ----------- | ------------------------------------------------------------------- | ---------------------------- |
| 提交源      | 只有所有者落盘成功后才广播，`revision` 来自所有者                   | 项目目录 app 层单写入队列    |
| 适配层      | 把 `Event<ProjectCatalogChangeEvent>` 收窄成 `{ revision }` 通知    | 本切片的 feed（无状态）      |
| 订阅与闩锁  | 每实例每事件一份订阅、单槽闩锁、停等接收 20 秒                      | `WorkspaceChangeObservation` |
| 帧          | 既有 `nativePlugin/workspaceChanges` 增加一个闭合事件 ID，帧不变    | `packages/shared`            |
| 槽位 ↔ 事件 | `project.row` 只配 `projects.changed`，读取授权只配 `projects.read` | CLI 区块实例                 |
| runner 租约 | 一个 runner 最多一份租约，事件在租约创建时固定                      | `pi-host` runner             |

## 事件与配对

- 事件 ID 是 `projects.changed`，`scope` 为 `workspace`，契约版本取当前 UI 契约版本。
- 只有 `project.row` 槽位接这个事件：槽位决定事件，贡献的 `subscriptions` 只决定「这个贡献要不要订阅」。
  别的槽位声明它拿不到租约，声明别的事件的 `project.row` 也拿不到。
- 事件与读取授权**精确配对**：`projects.changed` 只接受 `projects.read`。交叉组合（例如
  `workspace.automations.read` + `projects.changed`，或 `projects.read` + `workspace.changed`）一律按未授权拒绝，
  不启动子进程。
- 读取能力必须在本 runner 已签发绑定里（清单声明之外还要真实授权），并且贡献必须声明正在订阅的那一个事件。
- runner 未通告 `hostWorkspaceChangesEvents` 时不建租约、不写帧；`ready` 与
  `hostWorkspaceChangesEvent` 的字段白名单逐字不变（见
  [原生 runner 工作区变更通知帧](picode-native-plugin-runner-workspace-changes-events.md)）。

## 交付形状

- 帧载荷仍是严格的 `{ revision }`：租约内的失效序号。没有成员 id、别名、目录顺序、`workspacePath`、
  `workspaceIdentity`、`workspaceKey`、文件名或异常文本。
- 目录是**窗口级**的：一次提交对同一窗口里每一份 `project.row` 订阅都成立，因此 feed 不按工作区键过滤。
  重排会改变所有行的位置，按「这一行自己的成员没变」过滤会把真实变更丢掉。
- 只回答「目录变过」：插件收到失效后自己再触发一次已授权动作重读 `nativePlugin/readProjects`，读到那一刻的
  已提交快照与新 `revision`。帧不携带目录内容，也不替插件缓存投影。
- 合并与跳号沿用观察层：没有停等接收时只留最新一格，一批提交不会放大成 N 次交付。

## 授权、失效与回收

- 每次 `subscribe` / `next` / `release` 都重新比对 Host 托管工作区；换工作区、远端身份、非 stdio 客户端
  一律 `unavailable`，不建立订阅。
- 停等交付前复核附件与绑定：撤权、断开、换代或关闭时按 `released` / `unavailable` 结算，不交付失效。
- 释放是显式的：runner 关闭、区块卸载、附件关闭或宿主退出都释放同一份订阅；释放后不再有新的停等。
- 新订阅从下一代失效开始，不回放已交付序号，也不在重连后自动恢复——需要时由调用方显式重开。

## 不属于这条面

- 不改目录：登记、别名、排序、移除与 `resolveOpenTarget` 仍只在窗口 Host 内部与受信应用附件动作通道
  （[应用动作通道](project-catalog-attachment-actions.md)）上。
- 不移除目录成员：本切片不删除工作区目录或会话历史，也不同步、重排或强关任何客户端的标签与焦点。
- 没有游标：`nativePlugin/readProjects` 的分页分支只带修订号 + 页位置，没有服务端快照缓存或续页令牌；
  整份快照分支仍是严格空对象。
- 没有插件侧写操作、没有成员级事件：`project.menu` 只按[项目目录行的插件菜单](project-catalog-plugin-menu.md)
  在打开时冻结成员选择器并读同一份已提交目录，不登记 `projects.changed` 订阅，也没有别名、排序或移除绑定。
- 不修改 agent / web / mobile 重连链路，也不改动 `ServiceChannels.ProjectCatalog` 与
  `ServiceChannels.ProjectCatalogActions` 的注册条件。

## 验收

- 帧契约（`packages/shared/src/plugin-workspace-changes.test.ts`）：闭合枚举含 `projects.changed`，
  `subscribe` / `next` / `release` 都接受该事件，未知事件仍整帧拒绝。
- 目录（`apps/picode-cli/packages/plugin-sdk/src/native-ui/catalog.test.ts`）：`projects.changed` 作用域为
  `workspace`，`supported` 随装配点为 `true`。
- 租约（`apps/picode-cli/packages/pi-host/src/native-plugin-ui-runner.test.ts`）：`projects.read` +
  `projects.changed` 开出租约且帧仍只有 `{ revision }`；交叉配对与未声明的贡献都被拒绝且不启动子进程。
- 槽位接线（`apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-settings.test.ts`）：
  `project.row` 区块只订阅 `projects.changed`，一次交付让本次动作结算为 `ok`。
- 提交源（`packages/services/src/project-catalog/adapters/windowChangeFeed.test.ts`）：一次提交一次通知，
  退订后不再通知且不留所有者监听；窗口级提交会同时送达两个不同工作区键的订阅，重复命令不产生第二次交付。

复现命令（仓库根目录）：

```bash
node_modules/.bin/vitest run packages/shared/src/plugin-workspace-changes.test.ts
node_modules/.bin/vitest run packages/services/src/project-catalog
node_modules/.bin/tsx --test apps/picode-cli/packages/plugin-sdk/src/native-ui/catalog.test.ts
(cd apps/picode-cli/packages/pi-host && ../../../../node_modules/.bin/tsx --test src/native-plugin-ui-runner.test.ts)
node_modules/.bin/tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-settings.test.ts
```

以上覆盖所有者、适配、帧、槽位与租约。真实 Electron 与配对 Web 上的实机订阅步骤仍属未验证部分。
