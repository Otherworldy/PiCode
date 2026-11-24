# Host 共享偏好：主题、语言与任务通知

## 目的

主题偏好、界面语言偏好和任务通知偏好由桌面 Host 的设置服务唯一持有并持久化，在桌面窗口与配对手机之间共享。跟随系统的主题与语言由**每台设备按本机系统解析**；浏览器/系统通知权限与通知的实际投递仍属于本机。插件与设置页使用同一提交路径，不存在第二条落盘路径。

本规格对应 OpenSpec `add-native-plugin-platform` 的 4.2。插件的展示、读取和写入授权见[原生插件宿主设置区块](picode-native-plugin-settings-section.md)，独立页和应用级 runner 也能订阅已授权的公开偏好变更。

## 所有者与提交路径

```text
设置页 / 语言入口 / 后续插件动作
        │  只提交白名单键：themePreference | localePreference
        │                    taskNotificationEnabled | taskNotificationSoundEnabled
        ▼
packages/shared 宿主键目录（校验、默认值、生效时机）
        ▼
ISettingService.update(buildHostSharedPreferencesSettingsPatch(...))
        ▼
settingService 写队列 → setting.json 提交（唯一落盘路径）
        ▼
createObservableSettingService：提交后重读，发布权威快照事件（revision 单调 + 初始化标记）
        ▼
Host 装配层 → BroadcastService 频道 settings:host-shared-preferences
        ├── 桌面前台窗口（continuous：直接应用最新快照）
        └── 配对手机（replayable：重连后先读 Host 快照，再按 revision 应用增量）
```

- **唯一所有者**：`packages/services/src/setting/settingService.ts` 负责写队列与文件提交；UI 不直接写 `setting.json`，也不把 localStorage 当作偏好事实来源。
- **唯一提交路径**：`packages/shared/src/host-shared-preferences.ts` 的 `buildHostSharedPreferencesSettingsPatch` 把类型化补丁转成受控的 `AppSettings` 子集；`buildHostSharedPreferencesInitializationPatch` 是同一构造器加初始化标记。任何调用方都拿不到「任意 `AppSettings` 补丁」入口来表示共享偏好。
- **校验归属**：值校验在共享目录（客户端先校验，错误直接反馈）和 Host 服务（`createObservableSettingService.update` 复核白名单键的取值）各执行一次；未知键与越界取值在两侧都拒绝，不会有「本地放过、Host 静默丢弃」。
- **不公开**：凭据、配对信息、通知权限、任意嵌套路径都不在目录内，也不会随共享偏好落盘。

## 键目录与生效时机

| 键 ID                             | `AppSettings` 字段                        | 读写  | 取值                                                       | 生效时机                             | 设备解析 / 投递                 |
| --------------------------------- | ----------------------------------------- | ----- | ---------------------------------------------------------- | ------------------------------------ | ------------------------------- |
| `appearance.theme`                | `themePreference`                         | 读-写 | `light` \| `dark` \| `zai-light` \| `zai-dark` \| `system` | 提交后立即重建界面主题               | `system` 由各端本机系统亮暗解析 |
| `appearance.locale`               | `localePreference`（附带派生的 `locale`） | 读-写 | `system` \| `zh-CN` \| `en-US`                             | 提交后立即重建界面语言与原生菜单     | `system` 由各端本机系统语言解析 |
| `notifications.task.enabled`      | `taskNotificationEnabled`                 | 读-写 | 布尔                                                       | 提交后立即影响后续任务通知           | 投递与系统/浏览器权限留在本机   |
| `notifications.task.soundEnabled` | `taskNotificationSoundEnabled`            | 读-写 | 布尔                                                       | 提交后立即影响后续提示音；依附总开关 | 投递留在本机                    |

- 缺省值沿用现有实现，不新增语义：主题 `zai-dark`、语言 `system`、任务通知与提示音均为 `true`。
- `locale` 是「本机解析后的实际语言」，仍随 `localePreference` 一起写入，供 main 进程菜单等非浏览器上下文使用；它不能单独作为共享偏好键提交。
- 键 ID 与契约版本追加式演进：已发布 ID 语义不兼容时换新 ID，并递增 `HOST_SHARED_PREFERENCES_CONTRACT_VERSION`。

## 初始化（旧设备本地值）

`appSettings.hostSharedPreferencesVersion` 是 Host 侧唯一的初始化标记。

1. 只有**桌面客户端**（具备桌面专用平台端口的 renderer）在读到缺失/低于当前版本的标记时，才把本机旧 localStorage 取值（`zcode-theme`、`zcode-locale-preference`、`zcode-notification-enabled`、`zcode-notification-sound-enabled`）折算成完整种子，连同标记一次性提交。
2. 手机远控与独立 Web 不写种子：它们连到已有 Host 时只读 Host 快照；Host 尚未初始化时保持各自本地缓存，等桌面完成初始化后由权威事件覆盖。Host 的 RPC 服务暴露层只允许本机 `desktop-continuous` 附件请求初始化；其他连接提交含初始化标记的补丁时拒绝整个请求，普通白名单保存仍可用。
3. Host 在现有设置写队列和文件锁内重读最新文件，再决定是否应用种子。初始化前已成功保存的共享偏好按键优先，即使用户保存的是默认值也一样；种子仅补入未保存的键。已保存 `localePreference` 时，种子也不能覆盖配套的 `locale`。若用户保存排在种子之后，则按普通更新覆盖对应键。
4. 初始化前保存的键由设置服务作为私有元数据与值原子持久化，不进入公开设置快照。缺少元数据的旧文件按没有可识别的初始化前保存处理，不把文件中已有的值或 schema 默认值视为新保存。首个种子与初始化标记一同提交，并清除这些临时记录；之后重复种子不改值、不递增 revision。
5. 初始化提交失败不修改本地运行态，只记录日志；下一次启动重试。未提交的种子不消耗初始化标记，也不清除已保存键的记录。运行态应用值与「已保存」是两个状态，不回滚用户当前界面。
6. 独立 Web + Server 部署没有桌面客户端，因此不会写初始化标记：偏好照常读写 Host，但语言偏好在标记缺失期间仍以各端本地值为准，直到某台桌面客户端完成初始化。
7. 标记缺失期间**任何设备都不把公开快照当作偏好事实**：非种子设备（手机远控 / 独立 Web）与种子提交失败的桌面都只保留本机缓存的主题与通知偏好，不把 schema 默认值应用到运行态；桌面完成初始化后到达的权威事件照常按 revision 应用。同一判定覆盖**快照与事件**：初始化前成功保存的普通共享偏好也会发布权威事件，其公开快照里其余键仍是 schema 默认值，因此事件本身携带 Host 初始化标记；未带标记的事件一律不应用到运行态，也不占用 revision（否则初始化事件会被当成旧版本丢弃）。

```text
设置服务（同一队列 + 文件锁）
  保存先提交 → 持久化值与已保存键 → 首次种子补未保存键并标记初始化
  种子先提交 → 持久化种子与标记   → 保存覆盖其提交的键
  重复种子   → 已有初始化标记     → 不写盘
```

## 事件顺序与重连

- `revision` 随偏好写入同一文件，由写入事务在锁内递增，读取快照和广播使用同一序列。客户端丢弃迟到/重复版本；同值应用是幂等的，不写回 Host。
- 事件载荷包含完整快照、变更键与 Host 初始化标记（`initialized`，与快照里的 `hostSharedPreferencesVersion` 同一判定，由设置服务在发布时读取）。客户端只应用带标记的事件；初始化标记缺失期间的事件不改变运行态，也不推进已应用版本。重连时先订阅、再 `get()` 取快照；按版本应用较新的完整状态。旧 Host 返回无版本快照时，已接收的权威事件优先。断线期间丢失的中间值不需要重放。
- 应用路径（`applyHostSharedPreferences`）只更新运行态与 localStorage 缓存，**不**调用提交路径；提交路径只由用户意图触发。这两条路径分开是「无回环」的依据。
- 桌面多窗口之间原有的 `state:theme` 客户端广播保留，仅作为同值镜像；跨窗口/跨 Host 的权威收敛仍由 Host 事件完成（BroadcastService 经 Main 中转到其他窗口）。

### 配对手机传输重连（`/mobile`）

配对手机断线后，`packages/web/src/mobileRemoteReconnect.ts` 用既有配对凭据（`zcode_mobile_pair` HttpOnly cookie，30 天）重新连 `GET /ws`。桌面配对端向**同一窗口 Host** 提交一条新的 `web-remote-replayable` 附件并建立 RPC 桥。提交与本地桥接成功后，Main 在同一个同步步骤中用 `4409` 关闭并摘除旧连接，再把新连接设为当前连接；这一步不等待 Host 确认。如果提交或本地桥接失败，旧连接保持不变，新 socket 以 `1011` 关闭。重连不重启任务、不重建会话、不重放输入；客户端替换 `IServiceAccessor`，再由新附件读取偏好快照并重新订阅。

```text
/mobile 页面
  └─ mobileRemoteReconnect（唯一所有者：当前附件 + generation + 重试计划）
       ├─ connect() → /ws（cookie 配对凭据）→ 同一窗口 Host，web-remote-replayable
       └─ onAttach(services) → MobileRemoteApp 替换 services 引用
              ├─ ServiceProvider / Root：同位置更新，tab、草稿等客户端 UI 状态保持
              ├─ HostSharedPreferencesSync：先订阅、再 get() 读快照，按 revision 收敛
              └─ IntlProvider：同一频道重读语言偏好
```

- **generation 守卫**：每次连接尝试持有独立 generation。旧 socket 迟到的 close 既不能触发重试，也不能释放或替换当前附件，也不能因为它带着接管码而把当前附件判成终态；换代后才返回的连接结果直接 `dispose` 丢弃，避免它占着 Host 附件。
- **只在 socket 关闭后重试**：没有心跳或定时探活，连接打开期间控制器不做任何后台检测；只有当前附件自己的 `close` 事件（以及连接尝试本身的失败）才进入重试，旧 socket 迟到的 close 不触发。
- **有界重试（按每次断线计）**：`MOBILE_REMOTE_RETRY_DELAYS_MS = [500, 1000, 2000, 4000, 8000]` 是单次断线的重试预算，成功挂载新附件后计数清零，因此长时间会话里反复断线不会因累计次数进入终态；单次断线内预算耗尽即进入终态并提示重新加载。
- **只留最新一条附件**：同一口令同一时刻只有最新一条 WebSocket 挂在 Host 上，所有权在 Main 的 `createMobileRemotePairingController`。接管码 `4409` 只由 `@picode/shared` 的 `MOBILE_REMOTE_SUPERSEDED_CLOSE_CODE` 声明一次，桌面配对端与手机页面都从这里取值。被替换的旧设备进入 `superseded` 终态并提示重新扫码，**不重试也不探测配对**：普通关闭会让两台重连中的设备互相顶替直到重试预算耗尽。普通网络中断仍按下面的重试计划重连同一窗口 Host。
- **先建后换（同步交接）**：Main 在同一个同步步骤中提交新附件、建立桥、关闭旧链接并更新 `session.phone`。同一配对在 Main 只有一个当前链接；Host 的登记与摘除由消息驱动，不提供原子交接保证。准备失败不改变旧链接；旧 socket 迟到的 close 因 generation 不匹配不再摘第二次。
- **建立失败只回收本端确切资源**：失败路径只处理本端所有权明确的资源——关闭刚创建的端口（本地 `port1` / `attachRemote` 返回的 port），并且只对**已经交付给该窗口 Host** 的附件按刚生成的 `attachmentId` 发一次 `DetachServicePort`。`attachRemote` 抛错时没有任何附件交付，因此不发摘除。不猜测远端会话内部状态，也不在失败路径上关闭或摘除旧附件。
- **接管码先于任何可能关闭 socket 的调用**：交接时先 `ws.close(4409)`，再 `bridge.dispose()`、`detachAttachment()`；反序只能发出无码关闭（`1005`），对端会当成网络抖动继续重连。这条顺序只在**交接之后**执行，准备阶段失败不进入交接，因此旧 socket 不会被发出接管码。
- **终态判定**：关闭码命中 `MOBILE_REMOTE_TERMINAL_CLOSE_CODES`（`1008` / `4401` / `4403` / `4404` / `4409`）立即终态，其中 `4409` 记为 `superseded`、其余记为 `pairing-ended`；其余关闭先用既有 `GET /api/mobile-remote/workspaces` 探测配对，`401` 视为配对已结束（口令失效在桌面侧是 upgrade 前 `socket.destroy()`，浏览器只看得到 `1006`，不能只靠关闭码）。
- **无重放**：控制器没有任何 send/write 入口，重连不会重发 RPC、写操作或未提交输入；Host 侧状态只被重读。用户在断线期间的操作仍按各端本机语义处理。
- **store 绑定**：`StoreProvider` 的 store 实例不变，Host 共享偏好提交每次读取当前附件的 `settingService`，广播订阅通过可换目标的代理跟随当前 `broadcastService`（`packages/ui/src/store/storeServiceBinding.ts`），因此换 accessor 后不会继续写已断开的旧附件，也不会丢跨窗口镜像。
- **取消**：`pagehide` 与组件卸载都会 `dispose()`：取消待执行重试、释放当前附件，且不再上报。
- **范围**：只覆盖 `/mobile` 配对传输。独立 Web（`/ws` 普通模式）与桌面 renderer 连接生命周期不变；`packages/client` 只新增一条可释放的连接句柄（`connectViaWebSocketConnection`），两者共用同一条关闭处理：socket 终结时挂起 RPC 立刻 fail-closed，而不是永久挂起。
- **建立阶段失败不悬挂**：`open` 回调里建立协议/客户端（或 `onOpenSocket` 的接管逻辑）抛错时，连接函数关闭 socket、释放已建的协议与客户端并 `reject`，不会留下永不 settle 的 promise，也不占用后续重试。

回归用例（仓库根目录）：

```bash
(cd packages/web && ../../node_modules/.bin/vitest run src/mobileRemoteReconnect.test.ts)
(cd packages/client && ../../node_modules/.bin/vitest run src/websocket.test.ts)
(cd packages/ui && ../../node_modules/.bin/vitest run src/store/storeServiceBinding.test.ts src/store/hostSharedPreferences.test.ts)
# 桌面配对端：替换时发出 4409、新附件落在同一 Host、旧附件只摘一次；
# 新链路建立失败时旧 socket 仍打开且仍是当前附件、新附件按本端 id 只摘一次
pnpm exec vitest run --exclude '**/.worktrees/**' packages/desktop/src/main/mobileRemotePairing.test.ts
node_modules/.bin/tsc -b packages/client packages/ui packages/web
```

## 失败语义

| 情况                                  | 行为                                                     |
| ------------------------------------- | -------------------------------------------------------- |
| 未知键                                | 提交前抛出 `unknown-key`，不进入写队列                   |
| 取值非法                              | 提交前抛出 `invalid-value`；Host 复核同样拒绝            |
| 空补丁                                | 抛出 `empty-patch`，不产生事件                           |
| 落盘失败                              | `update` 拒绝；本地运行态保持用户本次选择，不回写事件    |
| 事件解析失败                          | 客户端忽略该消息，不修改运行态                           |
| 事件未带初始化标记                    | 不应用到运行态，也不推进已应用版本（等标记后的首个事件） |
| Host 无设置服务（独立资源管理器窗口） | 保持本地缓存行为，不声明已同步                           |

## 已知边界

- **桌面停止配对无法与网络中断区分**：`stop()` 走的是无码普通关闭，手机端没有可靠的关闭确认，因此无法把「桌面主动停止监听」与「网络抖动」区分开。被停止的手机按普通重试计划重连（连接被拒、探测不到配对），预算耗尽后进入终态并提示重新加载。可区分的终态信号只有接管码 `4409`（`superseded`）与配对探测返回 `401`（`pairing-ended`）。这是本期保留的边界，不改桌面 stop 策略。
- 权威事件的发布者绑定在「拥有设置服务的窗口 Host」上（`createLocalServices` 装配）。桌面 renderer 与直接挂在该 Host 上的配对手机都从同一频道收敛。
- 手机在 SSH 远端工作区的任务里连接的是 Desktop 暴露的 remote-workspace 服务集合，其 `ISettingService` 仍是既有本机设置实例，但没有接入偏好事件转发（该装配属于 Desktop 服务路由，本期不改）。这一路径上：读取与重连后的快照来自同一 `setting.json`，仍然正确；跨端实时事件不保证。未在这里宣告实时同步。
- 桌面多窗口各自持有 Host 进程，权威事件经 Main 中转；同机 `setting.json` 的唯一写入者语义不变。

## 边界（本期不做）

- 不改变系统/浏览器通知权限检查，也不改变通知投递位置；共享的只有用户偏好。
- 不接入插件写入授权（能力目录的 `settings` 面仍在后续任务），因此不新增插件可调用的特权入口。
- 不引入跨设备冲突合并：Host 是唯一权威，最后提交的值生效。

## 验收

- 语言：Host 偏好为 `system` 时，桌面按宿主系统语言、手机按浏览器语言解析；连接同一 Host 的两端分别得到本机语言。
- 通知：一端关闭任务通知后另一端显示相同偏好，但两端仍各自决定是否获得系统/浏览器权限与实际投递。
- 初始化：Host 无标记时桌面用旧本地值初始化一次；已有标记时桌面/手机都不覆盖 Host。
- 初始化标记缺失期间的普通保存：即使某个客户端已成功保存白名单键并发布权威事件，各端仍只保留本机缓存（不把快照里的 schema 默认值应用到运行态），也不占用版本；桌面写入种子后的事件按 revision 立即生效。
- 未知键、非法取值、空补丁被拒绝，且不产生事件。
- 变更事件：提交后发布一次带完整快照与 `revision` 的事件；无关设置键不触发；客户端重复应用同值不产生写回。

复现命令（仓库根目录）：

```bash
# 共享目录：白名单、默认值、事件载荷
(cd packages/shared && ../../node_modules/.bin/vitest run src/host-shared-preferences.test.ts src/validationAppSettings.test.ts)
# Host 所有者：事件发布、写队列前的白名单复核、广播绑定
(cd packages/services && ../../node_modules/.bin/vitest run src/setting/hostSharedPreferences.test.ts)
# 客户端：设备解析、旧值种子、revision 应用，以及 store 的两条路径
(cd packages/ui && ../../node_modules/.bin/vitest run src/lib/hostSharedPreferences.test.ts src/lib/hostSharedPreferencesController.test.ts src/store/hostSharedPreferences.test.ts)
# 受影响包类型检查与 lint
node_modules/.bin/tsc -b packages/shared packages/services packages/ui
node_modules/.bin/oxlint packages/shared/src packages/services/src/setting packages/ui/src/lib packages/ui/src/store packages/ui/src/i18n packages/ui/src/hooks/useHostSharedPreferences.ts
```

真实配对手机重连属于桌面 + 局域网配对场景，需要在实际 Electron 与手机 Web 构建上验证；单元测试只覆盖协议、所有者与客户端算法，不作为实机证据。
## 插件事件交付边界（4.2）

设置区块、隔离独立页和 runner 共用公开的 `app.settings.changed` 载荷：契约版本、非负安全整数修订号、公开变更键、四个公开键的完整快照。不可包含原始 `AppSettings`、设备解析结果、通知权限、注入的身份或附件元数据。初始化标记仅供 Host 判断，未初始化时不返回插件快照、不交付事件。

```text
窗口 Host 设置所有者提交 -> 已提交修订的公开投影
                              -> 当前 app.settings.read 绑定 -> 声明式设置区
                              -> 当前 app.settings.read 绑定 -> 隔离页实例
                              -> 当前 app.settings.read 绑定 -> runner 订阅实例
```

写入仍是 Host 接纳一次性手势后的声明式动作，不交给 runner 或隔离页写设置。每条订阅独立于页面展示或 runner 执行授权；出站复核当前授权与附件、安装和实例代次。待消费事件只保留最新完整快照，丢弃中间修订时用修订号暴露断档；断线后重新绑定再取当前快照，不恢复旧租约。公开载荷与 owner 投影先行落地；交付路径未接通前不宣告能力可用。

每个代码消费者的发送队列只保留一个在途序号和一份最新待发快照。只接受当前在途序号的 ACK；来源、附件、实例和租约校验由接收边界先完成。发送前同步复核当前绑定，复核失败、通道失效或发送失败立即关闭队列并丢弃待发内容。已送出的内容不可追回；不按超时重发。新订阅创建新队列，旧 ACK 不进入新队列。

设置投影或载荷校验错误只跳过该次事件；消费者自身抛错或授权复核失败时，关闭该消费者订阅，不影响其他订阅。公开插件 schema 保持固定键集；扩充设置目录时必须同步校验公开契约，不因目录增长自动公开新字段。

runner 的宿主事件租约由 Host 打开。贡献必须同时声明 `app.settings.changed` 与 `app.settings.read`，并已取得独立读取绑定；由此订阅触发启动时，取得执行资源后、创建子进程前再次验证该绑定。若普通动作已经发起启动，该动作按自身授权继续；设置订阅必须在握手后独立复核才可建立租约。旧 runner 未通告支持时不开启租约。同一个 runner 最多一份此类租约。事件 ID 仅用于此宿主方向，不能经反向的 runner `subscribe` 产生同名设置事件。子进程退出或调用方释放时丢弃该租约，重启不自动恢复。

runner 读取已提交快照时，CLI 在绑定复核后经受信 stdio 向本窗口 Host 发送私有请求 `nativePlugin/requestHostPreferences`，参数是严格空对象。Host 只回答「不可用」或 `{ contractVersion, revision, values }` 的公开快照，无初始化标记或内部字段。未接入的 Host、远程 Agent、请求失败、取消或超时均不交付值，也不重试；CLI 在回送给 runner 前复核同一绑定。该请求不暴露给渲染器，不启动额外 Agent，不调整会话面板动作授权。
