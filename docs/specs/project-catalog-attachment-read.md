# 项目目录的附件只读面

## 目的

窗口 Host 的共享项目目录（成员、别名、目录顺序）只有一个所有者：`mountProjectCatalog` 在
`desktop-local` 服务集合里装配的实例（`packages/services/src/project-catalog`）。桌面窗口与配对手机
都是这个 Host 的受信附件，因此它们读到的必须是**同一份**已提交快照与领域事件，而不是各自复制的目录。

本切片只交付这一条读通路：`ServiceChannels.ProjectCatalog` 上的 `getSnapshot` 与 `onChanged`。
登记、别名、排序、移除等写入口不在只读频道上；受信应用附件另走[动作通道](project-catalog-attachment-actions.md)，插件端口不能使用它。

对应 OpenSpec `add-native-plugin-platform` 的 3.1 中「独立的持久项目目录由窗口 Host 管理，配对手机复用该目录」一段。桌面本机的根连接与 `/mobile` 配对连接显式启用客户端只读代理，与应用设置的可用性无关。其他连接不探测频道。项目侧栏仅用 `workspaceIdentity?.trim() || workspacePath` 匹配已打开项目的目录别名，不改变标签的成员、顺序或焦点。写动作及插件能力投影仍属后续切片。

## 所有者与投递

```text
窗口 Host（desktop-local 集合）
  └─ mountProjectCatalog -> 单写入队列 + v2/project-catalog.json（跨进程文件锁）
        └─ managedProjectCatalogs: WeakMap<ServiceCollection, 所有者>
              │
              ├─ 桌面窗口附件（scope=local, clientMode=desktop-continuous）
              └─ 配对手机附件（scope=local, clientMode=web-remote-replayable）
                      │  同一集合 -> getManagedProjectCatalog(services) 命中
                      ▼
              exposeProjectCatalogReadChannel(server, owner)   每个端口一个 facade
                      │  { getSnapshot, onChanged } —— 不复制、不缓存、不自己订阅
                      ▼
              ChannelServer（channel = ServiceChannels.ProjectCatalog）
                      ├─ getSnapshot() -> owner.getSnapshot()
                      └─ onChanged 事件  -> owner.onChanged
```

| 端口成员       | 语义                                     | 所有者                    |
| -------------- | ---------------------------------------- | ------------------------- |
| `getSnapshot`  | 读已提交快照（`revision` + `members`）   | 项目目录 app 层单写入队列 |
| `onChanged`    | 提交落盘后广播、带递增 `revision` 的事件 | 同上                      |
| （不在这一面） | 登记、别名、排序、移除、解析打开目标     | 只在 Host 内部装配        |

- 所有者判定只有一处：`getManagedProjectCatalog(services)`。它只在
  `shouldMountProjectCatalog(serviceAuthorityMode)` 为真（`desktop-local`）时被登记，
  其他入口没有第二条目录。
- remote scope 附件不在窗口集合里：SSH 工作区走 `createSshLocalConnectionHandle` 的
  `activeServices.fork()`（只替换文件与系统服务），WSL / Docker 走
  `createRemoteWorkspaceServiceCollection` 的独立集合。fork 与独立集合都是新的集合身份，
  `managedProjectCatalogs` 里没有登记，`getManagedProjectCatalog(services)` 返回 undefined。
- 本机（local scope）附件端口是窗口级的：`windowHostAttachmentRegistry.resolveScope` 对
  `kind: "local"` 始终返回同一个 `activeServices`，不按项目或工作区另建集合。桌面窗口与配对手机
  共用该集合，因此读到同一份目录。
- 独立 Web/standalone Host（`standalone-server`）与 `desktop-attached-remote` 不挂载目录。
  以上没有目录的端口都不注册该频道，调用方得到 unknown channel，不会回退到别的窗口目录。
- 频道内容是 `ProjectCatalogMember`（含 `workspacePath` / `workspaceIdentity`），只发给受信附件：
  桌面窗口与配对手机本来就有该工作区的读写能力，不构成新的路径暴露。插件侧不走这条频道，
  将来也只能读 Host 解析后的导航目标（`ProjectCatalogNavigationTarget`）。

## revision 真实性

- 快照与事件的 `revision` 都来自所有者，附件侧不按端口各自编号，也不做本地 +1。
- 事件在快照落盘之后广播，因此收到 `revision = N` 时再 `getSnapshot()` 至少能看到 N 的内容。
- 重复命令（同身份登记、同值别名、同位置排序）不产生新版本、不广播，附件读到的是同一 revision。
- 每个窗口 Host 各持一个实例并共享同一份文件（跨进程文件锁合并提交）。另一个窗口 Host 的提交会让
  本实例的 revision 跳跃；跳跃按断档处理——重取快照，不把两次事件之间的增量拼成目录
  （与 `packages/services/src/project-catalog/CONTRACT.md` 的「跨 Host 边界」一致）。

## 附件消费顺序

```text
订阅 onChanged → 一次 getSnapshot（基线） → 只按事件推进
                      └─ 读盘期间只记录最高已见 revision；基线落后则重读
                                                revision 断档 → 重取快照
```

- 每条附件先登记监听再读取基线，靠每条 RPC 连接的 FIFO 保证服务端先建立监听；先读再订阅会漏掉两步之间的提交，且如果之后没有提交，永远看不到断档。
- 取快照期间只记录最高已见 revision，不积压事件；读回的快照不覆盖任何更高版本。需要补读时最多并行一次，连接换代后旧附件的完成结果一律丢弃。
- `revision` 连续（快照 N → 事件 N+1）才应用增量；跳跃或增量不符合当前快照时重取。补读失败后丢弃旧基线，下一条新事件触发重新读取。迟到与重复版本忽略，不轮询、不往所有者写回。
- 当前 `getSnapshot()` 会进入所有者单写入队列，并在跨进程文件锁内读盘；轮询会和写提交争同一把锁，
  没有新提交时也只会读到旧 revision。

## 监听释放

- facade 不建立自己的订阅，也不缓存事件：`onChanged` 就是所有者的 `Event`。
- facade 使用显式允许清单：`call` 只接受 `getSnapshot`，`listen` 只接受 `onChanged`。不经过
  `ProxyChannel.fromService` 的按属性名自动放行，避免把事件函数当方法调用（`call("onChanged")`）
  或把所有者上的 `dispose` 顺带暴露给附件端口。
- 真正的所有者监听由 RPC 层按端口建立与释放：第一个客户端监听者 -> `EventListen`（此时才订阅所有者）；
  最后一个监听移除 -> `EventDispose`；端口关闭 -> `ChannelServer.dispose()` 逐个释放活动请求。
  两条路径都会把所有者监听表恢复。
- 断开一条附件不影响另一条；两条都断开后所有者没有残留监听，也没有常驻定时器或轮询。
- facade 每个端口一个实例、随端口回收；不做跨端口共享缓存，避免旧端口把快照带进新连接。

## 不属于这条面

- 写动作（登记、别名、排序、移除）、`dispose` 与事件名都不能从附件端口触达：非法命令或事件在
  频道层直接拒绝，且不改变所有者监听表。
- 插件能力 `projects.read` 为 `scope: workspace`、`supported: true`（装配见
  [项目目录的插件只读面](project-catalog-plugin-read.md)）；本切片不把这条频道接到插件端口或隔离页面上。
- 配对引导的工作区目录（`syncWindowWorkspaceCatalog` -> `/api/mobile-remote/workspaces`）只用于配对时
  选择工作区，不是项目目录来源，也不因为这条读通路改成持续同步。
- 客户端标签开合、标签顺序与焦点仍属各端 `tabStore`；目录变更不同步布局，不强关其他客户端标签。
- 不修改 agent / web / mobile 重连链路：手机重连只重建传输，再按本频道重读快照。

## 验收

- 两条附件（桌面窗口、配对手机形态）读到同一 revision 与同一批成员；一次提交后各自收到同一个
  revision 的事件，之后 `getSnapshot()` 与事件一致。
- 断开一条附件后，另一条仍收到后续事件；两条都断开后所有者监听表回到基线。
- remote scope 附件、standalone Web Host 与 SSH 工作区没有该频道，调用失败而不回退。
- 端口只接受 `getSnapshot` 调用和 `onChanged` 事件；`call("onChanged")`、`dispose` 与其他写方法
  都被拒绝，且所有者监听表不变。
- 附件按「先订阅 + 读基线 + 事件推进」消费；漏掉最后一次提交的竞态、读盘中遇到较新事件、revision 断档和换代时的迟到快照均有测试，不轮询。

复现命令（仓库根目录）：

```bash
node_modules/.bin/vitest run packages/services/src/project-catalog/attachmentRead.test.ts
node_modules/.bin/vitest run packages/services/src/project-catalog
node_modules/.bin/tsc -b packages/services
node_modules/.bin/oxlint packages/services/src/project-catalog packages/desktop/src/host/index.ts
```

真实 Electron 窗口与配对手机属于实机场景，单元测试只覆盖所有者、端口 facade 与监听释放，
不作为实机证据。
