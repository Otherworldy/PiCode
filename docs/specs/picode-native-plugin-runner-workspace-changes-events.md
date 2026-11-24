# 原生 runner 工作区变更通知帧

OpenSpec `add-native-plugin-platform` task 4.3 的 runner 传输契约（SDK wire + `pi-host`）。
帧契约描述「宿主把一个已经合并的工作区失效交给能解析它的 runner」，事件来源是
[原生插件有界工作区变更监听](picode-native-plugin-workspace-changes.md) 的停等接收。

既有 runner v1 协议（`apps/picode-cli/packages/plugin-sdk/src/native-ui/runner-wire.ts`）的
`call`/`cancel`/`subscribe`/`unsubscribe`/`hostReadResult`/`hostSettingsEvent`/`shutdown` 与
`ready`/`result`/`error`/`hostRead`/`event` 都不改动。工作区变更不复用这些帧：

- `event` 是 runner→Host 方向，`id` 是订阅帧 id，方向与所有权都不对；
- `subscribe`/`unsubscribe` 的租约归属在 runner 内的订阅表，而工作区变更由 Host 侧的观察者产生；
- 新开一对帧，Host 拿订阅 id 与序号，插件只回执；既有帧的字段白名单与输出字节逐字不变。

## 握手：`ready` 追加第二个可选字段

```text
runner → Host  ready {type:"ready", version:1, hostWorkspaceChangesEvents?: true}
```

- 协议版本仍是 `1`：追加字段，不是新版本。
- 缺席 = 旧 peer。Host **不得**向没有通告 `hostWorkspaceChangesEvents: true` 的 runner 发送
  `hostWorkspaceChangesEvent`；`watchHostWorkspaceChanges` 在这种 runner 上返回 `undefined`，
  不建立租约、也不写任何帧。
- 只接受字面量 `true`。`false`、`1`、`"true"`、`null` 一律按协议错误拒绝。
- 与 `hostSettingsEvents` 相互独立：两个字段各自表示「这套帧可解析」，任一缺席只关闭对应能力，
  不影响另一个；同时带两个字段的 `ready` 合法。
- 通告只表示「该 runner 能解析这对帧」，不表示读取授权、不表示能力可用。

## Host → runner：`hostWorkspaceChangesEvent`

```text
Host → runner  hostWorkspaceChangesEvent {type, version:1, id, sequence, payload}
```

- **固定事件含义**：该帧只表示**这个租约的事件**。事件在租约创建时由接线方用精确的事件 + 读取
  授权配对选定（`workspace.changed` / `workspace.todos.changed` / `workspace.automations.changed`），
  帧层不设事件选择字段，因此同一租约上的每一帧都属于同一事件。
- `id` 是 **Host 租约 id**（Host 生成，形如 `changes:<uuid>`），与既有帧 id 同一字符集
  `^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$`。runner 只能回填，不能自报或改写。
- `sequence` 是该租约内已发送帧的连续正安全整数，仅用于 ACK 配对。
- `payload` **在帧层就是严格的 `{ revision }`**：对象只允许 `revision` 一个键，值是正安全整数。
  缺键、多键（含 `workspacePath`、`workspaceKey`、`paths`、`kind`）、`0`、负数、小数、字符串与
  `null` 都整帧拒绝。这与 `hostSettingsEvent` 的「payload 不透明」不同：工作区变更只有一格序号，
  没有可扩张的载荷空间，帧层直接定死形状。
- `revision` 是**该租约**观察到的失效序号。它不是快照水位：收到就代表「这个工作区变过」，
  插件自行重读有界视图（`nativePlugin/readWorkspaceFiles` / `nativePlugin/readWorkspaceGit`）。
- 帧里没有路径、文件名、内容、工作区标识或异常文本，插件无法据此推断改了哪个文件。

## runner → Host：`hostWorkspaceChangesEventAck`

```text
runner → Host  hostWorkspaceChangesEventAck {type, version:1, id, sequence}
```

- **精确配对**：`(id, sequence)` 必须与 Host 发出的那一帧完全相同；没有 payload，也没有插件 id、
  作用域、附件、`applied` 之类的自报字段。
- **精确字段集合**：`type`/`version`/`id`/`sequence` 之外出现任何键都按协议错误拒绝；每个必填字段用
  `Object.hasOwn` 判定，原型链上的同名属性不算提供字段。
- 不匹配当前在途帧的 ACK 不释放队列槽位，不触发重投。

## 解析入口的边界

- 宿主方向的 `hostWorkspaceChangesEvent` 并入既有 `parsePluginUiRunnerHostFrame`：插件用一个入口就
  能拿到新帧，不需要第二个解析器。
- runner 方向的 `hostWorkspaceChangesEventAck` 由独立导出
  `parsePluginUiRunnerHostWorkspaceChangesEventAckFrame` 校验。`pi-host` 在进程分派处辨别新帧，
  先要求已握手，再交给当前租约；其余帧仍由 `parsePluginUiRunnerChildFrame` 分派。
- `ready` 的字段白名单只多一个可选键：不带新字段的 `ready` 与今天逐字段相同。

## Host 侧租约：`watchHostWorkspaceChanges(readCapability, event?)`

```ts
type ReadCapability = "workspace.git.read" | "workspace.files.read"
  | "workspace.todos.read" | "workspace.automations.read" | "projects.read";
type Event = "workspace.changed" | "workspace.todos.changed" | "workspace.automations.changed"
  | "projects.changed";

watchHostWorkspaceChanges(
  readCapability: ReadCapability,
  event?: Event, // 缺省 `workspace.changed`：4.3 的调用逐字不变
): Promise<{
  readonly closed: boolean;
  /** 租约创建时固定的事件：调用方不能拿它接另一个事件。 */
  readonly eventId: Event;
  offer(change: { revision: number }): boolean;
  release(): void;
} | undefined>;
```

```text
Host 装配的 runner 绑定（workspace 作用域，已签发读取绑定）
  → watchHostWorkspaceChanges(readCapability, event)
       ├─ 声明：贡献必须在 `subscriptions` 里声明**该事件**
       ├─ 读取：事件与读取授权精确配对（表见下），且该能力在本 runner 的已签发绑定里
       ├─ 授权：启动前、offer 前、写帧前复核同一条读取绑定
       └─ 握手：runner 未通告 `hostWorkspaceChangesEvents` 时不开租约
  → 租约：一个在途帧 + 一份最新待发 revision，显式 `release()`
```

| 事件                            | 唯一接受的读取授权                            |
| ------------------------------- | --------------------------------------------- |
| `workspace.changed`             | `workspace.git.read` / `workspace.files.read` |
| `workspace.todos.changed`       | `workspace.todos.read`                        |
| `workspace.automations.changed` | `workspace.automations.read`                  |
| `projects.changed`              | `projects.read`                               |

- **事件与读取授权精确配对**：上表之外的组合（例如用 `workspace.todos.read` 订阅
  `workspace.changed`，或用 `workspace.section.run` 换取任何租约）一律按未授权拒绝，不启动子进程。
  执行授权与写授权都不接受。
- **必须是 workspace 作用域**：`scope.kind !== "workspace"` 时拒绝，不启动子进程。
- **读取绑定必须是本 runner 的运行时绑定**：只有清单声明不够，该读取能力必须在装配时签发给这个
  runner（进入 `grantedCapabilities`）。
- **贡献必须声明正在订阅的事件**：没有声明的贡献拿不到租约；事件 ID 只用于这个 Host 方向。
- **每个 runner 最多一份租约**：已有租约时再次调用按限额拒绝，不叠加第二份；换事件需要先
  `release()`。区块实例每个只有一个槽位，因此一个实例最多只会有一个事件键。
- **帧形状不变**：`hostWorkspaceChangesEvent` 仍只有 `{ revision }`，没有事件选择字段。事件在租约
  创建时固定、且由该 runner 所在区块的槽位决定，所以同一租约上的每一帧都属于同一事件；插件按自己
  所在槽位声明的订阅解释它。
- **反向订阅不接受**：runner 的 `subscribe("workspace.changed")`、`subscribe("workspace.todos.changed")`、
  `subscribe("workspace.automations.changed")` 都是宿主事件，按「事件来源于 Host」拒绝，不会因此
  产生第二路交付，也不改动既有订阅表。
- **一个在途帧 + 一份最新待发**：已发未 ACK 期间到达的 revision 只保留最新一格；旧值被新值覆盖，
  不排队、不按超时重发。`offer` 只接受严格 `{ revision }`，且只接受**比本租约已接受的最大 revision
  更大**的值：重复或迟到的旧 revision 直接丢弃并返回 `false`。序号空间属于租约：调用方的观察序号
  重新开始时（重新订阅私有帧）必须换一份租约，不要拿旧租约接新序号。
- **显式释放**：`release()` 幂等；释放后 `closed` 为 `true`，后续 `offer` 返回 `false` 且不再写帧。
  子进程退出、按空闲回收停止、致命错误或 `dispose()` 都关闭租约，重启不自动恢复——需要的话由
  调用方重新签发绑定后再开租约。
- **撤权即关闭**：`offer` 与写帧前都复核读取绑定；复核失败立即关闭租约并丢弃待发内容，不交付
  「先发后收尾」。

## 目录

`workspace.changed` 的作用域为 `workspace`，`contractVersion` 为当前 UI 契约版本，`supported` 为
`true`：Electron 本地工作区和其配对 Web 的 Git、文件区块支持该事件。

`workspace.todos.changed` 与 `workspace.automations.changed` 的作用域同为 `workspace`。这两个事件经 Electron 和配对 Web 完成实机验收，订阅使用当前窗口 Host 的提交源。见[待办与自动化事件接线](picode-native-plugin-task-services.md#cli-runner-接线)。

`projects.changed` 的作用域同为 `workspace`，只配 `project.row` 槽位与 `projects.read` 读取授权，
提交源是同一个窗口 Host 的项目目录所有者 `onChanged`。帧载荷不变（仍只有一格子序号），
插件收到后自行重读 `nativePlugin/readProjects`。见
[项目目录的插件变更订阅](project-catalog-plugin-changes.md)。

## 装配边界

CLI 侧所有者与扇出由 bootstrap 装配：窗口 Host 的 `nativePlugin/workspaceChanges` 停等接收
（`subscribe` / `next` / `release`）与按事件键的 CLI 订阅已交付；区块槽位→事件→读取授权的对应、
租约接上与复核同一条读取绑定后 `offer({ revision })`，均在这一侧。本切面只交付帧、进程分派与
runner 租约，不改 `packages/shared` 的私有帧契约；切面口径见
[待办与自动化事件接线](picode-native-plugin-task-services.md#cli-runner-接线)。

接线约定（验收口径在 CLI 侧）：

- 每个 runner 最多一份租约，只有显式 `release()` 或撤权/退出才关闭；`closed` 之后不再收帧。
- 观察者结束（传输失败、Host 结束订阅或复核失效）时，接线方必须同时释放 runner 租约，两侧都
  不再假装还订阅着；**不**自动开第二份租约，也不替旧租约换新序号。
- 已关闭的 runner 租约不再建立接收端；需要继续收变更时由调用方显式关闭并重开。
- 观察者只在有停等回执时（`idle` / `changed`）复核附件与租约，失效的接收端在那一格被摘掉。

## 保持不变的既有语义

- 既有全部帧的类型、字段白名单、校验结论与输出字节完全不变；`ready` 在不带新字段时输出与今天
  逐字段相同。
- `PLUGIN_UI_RUNNER_LIMITS` 不变；工作区变更另有每 runner 一租约、每租约一在途与一最新待发，
  租约创建时固定事件。
- 既有订阅表、动作调用、`hostRead`、设置事件租约与空闲回收不变：新租约只是多一个「算作仍在用」
  的持有者。
- 能力目录的其它条目、安装与授权界面、i18n 文案不变：不因为帧存在就把 `workspace.git.read` /
  `workspace.files.read` 标成可用，**也不因此把 `workspace.todos.changed` /
  `workspace.automations.changed` 置为 `supported`**。

## 验收

```bash
npx tsx --test apps/picode-cli/packages/plugin-sdk/src/native-ui/runner-wire.test.ts
npx tsx --test apps/picode-cli/packages/plugin-sdk/src/native-ui/catalog.test.ts apps/picode-cli/packages/plugin-sdk/src/native-ui/parse.test.ts
(cd apps/picode-cli/packages/pi-host && ../../../../node_modules/.bin/tsx --test src/native-plugin-ui-runner-wire.test.ts)
(cd apps/picode-cli/packages/pi-host && ../../../../node_modules/.bin/tsx --test src/native-plugin-ui-runner.test.ts)
(cd apps/picode-cli/packages/pi-host && ../../../../node_modules/.bin/tsc --noEmit)
(cd apps/picode-cli/packages/plugin-sdk && ../../../../node_modules/.bin/tsc --noEmit)
(cd apps/picode-cli/packages/pi-host && ../../../../node_modules/.bin/oxlint src --no-ignore)
(cd apps/picode-cli/packages/plugin-sdk && ../../../../node_modules/.bin/oxlint src --no-ignore)
```

覆盖项：

- 握手：不带新字段的 `ready` 输出不变；带 `hostWorkspaceChangesEvents: true` 时保留该字段；`false`、
  `1`、`"true"`、`null` 与未知字段都被拒绝；两个可选通告可以同时出现。
- 帧：`hostWorkspaceChangesEvent` 正例回填；`payload` 只接受 `{ revision }`，缺 `payload`、`null`、
  标量、空对象、多键、`revision` 为 `0`/负数/小数/字符串/超安全整数都被拒绝；`id` 越界、`sequence`
  非正整数、出现 `pluginId`/`applied`/`kind` 等未知字段整帧拒绝。
- ACK：正例原样回填；缺字段、带 `payload`、带主体字段、`sequence` 非正整数、`version` 不是 `1`、
  `type` 不符都被拒绝；ACK 仍不进 `parsePluginUiRunnerChildFrame` 的旧分派。
- 租约：受授权的 workspace runner 拿到租约并在子进程回执后交付最新 revision；未通告的旧 runner
  得到 `undefined`；缺执行读取绑定、非 workspace 作用域、未声明读取能力都不启动子进程；第二个租约被
  拒绝；`release()` 后 `closed` 且不再写帧；撤权后 `offer` 返回 `false` 并关闭；runner 反向订阅
  `workspace.changed` 被拒。
- 事件配对：事件与读取授权必须精确配对（`workspace.todos.changed` ↔ `workspace.todos.read` 等），
  交叉组合与未知事件都按未授权拒绝；事件未在贡献里声明时同样不启动子进程。
- 目录：`workspace.changed` 作用域为 `workspace`，`supported` 为 `true`；两个任务事件仍为
  `false`。
