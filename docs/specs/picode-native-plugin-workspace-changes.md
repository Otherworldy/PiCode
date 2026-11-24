# 原生插件有界工作区变更监听

## 目的

OpenSpec `add-native-plugin-platform` 的 4.3 要求「接入有界文件、Git 读取及监听」。文件读取与 Git
读取切面已各自交付私有帧；本条交付**变更监听**的宿主侧：把既有 `IFileWatcherService` 的工作区级
事件投影成一个**有界、合并的失效事件**，经私有 stdio 帧交给已授权的 stdio 客户端。

监听只回答「这个工作区变过」，不是文件内容通道：

- 事件里没有路径、没有文件名、没有文件内容，也没有工作区 `workspacePath` / `workspaceKey`；
- 一次订阅在每个窗口最多交付一次失效，多次改动合并进同一次交付；
- 插件拿到失效后自行重读有界视图（`nativePlugin/readWorkspaceFiles` /
  `nativePlugin/readWorkspaceGit`），读取上限与路径校验不变。

实现文件：

| 文件                                                                 | 职责                                                                 |
| -------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `packages/shared/src/plugin-workspace-changes.ts`                    | 帧契约：方法名、上限、`subscribe`/`next`/`release` 参数与结果 schema |
| `packages/services/src/fileWatcher/workspaceChangeObservation.ts`    | 投影：每个授权实例一份递归 watcher、单槽失效闩锁、序号与释放         |
| `packages/services/src/project-catalog/adapters/windowChangeFeed.ts` | 窗口项目目录所有者的 `onChanged` → 观察层的提交源（不缓存）          |
| `packages/services/src/picode-agent/nativePluginWorkspaceChanges.ts` | Host 侧应答与帧→投影适配（工作区比对、授权复核、一次性应答）         |
| `packages/services/src/node.ts`                                      | 装配注入：桌面本地窗口 Host 复用同一个 `IFileWatcherService` 实例    |

## 帧契约

| 项   | 值                                                                                                                                    |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 方法 | `nativePlugin/workspaceChanges`（`zcodeProtocolMethods.nativePluginWorkspaceChanges`）                                                |
| 方向 | CLI → 窗口 Host（Host 应答），只走已连接的受信 stdio client                                                                           |
| 参数 | `{ step: "subscribe", workspace }` / `{ step: "next", workspace, subscriptionId }` / `{ step: "release", workspace, subscriptionId }` |
| 结果 | `subscribed` / `changed` / `idle` / `released` / `unavailable`                                                                        |

```ts
type Params =
  | { step: "subscribe"; workspace: { workspacePath: string; workspaceIdentity?: string } }
  | { step: "next"; workspace: Workspace; subscriptionId: string }
  | { step: "release"; workspace: Workspace; subscriptionId: string };

type Result =
  | { status: "subscribed"; subscriptionId: string }
  | { status: "changed"; revision: number }
  | { status: "idle" }
  | { status: "released" }
  | { status: "unavailable" };
```

- **停等接收（parked receive）**：`next` 是一个被 Host 挂起的请求——有未交付的失效就立刻回答
  `changed`，否则最多等到 `NATIVE_PLUGIN_WORKSPACE_CHANGES_LIMITS.holdMs`（20 秒）回答 `idle`。
  调用方收到 `idle` 就再发一次 `next`；这个上限让私有请求不会无限期占着一个在途请求，也不需要
  事件流。
- `revision` 是**该订阅**的失效序号：每次观察到的失效（已被 watcher 防抖合并的一批改动）前进一格，
  交付的是最新一格。跳号表示中间那些失效已经被合并进这一次交付，不代表丢事件。
- 一次订阅同时只允许一个在途 `next`：重复 `next` 不排队、不改动已在等待的那一次，直接回答
  `unavailable`。`release` 不受此限，它可以打断在途 `next`。
- 每个 `step` 都带 `workspace`，只用于与 Host 已连接客户端的工作区比对；目标始终取 Host 侧的托管
  工作区。帧是 `strictObject`：多写 `workspaceKey`、`remoteSessionId`、`pluginId` 等字段整帧无效。
- 该方法不注册为 RPC / MessagePort channel：渲染器与插件页面拿不到这个入口。

## 事件语义

```text
工作区文件改动（fs.watch，递归，跳过 node_modules）
  → IFileWatcherService 150ms 防抖 + 路径过滤
  → 投影：丢掉 changedPath，只保留一次失效
        ├─ 有停等的 next：立刻回答 changed(revision)
        └─ 没有停等：写单槽闩锁（覆盖上一次，= 合并）
  → 下一次 next 取走闩锁里的 revision（不会重复交付同一格）
```

- **合并**：闩锁只有一格。停等期间到达的任何改动都只有第一格能立刻回答，其余覆盖闩锁，所以一批
  改动（`git checkout`、批量保存）不会放大成 N 次交付。
- **无路径**：投影不看 `FileWatchEvent.changedPath`，帧里也没有承载它的字段；插件无法据此推断
  改了哪个文件，只能自己重读。
- **单向失效**：不发快照、不发水位，也不保证「最后一次改动之后一定还有一次交付」——插件收到
  `changed` 就重读，读到的内容是那一刻的事实。
- 递归监听沿用工作区级口径只跳过 `node_modules`（与 `useGitAutoRefresh` 同一份忽略列表）；`.git`
  不跳过，因此分支切换与提交仍会产生失效。

## 授权与所有权

```text
桌面本地窗口 Host（desktop-local）
  → 同一个 IFileWatcherService 实例（Host 注册链持有的那一个）
  → 私有帧 nativePlugin/workspaceChanges
       ├─ 帧校验：strictObject + step 判别
       ├─ 托管比对：该 client 仍是本工作区当下的 active client 且未释放
       │    └─ 帧里的 identity 与 path 必须与托管工作区的 identity 与 path 都一致
       ├─ 订阅：每个授权实例（client 附件对象）一份递归 watcher（幂等）
       └─ 交付前复核：停等结束、回答 changed 之前再跑一次托管比对
```

- 只服务**本地**工作区：`transportKind` 必须是 `stdio`，非空 `remoteSessionId` 或远程 identity
  一律 `unavailable`。远程 Agent 的文件事实不在窗口 Host 上，`desktop-attached-remote` 不注入端口。
- 订阅按授权实例持有：一份 `instance → subscription` 表，键是受信 stdio client（一个 client =
  一次附件/代次）。重复 `subscribe` 幂等返回同一个 `subscriptionId`；同一实例换了工作区则先释放
  旧订阅再建新的，旧订阅的序号不再延续。
- `subscriptionId` 由 Host 签发，只是本 Host 内的一个递增编号（形如 `wc-3`），不含路径、工作区 key
  或客户端信息，也不可跨实例使用。另一个实例签发的编号在本实例里就是「未知编号」：`next` /
  `release` 按 `released` 结算，不重建、不报错，也不泄露该编号是否存在。
- 撤权、断开或换代后，迟到的失效不交付：停等结束后的复核失败就按 `unavailable` 回答，并释放该
  实例的订阅（watcher 与闩锁一并回收），不做「先交付再收尾」。
- 没有跨客户端共享：同路径不同 identity 是两份订阅，同路径同 identity 的两个 client 也是两份，
  任何一份都收不到另一份的事件。

## 取消与释放

| 触发                            | 行为                                                                                                   |
| ------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `step: "release"`               | 回答 `released`；关闭 watcher、清空闩锁、结束在途 `next`（同样 `released`）                            |
| 同一订阅的第二个 `next`         | 回答 `unavailable`，不改动在途的那一次，也不结束订阅                                                   |
| 停等超过 hold 窗口              | 回答 `idle`，订阅仍然有效                                                                              |
| 订阅结束后的 `next` / `release` | `released`（幂等，不报错、不重建）                                                                     |
| 未知或别的实例的编号            | `released`（本实例没有这份订阅；不重建、不泄露编号是否存在）                                           |
| stdio client 关闭               | `wireClient` 的 disposables 显式释放该实例的订阅；在途 `next` 以 `released` 结束（应答多半已发不出去） |
| 帧不合法 / 非受信 client / 远端 | `unavailable`，不创建订阅、不打开 watcher                                                              |

- 释放是幂等的：重复 `release`、断开后再 `release`、释放后 `next` 都不会重建 watcher，也不会出现
  两份订阅。
- 宿主退出时 `IFileWatcherService.disposeAll()` 关闭全部 `fs.watch` 句柄；投影的闩锁与序号随订阅
  释放一起丢弃，不写入任何持久状态。
- 工作区根被删除或重命名时，底层 watcher 按既有语义发出最后一次事件并自行清理：插件会收到一次
  `changed`，之后该订阅不再有事件。需要恢复的调用方自行 `release` 后重新 `subscribe`；Host 不会
  用轮询假装监听仍在。

## 不在这个切面

- **不定义**公开能力 ID，也不改安装预览、i18n 文案或目录 `available`：CLI 侧的 `hostRead` 接线与
  能力授权结算属于 bootstrap/runner 切面。runner 侧的交付帧与租约见
  [原生 runner 工作区变更通知帧](picode-native-plugin-runner-workspace-changes-events.md)。
- **不新增**事件 ID 之外的数据面：没有路径订阅、通配、轮询、内容摘要、未读集合或跨工作区广播。
- **不发布**服务端事件流或 replayable 语义：本条是请求/应答帧上的停等接收，桌面 continuous 与手机
  replayable 的既有点对点投影不变。
- **不改** `IFileWatcherService` 契约、`fileService`、Git 读取与既有 UI 监听行为。
- 不改 `tasks.md` 勾选状态。

## CLI 订阅所有权

同一个工作区的 Electron 与配对 Web 区块分别持有自己的监听租约。CLI 按「事件 + 工作区身份键」
共享一条私有订阅，每份订阅同时只保留一个停等请求。

```text
文件系统 → 窗口 Host 的单槽失效 ─┐
待办领域提交 → Host hub ──────────┤
自动化领域提交 → Host hub ────────┼─→ CLI 订阅（一个事件 × 一个身份键一份）
项目目录提交 → 目录所有者 onChanged ─┘        ├─ Electron 区块租约 → runner
                                           └─ 配对 Web 区块租约 → runner
```

- **按事件键隔离**：订阅表的键是「事件 + 工作区身份键」，身份键仍是
  `workspaceIdentity?.trim() || workspacePath`。`workspace.changed`、`workspace.todos.changed`、
  `workspace.automations.changed` 与 `projects.changed` 各一份订阅、各自一个在途 `next` 与各自的序号：
  一个事件的失效不会投递给另一个事件的接收端，两份订阅也不共享编号或序号。
- **只做已接线的事件**：CLI 只为接线的槽位保留对应事件（见
  [待办与自动化事件接线](picode-native-plugin-task-services.md#cli-runner-接线)）；Host 对没有提交源
  的事件回答 `unavailable`，CLI 不会退化成轮询领域表，也不建立空订阅。
- **只按规范身份键归组**：订阅表的键只含事件与身份键，不把路径拼进键里。同一路径不同身份是
  两份订阅，互不共享。
- **漂移不接入**：身份键相同但 `workspacePath` 或去空白后的 `workspaceIdentity` 不同时，新的租约
  按已关闭结算（`onClosed`）：既不挂到别人的观察上，也不为漂移的工作区另开订阅。Host 侧仍按精确
  路径与身份复核，另一份工作区的事件不会被交付出来。
- **一次只有一个在途 `next`**：观察内部是一个顺序循环，`next` 有回执后才发下一次。交付期间新增
  的租约并入同一份观察，不额外 `subscribe`，也不并发 `next`。
- **每次 `idle`/`changed` 都复核**：`isCurrent` 复核接收端当前的附件、区块实例、对应读取授权与
  runner 租约。失效的接收端在下一次停等回执后就被摘掉并收到 `onClosed`，不必等到下一次失效。
- **结束即显式 closed**：传输失败、Host 结束订阅（`released` / `unavailable`）、序号回退、订阅被
  拒绝、复核失效与 `dispose()` 都让仍在集合里的接收端各收到一次 `onClosed`。CLI 不猜下一代、不
  自动重订阅：调用方必须显式关闭并重开（新的 `retain`）才建立下一代订阅。
- **两侧一起释放**：本地释放只摘掉自己的接收端，最后一个接收端离开时才取消停等并释放 Host 订阅；
  观察自己结束时（失败或订阅结束）同时释放 runner 一侧的租约，两侧都不再假装还订阅着。
- **不挂到正在收尾的观察上**：上一代还在释放时，显式重开建立下一代并等旧订阅清理完成再
  `subscribe`；旧订阅的回执不会交付给重开的区块，关闭区块会立即摘掉自己的接收端。
- **已关闭的 runner 不建接收端**：等待 `watchHostWorkspaceChanges` 期间 runner 被关闭或回收时，
  回执的租约立即释放，不留下收不到事件的接收端。

Git 与文件区块可以声明 `workspace.changed`。第一次接纳已授权的 runner 动作时，Host 为支持变更帧的 runner 建立监听。仅拥有展示授权或只打开区块时不会启动 runner 或监听。Git 区块使用 `workspace.git.read` 绑定，文件区块使用 `workspace.files.read` 绑定。

待办与自动化区块走同一条私有帧，但事件键与读取绑定精确配对（`workspace.todos.changed` ↔
`workspace.todos.read`、`workspace.automations.changed` ↔ `workspace.automations.read`），槽位与
事件一一对应，见 [待办与自动化事件接线](picode-native-plugin-task-services.md#cli-runner-接线)。
两个事件已在 Electron 和配对 Web 验收，目录标为可用。订阅只观察当前窗口 Host 的提交源。

项目目录行区块用同一个帧订阅 `projects.changed`（配对 `projects.read`），提交源是同一个窗口 Host 的
目录所有者 `onChanged`。该代交源不按工作区键过滤：目录是窗口级的，一次提交对每一行都成立，
交付物仍只有一格序号。见 [项目目录的插件变更订阅](project-catalog-plugin-changes.md)。

## 验收

```bash
npx vitest run packages/shared/src/plugin-workspace-changes.test.ts
npx vitest run packages/services/src/fileWatcher/workspaceChangeObservation.test.ts
npx vitest run packages/services/src/picode-agent/nativePluginWorkspaceChanges.test.ts
node_modules/.bin/tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-workspace-changes.test.ts
npx oxlint packages/shared/src/plugin-workspace-changes.ts packages/services/src/fileWatcher packages/services/src/picode-agent/nativePluginWorkspaceChanges.ts
npx tsc -b packages/shared packages/services
(cd apps/picode-cli/packages/bootstrap && ../../../../node_modules/.bin/tsc --noEmit)
```

覆盖项：

- 帧：三种 `step` 精确形状；缺字段、多字段、`workspaceKey` / `remoteSessionId`、空路径、超长或空
  `subscriptionId`、未知 `step` 全部拒绝。结果只接受五种形状；`changed` 的 `revision` 是正整数，
  `subscribed` 必须有 `subscriptionId`，其它状态带任何字段都被拒绝。
- 投影：真实临时工作区改动经过 `IFileWatcherService` 后，`next` 拿到 `changed` 且不带路径；两次
  改动在闩锁里只留一格，第二次 `next` 只交付一次；没有改动时按 hold 窗口回答 `idle`；`release`
  结束在途 `next` 并关闭 watcher；同一实例重复 `subscribe` 复用同一 `subscriptionId`。
- 应答：受信 stdio 主 client + identity/path 全等才订阅；非 stdio、远端工作区、非托管 client、没有
  端口、帧与托管工作区漂移都只回答 `unavailable`，且只回答一次；帧形状错误不打开 watcher。
- 取消与迟到：停等期间释放订阅得到 `released`；停等结束后托管绑定被撤或换代时不交付 `changed`
  （回答 `unavailable` 并释放），也不出现工作区路径或异常文本；断开后不再有该实例的 watcher。
- CLI 订阅：同一个「事件 + 身份键」共享一份订阅并只发一个在途 `next`；同一路径不同身份各一份；
  身份键相同但路径漂移的租约按已关闭结算，不订阅、不打扰既有观察，也收不到别人的序号。
- CLI 事件隔离：同一工作区的 `workspace.todos.changed` 与 `workspace.automations.changed` 是两份
  订阅，各有自己的 `subscribe`/`next`/`release` 与序号；一个事件的交付与释放不影响另一个，帧里的
  `event` 与调用方保留的事件完全相同。
- CLI 收尾：传输失败、Host 结束订阅、序号回退、订阅被拒绝与 `dispose()` 都让每个仍在集合里的
  租约恰好收到一次 `onClosed`，且失败后不会自动重订阅；再次显式 `retain` 才建立下一代。
- CLI 复核：只有 `idle` 时也按 `isCurrent` 摘掉失效的接收端，其余接收端继续停等；最后一个接收端
  离开时才释放 Host 订阅。
