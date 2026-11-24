# 原生插件文件选择：后端前置核验（活实例与 Host 标识）

## 目的

[一次性票据与私有 Host 交接](picode-native-plugin-platform-selection-handover.md) 把 `select-file`
拆成票据/交接（已有）与六项生产接线缺口。本条只补其中两项的**后端前置**：

- 票据 `verify` 需要的「这次选择仍属于同一个**活着的插件实例**」，且绑定代次未变；
- 同一判断需要的 **Host 标识**（与 `NativePluginAuthority` 同源的 `hostId`）。

前置复核本身只提供实例证明。生产目录在[隔离页手势接入](picode-native-plugin-page-select-file.md)经双端验收后发布 `platform.select-file`。

同一模块补上了第 1 步判断值的交付通道：成功 attach 的附件回执现在携带本 Host 的 `hostId`，
窗口 Host 因此只有一个来源（见「附件回执交付 Host 标识」）。

实现文件：

| 文件                                                                                                | 职责                                                                                          |
| --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `apps/picode-cli/packages/plugin-sdk/src/native-ui/catalog.ts`                                      | 目录登记 `platform.select-file`（`scope: "workspace"`，`access: "read"`） |
| `apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-platform-selection-verify.ts` | 纯判断：Host 标识 + 活实例 + 绑定代次 + 连接代次 + 逐目标授权                                 |
| `apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-platform-selection.ts`        | 两条私有帧的 CLI 侧复核：形状 → 本 Host → 本机作用域 → 来源配对 → 实例登记 → `verify`         |
| `apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-instances.ts`            | `readSelectionInstance()`：页面/区块实例的当前绑定（只读，不签发、不代替授权）                |
| `apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-panel-runner.ts`              | `readSelectionInstance()`：面板实例打开时冻结的展示绑定                                       |
| `apps/picode-cli/packages/bootstrap/src/picode-protocol/server.ts`                                  | 在会话驻留租约之前分派两条帧；实例读取口与运行时 authority 在这里注入                         |
| `packages/shared/src/picode-protocol/native-plugin-platform-selection.ts`                           | 两条帧的 wire 契约：帧里只有实例句柄/身份与已认证连接，没有票据与选中项                       |
| `packages/shared/src/picode-protocol/native-plugin-attachment.ts`                                   | `ok` 回执的可选 `hostId` 字段；带与不带都能解析（向后兼容）                                   |
| `apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-attachment.ts`                | attach 成功回执填 `runtime.hostId`                                                            |
| `packages/services/src/picode-agent/nativePluginAttachment.ts`                                      | 端口 facade 把回执里的 `hostId` 原样交给 `attachWorkspace()` 的结果                           |

## 唯一所有者

```text
窗口 Host（票据 issue / consume）
  → verify({hostId, connection, instance})            ← 布尔答案，无状态、无表
      ├─ hostId === runtime.hostId                    Host 标识：只有一个来源
      ├─ clientAttachments.readConnectionGeneration(附件) === connectionGeneration
      ├─ authority.readAttachment(附件 id)            已认证连接的当前附件
      ├─ authority.readBinding(bindingId)             实例存活：关闭即释放
      ├─ binding.pluginId / generation / attachment    逐项相等
      ├─ authority.verifyBinding(binding)             撤权、重装、附件换代、租约轮换
      └─ 目录可用 + 逐目标授权（临时绑定，立即归还）
```

- **不新建实例表**：页面、区块与面板实例本来就各持一份 `NativePluginBinding`，关闭时由
  `NativePluginPageInstances.teardown()` / `NativePluginPanelRunnerInstances.teardown()` 释放。
  `readBinding(bindingId)` 读不到就是实例已经没了，`verifyBinding()` 抛错就是绑定不再成立。
  `instanceId` 与 `surface` 是现有登记里的句柄与来源，不是身份凭据，本模块不按它们建表。
- **绑定代次就是身份代次**：`bindingGeneration` 必须等于 `NativePluginBinding.generation`；
  重新签发、重装与重连都会前进，旧票据因此自然失效。
- **连接身份只认 Host 派生**：`attachmentIdFor(连接 id, 工作区)` 与 `readConnectionGeneration()`
  是既有附件私有帧的同一套推导，帧里没有可以覆盖附件、工作区或客户端类别的字段；远端工作区
  与未知客户端类别直接不通过。
- **授权只有一份**：`platform.select-file` 的授予状态仍只有 `plugin_capability_grants.json`
  与 `NativePluginAuthority`。这里签发一次临时绑定、复核、立即归还；不缓存、不落盘、不留墓碑。

## 判断顺序（任一失败即不通过）

| 顺序 | 事实                                                    | 失败含义                           |
| ---- | ------------------------------------------------------- | ---------------------------------- |
| 1    | `hostId` 非空且等于本 Host                              | 附件回执来自别的 Host 或已换代     |
| 2    | 实例形状：非空 id、已知渲染面、正整数绑定代次           | 伪造或越界的帧                     |
| 3    | 连接形状：非空连接 id、正整数代次、已知类别、本机工作区 | 伪造或远端作用域                   |
| 4    | 目录 `platform.select-file` 存在且 `supported: true`    | 宿主尚未装配该能力 |
| 5    | 连接代次是该附件的当前代次                              | 重连、已关闭或从未登记             |
| 6    | 附件已认证、属于本 Host、类别一致                       | 附件换代或跨 Host                  |
| 7    | 绑定存在、本 Host、同 `pluginId`、同代次、同附件代次    | 实例已关闭，或换成了另一个实例     |
| 8    | `verifyBinding()` 不抛错                                | 撤权、重装、作用域租约轮换         |
| 9    | 逐目标授权：临时签发 `platform.select-file` 并复核通过  | 该插件未获授予，或该能力未装配     |

函数只返回布尔值：缺字段、抛错与形状不合格都不外抛，票据因此不会被签发。

## 目录登记与可用性

`PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY`（`platform.select-file`）进入公开目录，与
`workspace.files.read` 同为 `scope: "workspace"`、`access: "read"`。

- 有完整装配的构建将它标为可用。核验仍要求当前附件、活实例、来源和逐目标授权。

## 附件回执交付 Host 标识（已落地）

第 1 步的判断值只能来自 Host 自己：插件帧里没有 `hostId`，请求帧自报也会被 schema 整帧拒绝。
唯一的交付通道是成功 attach 的回执：

```text
CLI attach 成功
  → {status:"ok", hostId: runtime.hostId}         NativePluginRuntimeAuthority 唯一的 hostId
  → 共享 schema：hostId 可选                      旧的 {status:"ok"} 回执仍然合法
  → 窗口 Host 端口 facade：{status:"attached", hostId}
       └─ 与 attach 结论同一份结果，不留第二份状态
```

- **只有 attach 成功才带**：`detach` 与全部 `error` 回执保持原形状。`hostId` 缺失表示旧 CLI
  或尚未交付，读方按「未知」处理：不回填默认值，也不沿用上一次的值。
- **向后兼容**：`zcodeNativePluginAttachmentResultSchema` 的 `ok` 分支把 `hostId` 声明为可选
  非空字符串，同一 schema 因此同时解析「带」与「不带」两种回执；空白或非字符串仍被拒，
  额外字段照旧整帧拒绝。
- **没有第二份来源**：facade 的 `attachWorkspace()` 只把同一次回执里的 `hostId` 放进它的结果，
  不新增字段、表或缓存；每个工作区的结论仍是既有的那一份 attach 结果。
- **已有唯一消费方**：窗口 Host 的 `createNativePluginPlatformSelectionForAttachment()` 在
  `forWorkspace(workspace)` 里 await 同一次 `attachWorkspace()`，把结果里的 `hostId` 直接填进
  桌面合成器的 `facade.hostId`（见 [交接切片](picode-native-plugin-platform-selection-handover.md)
  的「生产接线（已落地）」）。它不存第二份标识，也不沿用上一次的值。

## 私有帧注册与派发（已落地）

两条帧只需要复核，不需要自己保存任何状态；它们的唯一入口在 CLI 的既有私有帧分派处：

```text
Host → CLI  nativePlugin/selectionTicket          {hostId, connection, instance句柄, source}
  → zcodeProtocolMessageSchema（方法名已在 zcodeProtocolMethods 里）
  → server.handleRequest（与附件/面板/页面同级，在会话驻留租约之前）
  → readInstance(query)   页面/区块 → NativePluginPageInstances.readSelectionInstance
                          面板     → NativePluginPanelRunnerInstances.readSelectionInstance
  → verify({hostId, connection, instance})         createNativePluginPlatformSelectionVerify
  → {status:"attested", instance} | {status:"rejected", reason}

Host → CLI  nativePlugin/handoverSelectedFile    {hostId, connection, instance身份, source}
  → 同一套形状、本 Host、本机作用域、来源配对 → 直接 `verify`（不读实例登记）
  → {status:"attested"} | {status:"rejected", reason}
```

- **注册**：`nativePluginSelectionTicket` / `nativePluginHandoverSelectedFile` 已经在
  `zcodeProtocolMethods` 里（与共享常量为同值），而且**不**注册成 MessagePort channel：
  Renderer 与插件页面都没有这两个入口。
- **元数据只有一份**：`readInstance` 用的附件 id 与工作区 key 由 `attachmentIdFor()` 与
  `workspaceKey()` 从连接重算，读取口只回答「这条连接的当前实例是哪一个」；运行时 authority
  由 `this.context.nativePluginRuntime` 给出，不另存 hostId 或绑定。
- **拒绝码只有五个**：`invalid-request`（形状，含票据/选中项/多写字段）、`unsupported-scope`（远端工作区）、
  `host-mismatch`、`source-mismatch`、`instance-not-attested`（实例、活绑定、附件代次、目录未
  装配与逐目标授予共用同一个码）。
- **不旁路任何授权**：两条帧都不是选择器，不下发票据、不读文件、不产生引用；`attested` 只是
  Host 签发/消费自己那张票据的前置条件。
- **不绕过串行队列**：与附件帧同一条 FIFO，不新增旁路名单（页面设置帧的旁路只为其注册表的
  同步排序而存在）。

## 授权映射（已落地）

两处注入端口与两条帧的对应关系现在定下来了，映射的唯一事实来源是 CLI 复核结果：

| 注入端口         | 由哪条帧回答                        | 用在哪                                                              |
| ---------------- | ----------------------------------- | ------------------------------------------------------------------- |
| 票据签发身份解析 | `nativePlugin/selectionTicket`      | `issue()`：句柄 → 当前绑定身份（`bindingId` / `bindingGeneration`） |
| 票据所有者复核   | `nativePlugin/handoverSelectedFile` | `consume()`（读选中项之前）以及票据所有者自己的签发复核             |

原来重复回答同一批事实的 `isInstanceLive()` 与 `authorize({scope, instance, source})` 两个端口
已删除：实例存活、绑定代次、附件与连接代次、`platform.select-file` 能力与逐目标授予都只由 CLI
回答，Host 侧不缓存实例权威、也不另存一张实例表。

## 本切片之外（仍缺所有者）

桌面窗口的根 MessagePort 与配对 Web 的 WebSocket 连接可建立附件文件选择代理。独立 Web 与远端工作区连接没有此代理。代理只透传工作区、实例句柄或交接数据给该附件的 Host 服务。打开选择器仍需声明动作与真实手势。

1. **bridge 注入**：桌面连续流与配对手机可恢复流各自把交接端口放进 `fileSelection.handover` 闭包
   （`PluginScopedPlatformFileHandover`）；取消时不上交帧，也不产生引用。桌面选择框复用现有
   `IPlatformService.selectFile()`，真实手势仍由端口的一次性 `consumeUserGesture` 保证，不在
   Host→CLI 帧上开旁路。
2. **启动清理**：进程崩溃留下的 orphan blob 需要 Host 启动时补一次目录年龄清理（见交接切片的
   第 6 项）。

不属于本切片：插件再次打开/读取引用、多文件选择、拖拽或目录选择、引用持久化、独立 Web 文件选择。

## 验收

```bash
pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-platform-selection.test.ts
pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-platform-selection-verify.test.ts
pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-instances.test.ts
pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-panel-runner.test.ts
pnpm exec tsx --test apps/picode-cli/packages/plugin-sdk/src/native-ui/catalog.test.ts
pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-attachment.test.ts
npx vitest run packages/shared/src/picode-protocol/native-plugin-platform-selection.test.ts
npx vitest run packages/shared/src/picode-protocol/native-plugin-attachment.test.ts
npx vitest run packages/services/src/picode-agent/nativePluginAttachment.test.ts
pnpm typecheck
pnpm lint
```

覆盖项：

- 帧：票据帧回答当前实例身份（`bindingId` / `bindingGeneration` 与 `NativePluginBinding` 同源）；
  交接帧只拿同一份身份复核，不读实例登记；两条帧都只返回 `attested` 或五个稳定拒绝码。
- 帧的前置顺序：形状（含票据、选中项与多写字段）→ 本 Host 标识 → 远端工作区 → 来源配对 →
  实例登记；前置判断不通过时连注册表都不读。
- 帧的授权门禁：目录 `supported: false` 时回答 `instance-not-attested` 且不签发临时绑定；
  已关闭/换实例/换代次/撤权/旧连接代次同样不通过；没有运行时一律 `instance-not-attested`。
- 分派：真实 stdio 服务器在会话驻留租约之前接住两条帧（`createZCodeApp` 不会被调用）；
  两条方法名都不是 MessagePort channel，插件页面与 Renderer 拿不到入口。
- 实例读取口：页面实例：活实例回答绑定身份，伪造句柄、别的插件、别的渲染面、别的连接、
  旧连接代次与关闭后的实例都读不到；面板实例：同一份判断，撤权后立即读不到。
- Host 标识：缺失、为空或属于别的 Host 时不通过；
- 活实例：实例关闭（绑定已释放）、`pluginId` 不符、`bindingGeneration` 不符、绑定属于上一代附件、
  `verifyBinding()` 抛错（撤权/重装/租约轮换）时不通过；
- 连接：连接代次不是当前值、客户端类别不符、远端工作区、未知类别与越界字段时不通过；
- 授权：目录 `supported: false` 时不通过且**不签发**临时绑定；目录可用但目标未授予时不通过；
  授予后通过，且临时绑定在返回前已归还；
- 形状：`null`、缺字段与类型不符的帧只返回 false，不抛错。
- 附件回执：attach 成功回执交付本 Host 的 `hostId`，同一进程的多次 attach 给出同一个值；
  `detach` 与错误回执保持原形状。
- 向后兼容：`{status:"ok"}` 与 `{status:"ok", hostId}` 都能解析，空白 `hostId`、非字符串与
  额外字段仍被拒；请求帧自报 `hostId` 仍按 `invalid-operation` 整帧拒绝。
- facade：新 CLI 的回执让 `attachWorkspace()` 的结果带 `hostId`；旧 CLI 的回执仍是已附着但
  不交付标识，且同一工作区不重复发帧、不另存标识。
