# 原生插件文件选择：一次性票据与私有 Host 交接

## 目的

OpenSpec `add-native-plugin-platform` 4.6 要求「验证桌面选择与手机本地文件转交的独立语义、取消及未配对请求」。
已有两段各自完工：共享契约与客户端适配（`picode-native-plugin-client-platform-intents.md`）负责取得选中项，
Host 引用所有者（`picode-native-plugin-host-file-references.md`）负责把选中项换成受管引用。缺的是中间那一层：

- 客户端拿到的选中项要交给谁、凭什么证明「这次交接仍是同一个插件实例、同一条连接、同一种来源」；
- Host 怎么在不相信插件帧的前提下把选中项送进引用所有者。

本条补这一层：**一次性平台选择票据**（Host 签发、插件看不到）与**私有 Host 交接合成器**（票据 → 受管引用）。
插件帧里仍然只有意图 ID；票据只在已认证客户端与 Host 之间流动，引用仍只有 `{referenceId, source, displayName}`。

实现文件：

| 文件                                                                          | 职责                                                     |
| ----------------------------------------------------------------------------- | -------------------------------------------------------- |
| `packages/shared/src/plugin-platform-selection-handover.ts`                   | 票据与交接载荷的 wire 契约、票据不透明形状、严格解析     |
| `packages/services/src/picode-agent/nativePluginPlatformSelectionContract.ts` | 票据/交接的类型、上限与端口，没有状态                    |
| `packages/services/src/picode-agent/nativePluginPlatformSelection.ts`         | 票据所有者：签发、一次性消费、绑定复核、容量与回收       |
| `packages/services/src/picode-agent/nativePluginPlatformHandover.ts`          | 交接合成器：票据 → 引用所有者 → 共享 `select-file` 回执  |
| `packages/services/src/picode-agent/nativePluginAttachment.ts`                | 端口 facade：两条私有复核帧（连接身份由端口注入）        |
| `packages/services/src/picode-agent/nativePluginSelectionAttestation.ts`      | 两条私有复核帧的发送：只到该工作区的 owner client        |
| `packages/desktop/src/host/nativePluginPlatformSelection.ts`                  | 桌面 Host 合成器：CLI 复核端口 + 按端口/工作区组合与退休 |
| `packages/desktop/src/host/nativePluginPlatformSelectionService.ts`           | 每条附件的选择服务：两个命令、身份只来自该端口 facade    |
| `packages/ui/src/plugin-host-services/pluginPlatformSelectionBridge.ts`       | 客户端执行切片：票据 + 可信选择框 + 一次性交接           |

## 为什么需要票据而不是「附件已登记」

引用所有者的 `authorize(scope)` 只能回答「这条连接还能不能签发引用」。它回答不了三件事：

1. **是谁发起的选择**：同一附件上同时开着的两个插件实例，各自只能兑换自己那次选择；
2. **这次选择是不是用户刚做的**：选择框是用户手势，不是可以重复兑换的长期凭据；
3. **一次交接只有一次机会**：同一份选中项不能被重放成两份引用。

票据所有者因此只保存**一次性尝试**：`ticketId → {scope, instance, source, expiresAt}`。它不是授权库——
能力授权仍是 `plugin_capability_grants.json` 与 `NativePluginAuthority` 的唯一事实，票据只是「本次交接被允许」的
有界凭据，签发与消费都要经过注入的授权复核。

## 唯一所有者

```text
插件意图 select-file
  → Host 解析目标（设备表决定 source）
  → CLI 票据帧 {hostId, connection, instance句柄, source} → 当前实例身份
  → selections.issue({scope, instance, source})        ← scope 由 Host 推导、instance 由 CLI 解析
       ├─ verify(scope, instance, source) 复核（CLI 交接帧）→ 失败不建票据
       └─ 票据 {ticketId, source, expiresAt} 只交给当前已认证客户端

客户端（桌面选择框 / 手机本机文件）
  → 交接帧 {ticketId, selection} + 连接身份（Host 从真实连接给出）
  → handover.handover({connection, request})
       ├─ 严格解析载荷（多字段/伪造 ticket 形状直接拒绝，票据不消耗）
       ├─ resolveAttachment(connection)             → scope + 本地工作区根
       ├─ selections.consume({ticketId, scope})     ← 一次性；逐字段比较票据绑定
       ├─ selection.source ≠ 票据 source            → source-mismatch
       └─ references.issueWorkspaceFile/issueClientFile({scope, …})
            └─ issued → {referenceId, source, displayName}
```

- `scope` 是引用所有者的作用域（`hostId` / `attachmentId` / `connectionGeneration` / `clientKind` /
  `workspaceKey`），**同一份类型**被票据与交接复用，不再另立第二套身份结构。
  交接时的 `scope` 由 Host 从真实连接重新推导（桌面：端口 facade 的 `attachmentId` /
  `connectionGeneration` / `clientKind` + 附件绑定工作区），帧里没有可以覆盖它的字段。
- 票据额外绑定**真实实例**：`{pluginId, instanceId, surface, bindingId, bindingGeneration}`，
  由 CLI 的页面/面板实例注册表在签发时解析（Host 只给句柄）。实例关闭或重签后 `verify`
  不再通过，票据随之作废。
- 票据所有者不保存引用、字节、路径、工作区根或授权状态；引用、字节与寿命只有
  `nativePluginFileReferences` 一份。

## 票据的形状与生命周期

| 属性       | 取值                                                                           |
| ---------- | ------------------------------------------------------------------------------ |
| `ticketId` | 32 字节随机 base64url，43 字符，`^[A-Za-z0-9_-]{43}$`（与实例令牌同口径）      |
| 绑定       | `scope` 逐字段 + 实例身份与绑定代次 + `source`                                 |
| 寿命       | `PLUGIN_PLATFORM_SELECTION_LIMITS.ttlMs`（2 分钟），过期即删                   |
| 容量       | 每所有者 `maxTickets`（32）；达到上限按 `ticket-capacity` 拒绝，不淘汰有效票据 |
| 一次性     | 每次 `consume` 都会删除票据；已用票据保留有界墓碑（64）以便区分重放            |
| 来源配对   | 桌面只能 `workspace`，手机只能 `client-device`，Web 一律 `source-mismatch`     |

- 票据不落盘、不广播、不跨 Host 复制；Host 重启后旧票据一律无效。没有常驻定时器：签发、消费、回收与
  `sweepExpired()` 顺手清理过期项。
- 票据对插件不可见：`select-file` 的插件帧只有意图 ID，交接帧是 Host ↔ 已认证客户端的私有通道。
  `ticketId` 只接受 base64url 字符，没有 `/`、`\`、`:`、`.`、`%`，因此既不是路径也不是 URL，
  插件即便猜到字段名也无法把目标编码进票据。
- 一次性由 `consume` 保证：**未知/已用/过期**都先判、再删；`attachment-mismatch` 与
  `instance-not-authorized` 之外的失败不烧掉票据，避免别的连接把当前连接的选择作废。
  其中 `instance-not-authorized` 是唯一例外：实例已经不在了，票据必须一起消失。

## 授权：不新增第二份授权库

`verify` 是本切片唯一新增的授权端口，Host 注入，语义与引用所有者的 `authorize` 同源：

```ts
verify({ scope, instance, source }): Promise<boolean>
```

- 缺注入、抛错或返回非 `true` 一律按未授权处理，不建票据；`consume` 时的失败同时烧掉票据。
- 生产实现应当是「`platform.select-file` 能力授权 + 该实例当前仍装配且绑定代次未变 + 附件与连接代次仍是当前的」。
  `@picode/contracts` / `@picode/plugin-sdk` 目前**没有** `platform.select-file` 能力 ID 与目录项，
  因此本切片只能把这个端口留给生产接线（见文末），不以「附件已登记」代替能力授权，
  也不在 services 里另存一份授权判断。

## 交接结果与共享回执

`handover` 先解析再消费、先消费再读文件：形状不合格的帧连票据都不消耗，读取与存储都在票据通过之后。

| 情形                           | Host 结果                                                                 | 共享 `select-file` 回执                 |
| ------------------------------ | ------------------------------------------------------------------------- | --------------------------------------- |
| 选中并写入成功                 | `handed-over` + 受管引用                                                  | `selected` + `reference`                |
| 帧形状不合格（含插件自报字段） | `rejected` / `invalid-request`                                            | `rejected` + `target-kind-mismatch`     |
| 连接未认证或已换代             | `rejected` / `attachment-not-attested`                                    | `rejected` + `client-not-paired`        |
| 票据未知 / 已用                | `rejected` / `ticket-unknown` / `ticket-used`                             | `rejected` + `reference-unknown`        |
| 票据过期                       | `rejected` / `ticket-expired`                                             | `rejected` + `reference-expired`        |
| 票据绑定与当前连接不一致       | `rejected` / `attachment-mismatch`                                        | `rejected` + `reference-scope-mismatch` |
| 实例已关闭 / 已重签            | `rejected` / `instance-not-authorized`                                    | `rejected` + `client-not-paired`        |
| 选中项来源与票据不一致         | `rejected` / `source-mismatch`                                            | `rejected` + `reference-scope-mismatch` |
| 工作区外 / 非普通文件 / 不可读 | `rejected` / `target-*`                                                   | `rejected` + `target-kind-mismatch`     |
| 超限 / 引用容量已满            | `rejected` / `file-too-large` / `target-too-large` / `reference-capacity` | `failed` + `file-handover-failed`       |
| 读取或写入失败                 | `failed` / `source-read-failed` / `storage-write-failed` 等               | `failed` + `file-handover-failed`       |

- Host 结果保留精确原因给 Host 日志与测试；共享回执只有稳定码，没有 `detail`、路径、工作区 key、
  存储键或票据。映射是纯函数 `pluginPlatformHandoverReceipt()`，bridge 直接回帧，不再加工。
- 远端工作区没有本地根：`resolveAttachment` 不给 `workspaceRoot` 时，工作区来源在打开文件之前按
  `target-outside-workspace` 拒绝，不会拿工作区 key 当路径用。
- `selected` 回执序列化后不含绝对路径、工作区 key、票据与客户端句柄（桌面路径只留在交接帧与
  Host 读取端口内部）。

## 两条私有帧

两条帧都只出现在 Host ↔ 已认证客户端的私有通道上；插件可见帧里仍然只有意图 ID。
方法名常量在 `packages/shared/src/plugin-platform-selection-handover.ts`；`ticketId` / `selection` 两条帧走
Host ↔ 已认证客户端，与它们同名的 Host → CLI 复核帧已在 `zcodeProtocolMethods` 注册并分派
（见「私有帧分派与实例元数据」：那两条只带实例与连接身份，不带票据与选中项）。

| 方向                | 方法                                                                               | 载荷                                                                                                                                       |
| ------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Host → 已认证客户端 | `PLUGIN_PLATFORM_SELECTION_TICKET_METHOD`（`nativePlugin/selectionTicket`）        | `{ticketId, source, expiresAt}`                                                                                                            |
| 已认证客户端 → Host | `PLUGIN_PLATFORM_SELECTION_HANDOVER_METHOD`（`nativePlugin/handoverSelectedFile`） | `{ticketId, selection}`，`selection` 只有 `{source: "workspace", path}` 或 `{source: "client-device", displayName, contentLength, base64}` |

- `parsePluginPlatformHandoverRequest()` 在票据被读取之前拒绝额外字段（`workspaceKey` /
  `clientKind` / `pluginId` / `instanceId` / `connection*` → `unexpected-field`）。
- `contentLength` 必须等于 base64 解码后的字节数，且不超过 `PLUGIN_PLATFORM_SELECTION_MAX_BYTES`
  （20 MiB，与附件上行同口径）；手机端应先比 `File.size` 再读，避免为大文件分配内存。
- 编解码只有一份纯 JS 实现（`encodePluginPlatformHandoverBytes` /
  `decodePluginPlatformHandoverBytes`）：不依赖 `Buffer` 或 `btoa`。

## 桌面 Host 合成器与 CLI 复核端口（已接线）

`packages/desktop/src/host/nativePluginPlatformSelection.ts` 把三件事接到一起：

- 作用域来源：端口 facade 的 `attachmentId` / `connectionGeneration` / `clientKind` +
  附件工作区的 `workspaceIdentity?.trim() || workspacePath`；工作区根取 `workspacePath`，
  远端 workspace 不给根。`hostId` 为空时连作用域都不产生（签发按 `invalid-request` 拒绝）。
- 实例与授权来源：**注入的 CLI 复核端口**（见下节），不是本地实例表、也不是本地授权库。
- 引用所有者：`createPluginFileReferenceOwner` + `createNodePluginFileReferenceStorage()` +
  `createNodePluginFileReferenceWorkspacePort()`；引用只有一条签发路径（交接），因此它的
  `authorize` 不再接第二个端口，而在交接已由 CLI 复核之后放行。
- `retire()` 同时回收票据与引用（端口关闭/配对轮换），`dispose()` 幂等。

因此它可被现有测试直接合成：真实临时工作区 + 真实存储 + 假 facade + 假复核端口，
不需要 Renderer、`server.ts` 或 UI。

模块对外只有 `issue({instance: 实例句柄, source})` / `handover({connection, request})` /
`retire()` / `dispose()`：来源由 Host 按设备表决定，连接身份只来自 facade，交接帧里没有能覆盖
它们的字段。没有绑定工作区或连接与 facade 不一致时，签发按 `invalid-request` 拒绝、交接按
`attachment-not-attested` 拒绝。

## 生产接线（已落地）：CLI 复核端口、窗口 Host 组合与退休

4.6 剩下的一段是把上面那个合成器接到真实端口上：**整条链路只有一个实例权威，就是 CLI**。

```text
exposeServicesOnMessagePort（每条已认证连接一个端口）
  → nativePluginAttachment            端口 facade：attachmentId / connectionGeneration / clientKind
  → createNativePluginPlatformSelectionForAttachment({attachment})
       ├─ forWorkspace(workspace)     ← 同一次 attach 回执里拿 hostId（唯一来源）
       │    └─ createNativePluginPlatformSelection({facade, attest})
       │         ├─ issue({instance句柄, source})
       │         │    ├─ CLI nativePlugin/selectionTicket → {status:"attested", instance}
       │         │    │    └─ 票据只绑定这个 CLI 解析出的绑定身份
       │         │    └─ 票据所有者复核 → CLI nativePlugin/handoverSelectedFile
       │         └─ handover({connection, request})
       │              ├─ resolveAttachment：连接与 facade 逐项相等
       │              ├─ consume → 票据所有者复核 → CLI 交接帧（消费/读前唯一复核）
       │              └─ 引用所有者（没有第二条签发路径）
       └─ dispose()                   ← 端口关闭/连接换代：票据与引用一起回收
```

- **签发时**：`issue()` 只接受实例句柄 `{pluginId, instanceId, surface}`，不接 `bindingId` 与
  代次。CLI 票据帧读既有页面/面板实例登记，回答当前绑定身份；票据绑定的就是这个值，Host 不推断、
  不缓存、也不另立实例表。
- **消费/读取时**：票据所有者的复核端口就是 CLI 交接帧——同一份身份、同一条连接、同一种来源、
  绑定代次未变才放行；撤权、重装、租约轮换与连接换代都在读取之前失败。因为它无状态，票据所有
  者在签发时的复核也用同一条帧，所以签发一次会看到两次复核结论一致，而不是留下一份“刚刚已授权”的记录。
- **`hostId` 只有一份**：组合器在 `forWorkspace()` 里 await 同一次 `attachWorkspace()`，直接取
  回执的 `hostId` 填进 `facade.hostId`；没有回执（旧 CLI）或附件不可用时不生成合成器，也不回填默认值。
- **私有 facade 方法**：`attestSelectionTicket()` / `attestSelectionHandover()` 只发到该工作区
  已登记附件的 owner client，连接身份（附件 id、连接代次、客户端类别、登记时的工作区）由端口自己
  注入；调用方只能给 `hostId`、实例与来源。没有附件、端口已关闭或帧失败都回答
  `instance-not-attested`，因此不会签发票据、也不会消费票据。
- **退休**：端口 `dispose()` 与 `nativePluginPages` / `nativePluginAttachment` 一起回收；同一
  attachmentId 重连时 registry 已释放旧端口，旧端口的迟到 detach 在 CLI 侧按代次被拒，旧票据与
  旧引用也随旧端口的合成器一起 dispose。
- **没有公开可用性**：目录 `platform.select-file` 仍 `supported: false`，所以 CLI 第 4 步仍恒不
  通过，本切片不产生任何选择能力，也不改平台可用性表。

## 后端前置核验（已落地）

[后端前置核验](picode-native-plugin-platform-selection-prerequisites.md) 补上了 `verify` 需要的两个事实，
且没有新增实例表：`hostId` 只认 `NativePluginRuntimeAuthority.hostId`；实例存活只由
`NativePluginBinding`（`readBinding` / `verifyBinding` / `generation`）回答，页面、区块与面板实例关闭时
本来就释放各自绑定。目录登记了 `platform.select-file` 但保持 `supported: false`，所以该判断当前恒不通过。

## 客户端执行切片（已落地）：每条附件的选择服务与可信选择框

上一节把合成器接进了窗口 Host，但没有任何 Renderer 可调的入口。本节补上**唯一**的入口：
每条已认证附件一个私有通道，两个命令，身份全部由 Host 侧端口给出。

```text
exposeServicesOnMessagePort（每条已认证连接一个端口；仅 local 附件建 channel）
  → ServiceChannels.NativePluginPlatformSelection（`native-plugin-platform-selection`）
       ├─ "ticket"   {workspace, instance句柄}
       │    → 来源由共享设备表按 clientKind 决定（调用方给不了 source）
       │    → forWorkspace(workspace) → issue({instance句柄, source})
       │    → {status:"issued", ticket:{ticketId, source, expiresAt}}
       └─ "handover" {workspace, request:{ticketId, selection}}
            → 连接身份 = 该端口 facade 的 attachmentId/connectionGeneration/clientKind
            → forWorkspace(workspace) → handover({connection, request})
            → pluginPlatformHandoverReceipt()：直接回共享 select-file 回执（不再加工）

Renderer / 配对手机（pluginPlatformSelectionBridge.ts）
  → 选择框：桌面 IPlatformService.selectFile()；手机本机单文件（先比 size 再读）
  → 选中项只进交接帧：{source:"workspace", path} 或 {source:"client-device", displayName, contentLength, base64}
  → 回执 → PluginScopedPlatformFileHandoverOutcome（选中/取消/共享回执原样）
```

- **身份没有环境默认值**：帧里只有 `{workspace, instance句柄}` 与 `{ticketId, selection}`。
  `hostId`、附件 id、连接代次、客户端类别、来源、实例绑定全部由 Host 侧端口与 CLI 复核帧给出；
  `workspace` 只是「这次交接属于哪个工作区」的键，由该端口自己的 `attachWorkspace()` 校验，
  不是可信身份的来源。
- **拒绝的上下文**：

  | 情形                                                     | 结果                                                     |
  | -------------------------------------------------------- | -------------------------------------------------------- |
  | `clientKind` 是 `web`（独立 Web / 未配对）               | `ticket` / `handover` 均按 `invalid-request` 拒绝        |
  | 远端 workspace（`remoteSessionId` 存在，无本地根）       | `invalid-request`，不签发、不打开任何文件                |
  | 该工作区 `attachWorkspace()` 没有回执（旧 CLI/无 owner） | `not-authorized` → 回执 `client-not-paired`              |
  | 端口已 dispose 或连接换代                                | `disposed` → 回执 `client-not-paired`                    |
  | 帧形状不合格（多写字段、缺字段、坏票据）                 | `invalid-request` → 回执 `target-kind-mismatch`          |
  | 票据已用 / 未知 / 过期                                   | 由票据所有者回答，`pluginPlatformHandoverReceipt()` 投影 |

  通道本身只在该端口的附件是 local 时注册（与 `nativePluginPages` 同一判断），所以远端
  workspace 作用域根本没有这条通道；面板级别的第四道拒绝就是「调用失败」。`plugin.select-file`
  的能力授权仍在 CLI 侧，本服务不新增第二份授权判断。

- **一次性意图**：客户端在宿主按钮的可信点击中同步打开选择框。选中后先复核实例仍是当前实例，再向
  服务申请票据。手机在票据签发后才读取文件字节。选中项最多送出一次交接，取消和实例换代无需交接。
  服务端一次性由票据所有者的 `consume` 保证，重放只能得到 `ticket-used`。
- **可信选择框**：桌面复用现有 `IPlatformService.selectFile()`（单文件，取消返回 `null`），
  路径只进交接帧，回执与插件帧都不含路径；配对手机**没有** `selectFile` 实现，由 bridge 在
  本机弹一个 `<input type="file">` 单文件选择框，先按 `File.size` 与
  `PLUGIN_PLATFORM_SELECTION_MAX_BYTES` 比一次再读内容，且只读一次（`arrayBuffer()` → 共享
  base64 编码）。超限时不读、不发帧，按 `failed` / `file-handover-failed` 结算。
- **回执原样**：`handover` 命令回的就是共享 `select-file` 回执（`selected` / `cancelled` /
  `rejected` / `failed` 稳定码）。客户端交接闭包新增 `{status:"receipt", receipt}` 一种终止形态，
  端口把它原样返回，不再按 `file-handover-failed` 重新归类，因此票据与引用层的拒绝码不会被压平。
- **仍然门控**：插件目录里 `platform.select-file` 仍 `supported: false`，本切片只把执行路径接通，
  不宣告可用、不改可用性表，也不新增任何插件可见帧。

## 生产接线缺口（本切片之外）

wire 契约、票据所有者、交接合成器、私有帧分派与实例元数据，以及本切片的**CLI 复核端口 + 窗口
Host 组合/退休**都已落地。以下各项仍各自缺少所有者，任何一项未完成都不能宣告 `select-file` 可用：

1. **能力授权面**：`platform.select-file`（`scope: "workspace"`）已发布。工作区逐目标授予与交接时复核均走现有绑定。
2. **意图入口**：隔离 `app.page` 的真实入口已落地——页面只发一条带 `requestId` 的 `selectFileRequest`，
   宿主自己的确认按钮在受信点击里调用 `executeNativePluginFileSelection`，结果经同一通道回到当前实例文档，
   `open` 回执只在该贡献声明且已授予时投影 `scopedPlatformIntents: ["select-file"]`
   （见[隔离页 select-file 端点](picode-native-plugin-page-select-file.md)）。仍缺的是区块与面板的同类入口：
   它们要由插件 UI 沙箱桥按真实实例与真实手势组装 `createPluginScopedPlatformPort`。
3. **引用读取的授权口**：引用所有者现在只有交接一条签发路径，所以它的 `authorize` 不再接第二个
   端口；后续切片暴露「插件再次打开/读取引用」时，必须在那一条读路径上补一个 CLI 复核，
   不能把本切片的「已由交接复核」当成长期授权。
4. **启动清理**：进程崩溃留下的 orphan blob 需要 Host 启动时补一次目录年龄清理；本模块只有 TTL，
   没有常驻定时器，也不把清理挂在 UI 生命周期上。

不属于本切片：插件再次打开/读取引用（后续 intent）、多文件选择、拖拽或目录选择、引用持久化与跨 Host
恢复、独立 Web 文件选择。

## 私有帧分派与实例元数据（已落地）

两条帧现在真的有一条生产入口：方法名已注册进 `zcodeProtocolMethods`（不是 MessagePort channel），
并在 CLI 既有私有帧分派处（`server.ts` 的 `handleRequest`，会话驻留租约之前）接上。

```text
nativePlugin/selectionTicket          {hostId, connection, instance句柄, source}
  → 形状 → 本 Host → 本机作用域 → 来源配对
  → readInstance(附件 id + 工作区 key + 句柄)   页面/区块/面板各自的 readSelectionInstance
  → verify(...)                               目录 + 活绑定 + 附件/连接代次 + 逐目标授予
  → {status:"attested", instance:{…, bindingId, bindingGeneration}}

nativePlugin/handoverSelectedFile     {hostId, connection, instance身份, source}
  → 同一套前置 → verify(...) → {status:"attested"}
```

- 实例身份仍然只由既有登记回答；帧里没有票据、选中项、路径、工作区 key 或客户端类别字段。
- 帧不是选择器：不弹框、不读文件、不签发票据、不产生引用；`attested` 只是 Host 处理自己那张票据的
  前置条件。目录仍 `supported: false`，所以第 4 步仍恒不通过，本切片不产生任何选择能力。
- 失败回一五个稳定码之一（`invalid-request` / `unsupported-scope` / `host-mismatch` /
  `source-mismatch` / `instance-not-attested`），不泄露内部状态。

## 验收

```bash
npx vitest run packages/shared/src/plugin-platform-selection-handover.test.ts
npx vitest run packages/shared/src/picode-protocol/native-plugin-platform-selection.test.ts
npx vitest run packages/services/src/picode-agent/nativePluginPlatformSelection.test.ts
npx vitest run packages/services/src/picode-agent/nativePluginPlatformHandover.test.ts
npx vitest run packages/services/src/picode-agent/nativePluginAttachment.test.ts
npx vitest run packages/desktop/src/host/nativePluginPlatformSelection.test.ts
npx vitest run packages/desktop/src/host/nativePluginPlatformSelectionService.test.ts
npx vitest run packages/client/src/remoteServiceAccess.nativePluginSelection.test.ts
npx vitest run packages/ui/src/plugin-host-services/pluginPlatformSelectionBridge.test.ts
pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-platform-selection.test.ts
npx tsc -b packages/shared packages/services packages/desktop/tsconfig.host.json
npx oxlint packages/shared/src/plugin-platform-selection-handover.ts \
  packages/shared/src/picode-protocol/native-plugin-platform-selection.ts \
  packages/services/src/picode-agent/nativePluginPlatformSelection.ts \
  packages/services/src/picode-agent/nativePluginPlatformHandover.ts \
  packages/desktop/src/host/nativePluginPlatformSelection.ts \
  packages/desktop/src/host/nativePluginPlatformSelectionService.ts \
  packages/ui/src/plugin-host-services/pluginPlatformSelectionBridge.ts
```

覆盖项：

- 票据：`issued` 只回 `{ticketId, source, expiresAt}`；桌面/手机来源配对，Web 与反配来源被拒且不建票据；
  形状不合格按 `invalid-request`；`verify` 失败/抛错不建票据；容量达到上限按 `ticket-capacity` 拒绝。
- 一次性：第二次消费 `ticket-used`；别的附件/代次/工作区/客户端类别按 `attachment-mismatch` 拒绝且不烧掉票据；
  过期按 `ticket-expired`；实例复核失败按 `instance-not-authorized` 且票据被烧掉。
- 回收：`retireAttachment` 只回收该附件且不高于给定代次；`retireInstance` 只回收该实例；`dispose` 后不再签发。
- 交接：桌面路径只交给 Host 读取端口；手机字节与清洗后的展示名进入引用；来源不一致、未认证连接、
  远端工作区（无本地根）都在读取之前拒绝；引用所有者的拒绝/失稳原样上抛为 Host 结果。
- 不泄露：`selected` 回执序列化后不含票据、绝对路径、工作区 key 或存储键；交接帧里
  `workspaceKey` / `clientKind` / `pluginId` 等字段按 `unexpected-field` 拒绝。
- 隔离合成器：作用域来自 facade 与附件工作区；真实临时工作区可读、越界被拒、
  字节可从引用所有者读回；`dispose` 后票据与引用都不可用。
- CLI 复核端口：签发只接受实例句柄，票据绑定的是票据帧回执的 `bindingId` / `bindingGeneration`
  （调用方给不了）；票据帧拒绝时按 `not-authorized` 不建票据；交接帧拒绝时按
  `instance-not-authorized` 且票据一起消失。
- 私有 facade 方法：两条帧只发到该工作区已登记附件的 owner client，连接身份由端口注入且不带
  `workspaceKey`；没有登记、端口已关闭或帧失败回答 `instance-not-attested`，不发第二份状态。
- 端口组合：同一工作区只组合一次，`hostId` 只来同一次 attach 回执；附件不可用或未交付标识时不
  生成合成器；端口 `dispose()` 后票据与引用都不可用，且重复调用幂等。
- 选择服务：`ticket` 不接 `source`（由设备表决定），不接 `hostId`/附件/代次/客户端类别（多写即
  `invalid-request`）；Web 客户端与远端 workspace 被拒且不建票据；该工作区 attach 失败按
  `not-authorized`；交接把端口 facade 的连接身份带进票据所有者，回执是共享 `select-file` 码
  （不泄露路径、工作区 key、票据）；`dispose()` 后两个命令都按 `disposed` 拒绝。
- 客户端执行切片：桌面用 `IPlatformService.selectFile()`（取消不上交帧）；手机只选一个本机文件、
  先比 `size` 再读一次、超限不读；Web/远端 workspace/缺服务时不产出选择端口（可用性保持
  `false`）；同一闭包第二次交接在本地按 `reference-unknown` 拒绝且不发出帧；票据拒绝与交接回执
  都不被重新归类。
