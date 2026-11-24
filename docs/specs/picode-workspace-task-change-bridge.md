# 工作区任务失效的跨进程桥

## 目的

`workspaceTaskChange.ts` 中的提交总线只覆盖**单个所有者实例**：待办与自动化各自在自己的进程/实例里
提交，别的窗口 Host、desktop main 与常驻 scheduler 都看不到。本切面提供 desktop-local 的跨进程
失效转发，让同一台机器上的本地窗口 Host 与 scheduler 能观察到彼此提交的「这个工作区变过」，同时
保持 4.4 已确定的窄载荷、无状态与不可回放边界。

桥只转发失效，不转发行内容，也不建立第二份领域状态。收到失效的订阅方仍必须重读既有的有界投影。

## 范围

- 只覆盖 **desktop-local**：由 desktop main 拉起的窗口 Host 与 cron scheduler。
- 不覆盖独立 server（`@picode/server`）、独立 CLI、SSH/远程 workspace、手机 replayable 链路。
- 不覆盖不经过 hub 的写入方；这些写入方仍只在各自进程内可见（见「未覆盖的写入方」）。
- 不改公开插件事件目录，也不把 `workspace.todos.changed` / `workspace.automations.changed` 登记为
  已支持事件；观察层接线仍按独立切面验收。

## 信号形状

```ts
type WorkspaceTaskChangeDomain = "todos" | "automations";

interface WorkspaceTaskChangeFrame {
  domain: WorkspaceTaskChangeDomain;
  workspaceKey: string; // workspaceIdentity?.trim() || workspacePath
}
```

- 载荷只有 `domain` 与 `workspaceKey`。没有 revision、行 id、状态、标题、路径、会话、提示词、错误、
  附件、运行台账或工作区 identity 字段。
- `workspaceKey` 必须在 Host 侧规范化：去首尾空白、非空、长度有界。空键不发布，也不投递。
- 领域标签由接线方按事件分区：待办走 `todos`，自动化走 `automations`。一个 hub 只对应一个领域，
  不允许把两个领域混进同一条源。
- 两个领域各建一个 `createWorkspaceTaskChangeHub()`。hub 结构兼容
  `WorkspaceChangeFeed`（`onDidChange(workspaceKey, listener)`），供观察层按事件键订阅。

## 拓扑与事件顺序

```text
TodoRepo / AutomationRepo 提交
        │ emit(workspaceKey)
        ▼
   BridgeHub (domain=todos|automations)
        │ onDidCommit 等价语义（桥的 emit 包装）
        ▼
Host bridge ── workspace-task-change-publish ──▶ main BroadcastHub
                                                     │ 去源转发
                         ┌───────────────────────────┴──────────────────────────┐
                         ▼                                                      ▼
             其他窗口 Host (deliver)                               scheduler (deliver)
                         │                                                      │
                         ▼                                                      ▼
                 hub.emit(workspaceKey)                                 hub.emit(workspaceKey)
                         │                                                      │
                         ▼                                                      ▼
                   本地观察层 / UI                                          本地观察层
```

1. 领域所有者提交成功后才 `emit`；回滚、no-op 与领域拒绝不产生帧。
2. Host 桥把本地 `emit` 转成一条 `workspace-task-change-publish`，只带 `{domain, workspaceKey}`。
3. main 只向**除来源 Host 以外**的已注册 Host 投递 `workspace-task-change-deliver`，并向 scheduler
   投递同形状的私有帧。scheduler 来源的帧只投递给全部 Host，不回给 scheduler。
4. 接收端用 `hub.emit(workspaceKey)` 回灌对应 hub 的本地扇出，但不经过包装后的发布源；
   因此本地订阅者能看到失效，而这次回灌不会产生新的发布帧。
5. 接收端没有注入 hub、域名未知、帧不合法或 Host 已断开时，一律丢弃，不回包、不缓存、不回放。

出站不使用 hub 的 `onDidCommit`：它是按工作区键订阅的，桥无法在不知道全部键的情况下捕获任意键的
提交。接线方包一层 `WorkspaceTaskChangeSource`：`emit` 先写入真实 hub，再按领域发布这一条失效；
`onDidChange` 直接委托 hub。入站用 `hub.emit` 复用同一个本地扇出，但因为入站不经过包装源，且
`deliver` 期间抑制同领域的包装源发布，所以不会把收到的帧再发回桥。

## Host ↔ main 私有帧

两条帧都进 `packages/shared/src/channels.ts` 与 `validation.ts` 的严格判别联合，未知字段整帧无效。

| 方向        | 类型                                                                             | 载荷                     |
| ----------- | -------------------------------------------------------------------------------- | ------------------------ |
| Host → main | `HostResponseTypes.WorkspaceTaskChangePublish` (`workspace-task-change-publish`) | `domain`, `workspaceKey` |
| main → Host | `HostMessageTypes.WorkspaceTaskChangeDeliver` (`workspace-task-change-deliver`)  | `domain`, `workspaceKey` |

- 不复用通用 `Broadcast` 帧：通用广播的 channel/payload 由客户端可见，不能承载 Host 私有失效语义。
- main 的 `BroadcastHub` 只处理已注册 Host 的 publish；来自未注册进程或非法帧直接丢弃。
- Host 断开时 `BroadcastHub.unregister` 只删除进程表项；没有队列、闩锁、重放或待补发状态。

## scheduler ↔ main 私有帧

scheduler 协议是 main 与常驻 utility process 之间的私有通道，沿用
`packages/desktop/src/scheduler/schedulerProtocol.ts`，并同样用严格运行时校验。

| 方向             | 类型                            | 载荷                     |
| ---------------- | ------------------------------- | ------------------------ |
| scheduler → main | `workspace-task-change-publish` | `domain`, `workspaceKey` |
| main → scheduler | `workspace-task-change-deliver` | `domain`, `workspaceKey` |

- scheduler 侧收到 deliver 后回灌已注入 hub 的本地扇出；没有 hub 时丢弃。
- scheduler 侧 publish 只由已注入 hub 的本地提交产生；未注入 hub 时不发送任何帧。
- main 不保存 scheduler 的最后一次失效，scheduler 重启后不补发。

## 注入与依赖

本切面依赖另一个工作流在 `packages/services/src/workspaceTaskChange.ts` 落地的 hub：

```ts
createWorkspaceTaskChangeHub(): WorkspaceTaskChangeHub
// emit(workspaceKey), receive(workspaceKey, holdMs?), onDidCommit(...), onDidChange(...), dispose()
```

以及仓库/服务构造函数的末位可选 hub 参数：

- `TodoRepo(databasePath?, hub?)`
- `AutomationRepo(databasePath?, startupBusyTimeoutMs?, hub?)`
- `AutomationService` 不再自带信号源，`onDidChange` 委托 `AutomationRepo`。

接线点：

- `packages/services/src/node.ts`：接受 Host 注入的两个 hub，或自建（没有跨进程发布）；注入
  `TodoRepo`，并把 automation hub 传给 agent 服务装配。自建的 hub 由服务集合回收。
- `packages/services/src/picode-agent/picodeAgentService.ts`：把注入的 automation hub 传给
  `AutomationRepo`；不新建第二份信号源。
- `packages/desktop/src/host/workspaceTaskChangeBridge.ts`：本地 `emit` 发 publish；收到 deliver
  时回灌对应 hub；Host 释放时 `dispose`，之后 publish/deliver 都是 no-op。
- `packages/desktop/src/main/broadcastHub.ts` / `desktopCronScheduler.ts`：分别承担 Host 间与
  scheduler 的转发。

Hub 尚未落地或未注入时，桥保持 **fail-closed**：不创建替代源、不轮询领域表、不发送空订阅、
不把不可用回答伪装成成功。

## 观察层事件键分区

`createWorkspaceChangeObservation` 已按事件键区分 `workspace.changed`、
`workspace.todos.changed` 与 `workspace.automations.changed`。接线时：

- `feeds()` 只在对应 hub 存在时返回该事件；缺少 automation hub 时
  `workspace.automations.changed` 仍回答 `unavailable`，不退化去轮询 `automations` 表。
- 两个 hub 不共享实例：一个领域的提交不会投递给另一个领域的订阅。
- 文件 watcher 事件与领域提交事件仍各占一个订阅槽，互不冒充。
- 单帧处理失败只释放该事件的订阅槽。同一连接上的其他事件继续观察，连接关闭时统一释放。

## 未覆盖的写入方

- **独立 server / 独立 CLI**：不经过 desktop main 的 Host/scheduler 私有帧，本桥不覆盖。
- **scheduler 直接写 `AutomationRepo` 的运行台账**：只有 scheduler 自己注入 hub 时才可能产生
  publish；本切面没有为 scheduler 创建 hub 时保持静默，不能据此宣告运行状态订阅已可用。
- **未经过注入 hub 的其它 `TodoRepo` / `AutomationRepo` 实例**（例如未被本桥装配的独立进程）仍只在
  实例内可见。
- **手机 `web-remote-replayable` 链路**：仍需要快照 + 缺口修复，本桥不提供回放或水位。

## 验收

- 共享帧校验：合法 `{domain, workspaceKey}` 通过；空键、未知 domain、额外字段整帧拒绝。
- main 转发：来源 Host 不收到回声；其他 Host 各收到一次；scheduler sink 收到一次。
- scheduler 转发：合法 publish 转给全部 Host，不回 scheduler；非法帧与断开 Host 不产生投递。
- Host 桥：本地 emit 只发一条 publish；收到的 deliver 只回灌对应 hub，不再 publish；释放后
  不再发送或接收，也没有补发。
- 注入：两个 hub 分别为 todos/automations；缺少 hub 时不发布、不接收、不建立观察订阅。

```bash
node_modules/.bin/vitest run \
  packages/shared/src/workspace-task-change.test.ts \
  packages/services/src/workspaceTaskChangeBridge.test.ts \
  packages/services/src/workspaceTaskChangeObservation.test.ts \
  packages/desktop/src/host/workspaceTaskChangeBridge.test.ts \
  packages/desktop/src/main/broadcastHub.test.ts \
  packages/desktop/src/main/desktopCronScheduler.workspaceTaskChange.test.ts

pnpm typecheck
pnpm lint
pnpm architecture:check --changed
```
