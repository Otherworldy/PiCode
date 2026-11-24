# project-catalog

窗口 Host 持有的共享项目目录：成员、别名、目录顺序。移动端配对后复用同一份目录。客户端标签的开合、标签顺序和焦点不属于这个模块，也不会随目录变更被同步或关闭。

## 身份

- 归属键是 `workspaceIdentity?.trim() || workspacePath`（复用 `@picode/shared` 的 `resolveWorkspaceKey`），用于去重、绑定、缓存与授权。
- `workspacePath` 只用于路径操作与展示，原样保留。
- 同路径不同身份是两条成员。登记、别名、排序、移除都只按成员 `id` 命中，不按路径批量匹配。
- 别名只属于成员，不改变路径、身份或 `workspaceKey`。

## 状态与所有者

| 状态                             | 所有者                                                      |
| -------------------------------- | ----------------------------------------------------------- |
| 成员、别名、目录顺序、目录版本号 | 本模块 app 层（`createProjectCatalogService`）单写入队列    |
| 目录快照持久化                   | 注入的 `ProjectCatalogStore` 端口，仅由 app 层写            |
| 首次初始化来源                   | 既有工作区恢复记录 `AppSettings.lastWorkspaceSession`，只读 |
| 标签开合、标签顺序、焦点         | 各端 `tabStore`，本模块不读不写                             |
| 工作区文件、会话历史             | 各自领域服务，本模块不触碰                                  |

初始化来源是既有恢复记录，不是 MRU（`recentProjects`），也不是持续回写来源：只在 `ProjectCatalogStore` 没有记录时读一次。落盘过空目录（用户把成员全部移除）之后，重启不会用恢复记录重新填满。

## 写入时序

```text
client 动作 --> 单写入队列 --> 读取最新落盘记录 --> 快照落盘 --> 替换内存状态 --> 广播带递增 revision 的领域事件
                                     └── 落盘失败：不替换、不广播、revision 不变
```

- 一次命令只落盘一次快照，事件在落盘之后广播，`revision` 严格递增，因此订阅者看到的顺序就是提交顺序。
- 提交前读取最新落盘记录（与 `settingService.update` 的合并纪律一致），另一个窗口 Host 已提交的成员不会被本实例的旧快照整块覆盖。
- 读快照先等在途写入完成，再以最新落盘记录返回，调用方不会读到已提交之前的目录。
- 重复命令（同身份登记、同值别名、同位置排序）不产生新版本，也不广播。
- 同一目录的所有窗口 Host 附件共用这一个实例；不另建第二份可接受队列或缓存。

## 跨 Host 边界

本切片只保证单个 Host 实例内的事件顺序与跨进程落盘合并。多个窗口 Host 各持一个实例时，各自的 `revision` 会交替递增，订阅者可能看到版本跳跃，因此挂载方必须把「版本跳跃」当作断档并重取快照（与 `web-remote-replayable` 的断档处理相同），不能把增量页拼接成一份目录。跨窗口的实时广播与桌面/手机投递方式由挂载方决定，本模块不另建事件总线。

## 附件只读面

`ServiceChannels.ProjectCatalog` 上对外只有一份只读投影（`IProjectCatalogReadService`：`getSnapshot` 与 `onChanged`），
由窗口 Host 用 `exposeProjectCatalogReadChannel(server, getManagedProjectCatalog(services))` 挂到每条受信附件端口：

| 端口                                                     | 是否注册该频道 | 依据                                                        |
| -------------------------------------------------------- | -------------- | ----------------------------------------------------------- |
| 桌面窗口附件 / 配对手机附件（local scope，同一窗口集合） | 是             | 集合里登记了目录所有者；端口不按项目拆分                    |
| SSH 工作区的 fork 集合                                   | 否             | `createSshLocalConnectionHandle` 的 `activeServices.fork()` |
| WSL / Docker 远端工作区的 scoped 集合                    | 否             | `createRemoteWorkspaceServiceCollection`                    |
| 独立 Web / standalone Host、`desktop-attached-remote`    | 否             | `shouldMountProjectCatalog` 不挂载                          |

- 本机（local scope）附件端口是窗口级的：`resolveScope` 对 `kind: "local"` 始终返回同一个
  `activeServices`，不按项目或工作区另建集合；SSH 的 `fork()` 与 WSL / Docker 的独立集合都是新的
  集合身份，`getManagedProjectCatalog` 在那里没有登记，因此不注册频道。
- 只读面直接转发唯一所有者的快照与 `Event`：不复制、不缓存、不按端口重新编号 `revision`，也不自己订阅。
  监听由 RPC 层按端口建立与释放（最后一个监听移除或端口关闭即释放），断开一条附件不影响另一条。
- 频道使用显式允许清单：`call` 只放行 `getSnapshot`，`listen` 只放行 `onChanged`，不按属性名自动放行。
  事件函数不能被当方法调用，`dispose` 与写动作也不在端口上；非法命令或事件在频道层拒绝，且不改变
  所有者监听表。
- 附件按「一次 `getSnapshot` 基线 + `onChanged` 推进 + revision 断档重取」消费，不轮询。当前
  `getSnapshot` 会进入所有者单写入队列并在跨进程文件锁内读盘，轮询会与提交争锁。
- 登记、别名、排序、移除与 `resolveOpenTarget` 经独立的 `ServiceChannels.ProjectCatalogActions` 转发到同一所有者，不进只读频道或插件端口。详见 `docs/specs/project-catalog-attachment-actions.md`。
- 本模块不判定谁有权调用：所有者是否存在就是唯一的可用性依据，授权投影由挂载方决定（详见
  `docs/specs/project-catalog-attachment-read.md`）。

## 登记来源

`registerMember` 的入参是挂载方已经用宿主选择器或已授权引用校验过的目标（`kind`、`workspacePath`、`workspaceIdentity`）。本模块不开文件选择器、不解析远程目标、不做授权判定，只负责目录成员与顺序。

## 移除

移除只改目录：不删除工作区目录或会话历史，不强关其他客户端已打开的标签，也不发标签或焦点事件。确认与影响说明由挂载的宿主组件在调用前完成；本服务只接受用户已确认的成员 `id`，并返回 `effect: "directory-only"`。

## 打开

`resolveOpenTarget` 只把成员解析成寻址信息（`kind`、`workspacePath`、`workspaceIdentity`、`workspaceKey`）。开标签、激活标签和切换焦点由发起端自己在本地完成，服务端不记录任何客户端布局，也不广播打开动作。
