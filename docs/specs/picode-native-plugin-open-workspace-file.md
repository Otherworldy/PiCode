# 原生插件受控打开工作区文件

## 目的

OpenSpec `add-native-plugin-platform` 4.6 要求「接入受控资源打开」。此前的切片已经把三段接好：共享受控平台意图
（[客户端平台意图](picode-native-plugin-client-platform-intents.md)）、受管文件引用
（[受管文件引用](picode-native-plugin-host-file-references.md)）、一次性票据与私有交接
（[选择票据与交接](picode-native-plugin-platform-selection-handover.md)）。缺的是「引用签发之后怎么再打开」：

- `select-file` 交付的引用只有 `{referenceId, source, displayName}`，没有可打开的目标；
- 打开必须落在**同一份**已认证附件与工作区上，不能靠客户端再报一次路径；
- 打开是另一项能力：持有 `platform.select-file` 不等于允许驱动系统默认应用。

本条把这三件事落成一份私有、短暂的元数据与一次执行期复核，且不新增第二份引用状态。

实现文件：

| 文件                                                                       | 职责                                                       |
| -------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `packages/services/src/picode-agent/nativePluginFileReferencesContract.ts`  | 打开端口、实例身份、结果类型与上限，没有状态               |
| `packages/services/src/picode-agent/nativePluginFileReferences.ts`          | 引用所有者：私有根/相对路径、执行期复核与打开结果          |
| `packages/services/src/file/nativePluginWorkspaceFilesAccess.ts`            | 既有工作区文件系统边界：`resolveRegularFile()` 与文件身份  |
| `packages/services/src/file/nativePluginFileReferenceStorage.ts`            | Node 适配器：读取时回报锚定根、相对路径与文件身份          |
| `packages/services/src/picode-agent/nativePluginPlatformHandover.ts`        | 交接时把**CLI 解析出的实例身份**交给引用所有者             |
| `packages/shared/src/plugin-platform-selection-handover.ts`                | 私有打开帧的形状、通道命令与稳定码                         |
| `packages/shared/src/picode-protocol/native-plugin-platform-selection.ts` | 打开授权帧 `nativePlugin/openWorkspaceFileAuthorization` 的 wire 契约 |
| `apps/picode-cli/packages/plugin-sdk/src/native-ui/catalog.ts`             | 独立能力 `platform.open-workspace-file` |
| `apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-platform-selection.ts` | 私有帧 `attestOpen`：复核同一页面声明、Host 标识、活绑定、附件代次与独立授权 |
| `packages/services/src/picode-agent/nativePluginSelectionAttestation.ts`   | 端口 facade 转发打开授权帧                                       |
| `packages/desktop/src/host/nativePluginPlatformSelection.ts`               | 桌面合成器：附件绑定 → 引用所有者，注入独立打开授权（CLI 复核帧） |
| `packages/desktop/src/host/nativePluginPlatformSelectionService.ts`        | 每条附件的 `open` 命令：身份只来自端口 facade              |

## 唯一所有者与私有元数据

```text
handover（已由 CLI 复核过的实例身份）
  → references.issueWorkspaceFile({scope, workspaceRoot, path, instance})
       ├─ workspaceFiles.read({workspaceRoot, path, maxBytes})   ← 唯一接触绝对路径的地方
       │    └─ 回报：字节、展示名、锚定根、相对路径、文件身份(dev/ino)
       └─ records.set(referenceId, {scope, instance, openTarget, blobId, …})

openWorkspaceFile({scope, referenceId, instance句柄})
  → records（唯一所有者）逐项复核：作用域、代次、过期、来源、实例
  → authorizeOpen(scope, instance, referenceId)                  ← 独立打开授权
  → workspaceFiles.resolveForOpen({workspaceRoot, relativePath}) ← 执行期重新锚定与复核
  → 根与 dev/ino 必须与签发时一致
  → 交付前仍是同一条有效引用记录 → {workspaceRoot, path}
```

- 引用记录只存在当前 Host 进程内：`openTarget`（锚定根 + POSIX 相对路径 + 文件身份）与实例身份都不落盘、
  不广播、不跨 Host 复制。存储仍只保存字节，键仍是不透明 `blobId`。
- 记录里**没有客户端给的路径**：`path` 只在 `issueWorkspaceFile()` 与 `resolveForOpen()` 的入参里出现，
  由 Host 从已认证客户端交上来的选中项与自己的绑定工作区给出。
- 展示名、字节、过期与容量语义不变，全部沿用既有所有者。
- 文件解析是异步的。交付路径前必须在同一所有者中再次确认引用未被回收、未过期且仍是原记录；
  否则沿用引用失效回执，不把迟到的路径交给客户端。

## 打开的门（缺一即拒）

| 门             | 来源                                                     | 失败结果                                     |
| -------------- | -------------------------------------------------------- | -------------------------------------------- |
| 作用域         | `hostId` / `attachmentId` / `connectionGeneration` / `clientKind` / `workspaceKey` | `missing` / `scope-mismatch` 或 `generation-stale` |
| 代次           | 与 `read()` 同一套代次水位                               | `missing` / `generation-stale`               |
| 过期           | `PLUGIN_FILE_REFERENCE_LIMITS.ttlMs`                     | `missing` / `expired`（同时回收字节）        |
| 来源           | 引用必须是 `workspace`                                   | `rejected` / `reference-not-openable`        |
| 实例           | 签发时 CLI 解析出的 `{pluginId, instanceId, surface}`    | `rejected` / `open-not-authorized`           |
| 打开授权       | 注入的 `authorizeOpen`；缺注入、抛错、非 `true` 一律拒绝 | `rejected` / `open-not-authorized`           |
| 元数据         | 记录里有 `openTarget`，适配器实现 `resolveForOpen`       | `rejected` / `reference-not-openable`        |
| 真实路径       | 执行期重新锚定根、逐段拒绝链接、要求普通文件             | `rejected` / `target-*`                      |
| 身份一致       | 锚定根与 `dev`/`ino` 必须等于签发时                      | `rejected` / `target-path-replaced`          |

- `authorizeOpen` 与 `authorize` 是两个端口：前者只决定「这条引用此刻能不能被打开」，后者仍是「这条连接还能不能
  签发/读取引用」。生产合成器注入的 `authorizeOpen` 是这条私有 CLI 复核帧（见下一节）；帧本身要求独立的
  `platform.open-workspace-file` 授予，目录未宣告可用时一律不授权（fail closed）。
- 文件系统不提供 inode（`dev`/`ino` 为 0）时 `openTarget.identity` 为 `null`，打开按
  `reference-not-openable` 拒绝：无法证明「还是同一份文件」就不打开。
- 执行期复核复用既有 `createWorkspaceFilesAccess()`：根 `realpath` 一次、逐段 `lstat` 拒绝符号链接、
  只接受普通文件、打开句柄后 `fstat` 比对 inode。本切片不新写一套 `startsWith` 边界。

## 打开授权（独立能力与执行期复核）

打开是另一项能力，`platform.select-file` 不隐含它。生产路径上「能不能打开这条引用」由一次**私有 CLI 复核帧**
回答，而不是由 Host 自己缓存授权：

```text
openWorkspaceFile({scope, referenceId, instance句柄})
  → records 逐项复核（作用域、代次、过期、来源、实例）
  → authorizeOpen(scope, instance, referenceId)          ← 引用所有者的独立授权端口
       └─ 桌面合成器注入的实现：
            Host → CLI  nativePlugin/openWorkspaceFileAuthorization
                         {hostId, connection, instance身份}      ← 没有 referenceId、没有路径
              ├─ hostId === runtime.hostId
              ├─ 本机作用域（远端 workspace 不通过）
              ├─ clientKind === "desktop"（手机/Web 到不了工作区宿主）
              ├─ 活实例：readBinding(bindingId) + 代次 + 同一附件代次
              ├─ verifyBinding()（撤权、重装、租约轮换）
              └─ 目录 `platform.open-workspace-file` 可用 + 逐目标授权（临时绑定，立即归还）
            → {status:"authorized"} | {status:"rejected", reason}
  → resolveForOpen(...)                                  ← 只有授权通过才触盘
```

- **能力 ID 独立**：`PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY`（`platform.open-workspace-file`）进入公开
  目录，与 `platform.select-file` 同为 `scope: "workspace"`、`access: "read"`，两条互不隐含。
- **帧里没有引用与路径**：`referenceId` 留在 Host 与引用记录里，CLI 只回答「这条连接上的这个实例此刻是否被允许
  驱动工作区宿主的系统默认应用」。传进沙箱的载荷里没有路径、引用或工作区 key。
- **不新增所有者**：授权仍是 `plugin_capability_grants.json` + `NativePluginAuthority`，实例存亡仍由既有页面/区块/
  面板注册表的绑定回答；本帧签发一次临时绑定、复核、立即归还，不留墓碑、不缓存结论。
- **单独端口**：`authorizeOpen` 与票据/交接的 `verify` 是两个端口，前者只在打开时调用一次，且在解析文件系统之前。
- **同一页面声明**：打开授权在既有页面登记中重查句柄和冻结的绑定代次，且只允许同一个 `app.page` 自己声明此能力；
  同包的另一个页面或插件级授予不能替代声明。打开页回执也只在该声明、可用目录和逐目标授予同时成立时投影此意图。

## 结果

| 情形                                | 结果                                                                    |
| ----------------------------------- | ----------------------------------------------------------------------- |
| 全部门通过                          | `opened` + 引用、锚定工作区根、绝对路径、过期时间                        |
| 未知引用                            | `missing` / `unknown`                                                   |
| 已过期                              | `missing` / `expired`，同时删除记录与字节                                |
| 作用域/代次不符                     | `missing` / `scope-mismatch` 或 `generation-stale`                      |
| 来源不是工作区                      | `rejected` / `reference-not-openable`                                   |
| 实例不符或打开授权未通过            | `rejected` / `open-not-authorized`                                      |
| 越界、符号链接、目录、缺失          | `rejected` / `target-outside-workspace` / `target-not-regular-file`     |
| 根或文件身份与签发时不同            | `rejected` / `target-path-replaced`                                     |
| 解析端口缺失或抛错                  | `rejected` / `reference-not-openable` 或 `target-unreadable`            |

`opened` 的绝对路径只交给**当前已认证客户端**，用于调用既有的 `IPlatformService.openExternalFile()`；
它不进插件帧，也不写进存储。插件可见的回执仍是共享 `open-workspace-file` 的稳定码（由客户端半段投影）。

## 私有帧

`packages/shared/src/plugin-platform-selection-handover.ts` 追加一条命令与一份载荷，形状与既有票据/交接同口径：

| 方向                  | 命令                                                     | 载荷                                                              |
| --------------------- | -------------------------------------------------------- | ----------------------------------------------------------------- |
| 已认证客户端 → Host   | `PLUGIN_PLATFORM_SELECTION_CHANNEL_COMMANDS.open`（`open`） | `{workspace, instance句柄, referenceId}`                          |

- `referenceId` 沿用共享不透明引用形状（base64url，16–128 字符），既不是路径也不是 URL。
- 载荷里没有 `path`、`workspaceKey`、附件、连接代次、`bindingId`、来源或客户端类别：这些只能由 Host 从真实连接与
  引用记录推导。
- Host 结果 `PluginPlatformOpenHostResult` 有三种：`resolved`（带引用、锚定根与路径）、
  `unavailable`（`workspace-host-requires-desktop-client`）、`rejected`。
- 已认证客户端代理用严格 schema 复核请求与回执。解析成功还要求 `resolved.reference` 是同一个引用、来源为
  `workspace`；多余路径字段、错配引用与未知结果码都不进入平台执行层。

客户端的系统打开适配器只在真实确认、当前文档有效且平台具备工作区打开能力时请求 Host。Host 复核后，适配器
用现有平台端口检查目标确实在 **Host 锚定的根**内，并在交给系统前消费一次性手势。文件身份与工作区归属仍由
Host 证明；客户端不把原始工作区路径与 canonical 根做字符串等值比较。配对 Web 不请求解析，直接返回
`workspace-host-requires-desktop-client`。页面在等待中关闭时不打开文件；结果仅含公共状态码，不含路径、引用或系统错误文案。

隔离页使用版本 1 的 `openWorkspaceFileRequest`，载荷只能是 `requestId` 与 `referenceId`，并转移一个专用 `MessagePort`。
确认条显示当前文档最近收到的工作区选择回执中的 Host 展示名，最多保留 64 条展示记录；该记录不授予权限，不跨文档。
未知或已从展示记录清除的引用不会显示确认条。取消按 `gesture-missing` 结算，只有宿主真实按钮点击进入执行层。
开文件结果 `openWorkspaceFileResult` 只在本次请求端口结算一次；文档替换、关闭或卸载收回端口，不交付迟到结果。

## 产品验收范围

见 [无 MCP ZIP 双端实测](../../openspec/changes/add-native-plugin-platform/open-workspace-file-acceptance.md)。本期不接入 URL 打开，也不为远端工作区、独立 Web 或配对客户端执行系统文件打开。

## 验收

```bash
npx vitest run packages/services/src/picode-agent/nativePluginFileReferences.test.ts
npx vitest run packages/services/src/file/nativePluginFileReferenceStorage.test.ts
npx vitest run packages/services/src/picode-agent/nativePluginPlatformHandover.test.ts
npx vitest run packages/services/src/picode-agent/nativePluginAttachment.test.ts
npx vitest run packages/desktop/src/host/nativePluginPlatformSelection.test.ts
npx vitest run packages/desktop/src/host/nativePluginPlatformSelectionService.test.ts
npx vitest run packages/shared/src/picode-protocol/native-plugin-platform-selection.test.ts
pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-platform-open.test.ts
pnpm exec tsx --test apps/picode-cli/packages/plugin-sdk/src/native-ui/catalog.test.ts
npx tsc -b packages/services packages/desktop/tsconfig.host.json
```

覆盖项：

- 打开成功：桌面工作区引用 → `opened`，`path` 落在锚定根内，`workspaceRoot` 是锚定后的根；结果里的引用与
  `read` 一样不含路径以外的内部元数据（记录、存储键）。
- 独立授权：未注入 `authorizeOpen`、返回 `false`、抛错都不打开；注入后只调用一次，且在解析文件系统之前。
- 实例绑定：别的 `pluginId` / `instanceId` / `surface` 打开同一引用按 `open-not-authorized` 拒绝；客户端不能自报
  `bindingId` 或代次（载荷里没有这两个字段）。
- 失效：过期、换代、来源为 `client-device`、根被替换、文件被替换（`dev`/`ino` 变化）都拒绝且不返回路径。
- 真实临时工作区：普通文件可打开；越界路径、符号链接、目录、缺失文件都被拒绝；`resolveForOpen` 只接受相对路径。
- 配对手机：服务命令在签发/解析之前结算 `workspace-host-requires-desktop-client`，不调用引用所有者。
- 打开授权：桌面合成器注入的 `authorizeOpen` 只调用一次、在解析文件系统之前；CLI 复核要求独立的
  `platform.open-workspace-file` 授予，`platform.select-file` 的授予不能替代它；目录未发布时不授权
  且不签发临时绑定；别的 `pluginId` / 实例 / 绑定代次 / 附件代次 / 撤权 / 远端作用域 / 非桌面客户端都拒绝。
- 私有帧：`nativePlugin/openWorkspaceFileAuthorization` 只承载 `{hostId, connection, instance身份}`；多写
  `referenceId`、`path`、`workspaceKey`、`bindingId` 等字段整帧拒绝；该方法名不是 MessagePort channel。
