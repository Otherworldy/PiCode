# 原生插件受管文件引用签发（Host 半段）

## 目的

OpenSpec `add-native-plugin-platform` 4.6 的客户端半段（`picode-native-plugin-client-platform-intents.md`）
已经把手势、选择框、边界复核与交接端口接好，但交接端口只拿到选中项，还没有 Host 侧把选中项换成
「可再次读取、不可被插件寻址」的受管引用。本条补的就是这个所有者：

- 桌面选中项来自**绑定工作区内的绝对路径**；Host 重新按真实路径复核边界并读出有界字节。
- 配对手机选中项来自**客户端设备的本机文件**；Host 只接收有界字节，不接收也可不信任客户端给的路径。
- 两条路径最终都落到同一份 Host 存储，返回共享契约里的
  `{referenceId, source, displayName}`：插件看不到路径、句柄、字节或存储键。

本条不接 UI、不改 `IPlatformService.selectFile()`、不新增插件能力目录项，也不实现
`nativePlugin/...` 私有帧或 Renderer service channel。生产接线见文末「剩余接线」。

实现文件：

| 文件                                                                    | 职责                                                                    |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `packages/services/src/picode-agent/nativePluginFileReferences.ts`      | 引用所有者：作用域、代次、TTL、字节上限、容量与读出                     |
| `packages/services/src/file/nativePluginFileReferenceStorage.ts`        | Node 适配器：工作区真实路径读取与 `tmp/plugin-file-references` 字节存储 |
| `packages/services/src/picode-agent/nativePluginFileReferences.test.ts` | 所有者验收：来源、取消式拒绝、代次隔离、TTL、容量、无路径回传           |
| `packages/services/src/file/nativePluginFileReferenceStorage.test.ts`   | 适配器验收：真实临时工作区、越界/链接/目录/超限、存储读写与删除         |

## 唯一所有者

```text
select-file 交接（Host 注入的已认证附件 scope）
  → authorize(scope)                         ← 读取选中项之前
  → 读取选中项（工作区 reader / 手机字节）
  → 校验上限与容量
  → storage.put(bytes) -> blobId
  → authorize(scope)                         ← 交付引用之前；失败回收刚写入的 blob
  → records.set(referenceId, record)         ← 本进程内唯一状态
  → { referenceId, source, displayName }

read / retire / sweepExpired
  → records（唯一所有者）→ storage.read/remove
```

- 引用记录只存在当前 Host 进程内，不落盘、不广播、不跨 Host 复制。Host 重启后旧引用一律无效，
  与「受管引用是本次连接内可再次读取的凭据」一致。
- 存储只保存字节，不保存绝对路径；记录只保存 scope、`blobId`、来源、展示名、字节数与过期时间。
- 没有定时器：发出、读出、回收、`sweepExpired()` 时顺手清理过期项；数量上限保证长期存活进程
  不会因为历史选择无限增长。

## 作用域与来源

| 客户端 | 来源           | 入口                   | 选中项输入                               | 引用 `source`   |
| ------ | -------------- | ---------------------- | ---------------------------------------- | --------------- |
| 桌面   | 绑定工作区文件 | `issueWorkspaceFile()` | `workspaceRoot` + 绝对 `path`（Host 侧） | `workspace`     |
| 手机   | 客户端本机文件 | `issueClientFile()`    | `displayName` + 有界 `Uint8Array`        | `client-device` |
| Web    | 不支持         | —                      | 两个入口都拒绝                           | —               |

- `scope` 由 Host 从已认证连接推导，包含 `hostId`、`attachmentId`、`connectionGeneration`、
  `clientKind` 与 `workspaceKey`。它不是插件载荷字段；本模块不接受插件自报的身份。`hostId` 与
  `NativePluginAuthority` 的 Host 标识同源，`attachmentId` / 代次 / 工作区取自已登记附件。
- `clientKind` 必须与入口配对：桌面只能发工作区引用，手机只能发客户端设备引用，Web 一律
  `source-mismatch`。这条约束与共享设备表一致，避免把手机本地文件伪装成桌面工作区路径。
- `workspaceKey` 必须非空并按 `workspaceIdentity?.trim() || workspacePath` 原样比较；本模块不
  重新归一化路径，避免两个不同工作区被认成一个。
- `authorize(scope)` 是唯一授权入口，必须由 Host 注入真实的绑定复核（附件、代次、工作区与
  `select-file` 授权）。缺注入、抛错或返回非 `true` 都按未授权处理：读取前拒绝不读字节，
  交付前拒绝会回收已写入的 blob，不返回引用。

## 工作区来源

- 绝对路径只出现在 Host 内部：Node 适配器把它转换成工作区相对 POSIX 路径，再交给既有
  `nativePluginWorkspaceFilesAccess`。后者锚定工作区根的 `realpath`、逐段拒绝符号链接、要求
  普通文件，并在打开后核对 inode，复用同一套边界而不是再写一份 `startsWith`。
- `workspaceRoot` 与 `workspaceKey` 的对应关系由 Host 在注入时保证：key 可能是远端 identity，
  不是路径，所以所有者不做两者之间的路径比较，也不接受插件提供的根。
- 读取前按文件大小拒绝 `> maxBytes`；读取长度固定为已校验的大小，读回长度不一致按
  `target-unreadable` 失败，避免把被替换/截断的文件当成完整选中项。
- 展示名取绝对路径的 basename，再由所有者清洗：去控制字符、去分隔符、截断到共享
  `PLUGIN_SCOPED_PLATFORM_DISPLAY_NAME_MAX_CHARS`，空名回落 `selected-file`。

## 上限与生命周期

```ts
PLUGIN_FILE_REFERENCE_LIMITS = {
  maxBytes: PROTOCOL_V4_LIMITS.attachmentMaxBytes, // 20 MiB
  ttlMs: PROTOCOL_V4_LIMITS.attachmentUnreferencedTtlMs, // 24h
  maxReferences: 64,
  maxTotalBytes: PROTOCOL_V4_LIMITS.attachmentUploadMaxStagedBytes, // 64 MiB
};
```

- 单文件上限与既有附件上传相同（20 MiB），超过按 `target-too-large`（工作区）或
  `file-too-large`（客户端设备）拒绝，不截断、不静默降级。
- 引用寿命上限与「未引用附件」一致（24h）。过期项在下次发出/读出/回收时删除，字节同时清理；
  过期读出返回 `missing + expired`，不返回空字节或旧内容。
- 记录总数与字节总量都有上限。达到上限按 `reference-capacity` 拒绝，不淘汰仍有效的旧引用；
  调用方必须先 `retireAttachment()` 或用更小的选择，避免「新的成功、旧的悄悄失效」。
- 同一 `attachmentId` 的 `connectionGeneration` 单调前进：新代次发出引用时删除旧代次的记录与
  字节；旧代次再发出按 `attachment-generation-stale` 拒绝。断开/配对轮换调用
  `retireAttachment({ attachmentId, connectionGeneration })`；代次更旧的迟到关闭只清理不高于
  自己的记录，不撤销新连接的引用；代次更高的迟到关闭只记关闭水位，不撤销当前连接：当前代次仍可
  读、仍可签发，但该关闭代次本身不能再用它签发。

## 结果

发出：

| 情形                       | 结果                                                                |
| -------------------------- | ------------------------------------------------------------------- |
| 选中并写入成功             | `issued` + `{referenceId, source, displayName}` + 过期时间          |
| 客户端类别与来源不配对/Web | `rejected` / `source-mismatch`                                      |
| scope 形状不合格           | `rejected` / `invalid-scope`                                        |
| 旧连接代次                 | `rejected` / `attachment-generation-stale`                          |
| 授权复核失败               | `rejected` / `attachment-not-authorized`                            |
| 工作区路径越界/非普通文件  | `rejected` / `target-outside-workspace` / `target-not-regular-file` |
| 文件超限                   | `rejected` / `target-too-large` / `file-too-large`                  |
| 记录数或总字节达到上限     | `rejected` / `reference-capacity`                                   |
| 读取选中项失败             | `failed` / `source-read-failed`                                     |
| 写存储失败                 | `failed` / `storage-write-failed`                                   |
| 引用 ID 生成失败           | `failed` / `reference-id-unavailable`                               |

读出与回收：

| 情形                          | 结果                                               |
| ----------------------------- | -------------------------------------------------- |
| 仍在有效期内且 scope 完全一致 | `read` + 引用、字节、字节数、过期时间              |
| 未知引用                      | `missing` / `unknown`                              |
| 已过期                        | `missing` / `expired`，同时删除记录与字节          |
| 附件/工作区/代次不一致        | `missing` / `scope-mismatch` 或 `generation-stale` |
| 读出前授权复核失败            | `rejected` / `attachment-not-authorized`           |
| 存储读失败或长度不一致        | `failed` / `storage-read-failed`                   |

`issued` / `read` 的公开部分永远只有共享 schema 的 `{referenceId, source, displayName}` 与时间、
字节数；序列化后不含绝对路径、工作区 key、存储键或客户端句柄。`issued.expiresAt` 与
`read.bytes` / `sizeBytes` / `expiresAt` 是 Host 内部元数据，bridge 映射共享帧时必须丢弃，只保留
`reference`。`read` 返回的字节只给 Host 内部使用，不进入插件帧。

## 存储

- 工作区字节与客户端设备字节都写入 `{dataRoot}/tmp/plugin-file-references/`，沿用既有 `tmp`
  暂存根与存储分类；每个 blob 用 Host 生成的 UUID 文件名、`wx` 独占创建、`0600` 权限。
- 存储键只允许 `[A-Za-z0-9_-]`，`read`/`remove` 在拼接前校验；插件永远看不到存储键。
- `put` 只接收已校验不超过上限的字节；`read` 长度必须与记录一致；`remove` 幂等，找不到视为已删除。
- 工作区文件**复制**到该存储而不是长期引用原路径：插件拿到引用后，原文件被修改/删除不会让
  Host 读出另一份内容；同时避免把绝对路径留在长期状态里。

## 验收

```bash
npx vitest run packages/services/src/picode-agent/nativePluginFileReferences.test.ts
npx vitest run packages/services/src/file/nativePluginFileReferenceStorage.test.ts
npx tsc -b packages/services
npx oxlint packages/services/src/picode-agent/nativePluginFileReferences.ts \
  packages/services/src/file/nativePluginFileReferenceStorage.ts
```

覆盖项：

- 桌面工作区选中 → `issued` 且 `source: "workspace"`；工作区 reader 只收到 Host 侧 `workspaceRoot`
  与绝对路径；结果与 `read` 结果序列化后都不含该路径。
- 手机选中 → `issued` 且 `source: "client-device"`；展示名里的分隔符/控制字符被清洗；字节原样
  写入并按上限拒绝。
- 未授权、二次授权失败、Web/来源不配对、空 scope、旧代次与容量上限都不产生引用；二次授权失败
  还会回收已写入的字节。
- 过期、scope 不一致、附件换代/断开后旧引用不可读；新代次发出时旧代次字节被清理；代次更旧的
  迟到回收不影响新引用。
- 真实临时工作区：普通文件可读；`..` 越界、符号链接、目录、缺失文件与超限都被拒绝；blob 读写删
  与非法存储键不越出存储根。

## 剩余接线（本条之外）

后续切片的状态：第 1、3 项已由[一次性票据与私有 Host 交接](picode-native-plugin-platform-selection-handover.md)
及其生产接线落地（交接合成器与端口/工作区组合）；第 2 项的目录项 `platform.select-file` 已登记但
仍 `supported: false`，`authorize` 在生产合成器里改由 CLI 复核帧在消费阶段回答，不再单独注入；
第 5 项的端口回收已接，启动清理仍缺；第 4、6 项仍未接线。

1. **Host 交接入口**：为 Renderer/手机 bridge 提供一个 Host service channel 或私有帧，载荷只能是
   `{source, path|bytes, displayName}` 与已认证附件身份；附件身份由 Host 从连接推导，不能由
   Renderer 自报。该入口调用本模块的 `issueWorkspaceFile()` / `issueClientFile()` 并把
   `issued` 映射成共享 `selected` 回执。
2. **授权注入**：把 `authorize` 接到 `NativePluginAuthority.verifyBinding`（`platform.select-file`
   能力、`workspace` 作用域、当前附件与 `connectionGeneration`）。当前 `@picode/contracts` 还没有
   `platform.select-file` 能力 ID 与目录项，必须先补授权面再接生产入口；不能以「附件已登记」
   代替能力授权。
3. **桌面 bridge**：在 `windowHostAttachmentRegistry` 的端口 facade 里构造 owner（每窗口 Host 一份），
   用 facade 的 `attachmentId` / `connectionGeneration` / `clientKind` 与目标工作区
   `workspaceIdentity?.trim() || workspacePath` 组成 scope；工作区根取该附件绑定的
   `workspacePath`，不要从插件帧读取。
4. **手机 bridge**：`File` 只在本机读取一次，先按 `maxBytes` 检查 `size`，再用受限
   `arrayBuffer()` 转成字节；不把 `File`、object URL、`webkitRelativePath` 或本地路径送进 Host。
5. **回收**：端口关闭/配对轮换调用 `retireAttachment`；`connectionGeneration` 前进时由新发出自动
   清理旧代次。当前只实现引用 TTL；进程崩溃留下的 orphan blob 需要 Host 启动时在 Node 适配器
   补一次目录年龄清理（本模块没有常驻定时器，也不把清理挂在 UI 生命周期上）。
6. **可用性**：能力目录里 `select-file` 的 `available` 仍由公开目录接线维护；本模块只提供 Host
   所有者，不提前宣告客户端可用。

不属于本切片：多文件选择、拖拽/目录选择、引用持久化与跨 Host 恢复、独立 Web 文件选择。

插件再次打开引用已单独交付上游 Host 竖切（私有锚定根/相对路径、执行期复核与独立打开授权），
见[受控打开工作区文件](picode-native-plugin-open-workspace-file.md)，包含隔离页确认、Host 重查和桌面执行边界。
