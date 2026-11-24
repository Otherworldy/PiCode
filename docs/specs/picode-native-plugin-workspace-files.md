# 原生插件有界工作区文件读取

## 目的

OpenSpec `add-native-plugin-platform` 的 4.3 要求「接入有界文件读取」，并测试路径逃逸、资源上限
与竞态。本条切面交付宿主侧适配器：把一条 `workspace.files.read` 解析成**列举、搜索、翻页与有界
UTF-8 文本范围**四种读取，放在 `packages/services/src/file/`。

插件拿不到工作区：根由宿主从当前附件的用户选区推导（`workspaceIdentity?.trim() || workspacePath`），
适配器创建时把它锚定成真实目录，之后所有请求只给工作区相对路径。载荷里没有工作区、命令、写入
或订阅字段。

实现文件：

| 文件                                                                    | 职责                                                               |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `apps/picode-cli/packages/plugin-sdk/src/workspace/files-read.ts`       | 作者 SDK：能力 ID、契约版本与作用域描述（宿主经 `@picode/contracts` 复用） |
| `packages/services/src/file/nativePluginWorkspaceFilesRead.ts`          | 适配器契约：上限、DTO、载荷校验、游标签名与解析（能力 ID 取自 SDK） |
| `packages/services/src/file/nativePluginWorkspaceFilesReadAdapter.ts`   | 适配器：列举/搜索/翻页/范围实现、错误折成稳定代码                  |
| `packages/services/src/file/nativePluginWorkspaceFilesAccess.ts`        | 文件系统边界：根锚定、逐段拒绝链接、打开后身份复核、UTF-8 边界对齐 |
| `packages/services/src/file/nativePluginWorkspaceFilesRead.test.ts`     | 真实临时工作区、真实符号链接与竞态注入的验收                       |

## 能力与作用域

| 项       | 值                                                                 |
| -------- | ------------------------------------------------------------------ |
| 能力 ID  | `workspace.files.read`（`PLUGIN_WORKSPACE_FILES_READ_CAPABILITY`） |
| 作用域   | `workspace`                                                        |
| 访问     | `read`                                                             |
| 契约版本 | `1`（`PLUGIN_WORKSPACE_FILES_READ_CONTRACT_VERSION`）              |

- 一条能力覆盖全部四种读取：按视图拆授权只会让同一份工作区读取被批准多次，读取面由选择器自由度
  决定，而选择器受下面两条约束（字段白名单 + 上限）。
- 作用域是 `workspace`：只能读用户在界面上选中的那个工作区。没有 `app` 或 `session` 级入口，插件
  不能用它读别的项目，也不能把读取带进别的会话。
- 本条切面发布适配器与契约常量、把它接到插件 runner 的私有 stdio 端口（见「宿主私有 stdio
  端口」），以及 CLI 侧 runner／工作区块／文件面板接线（见「CLI 接线」）。公开目录
  （`plugin-sdk/src/native-ui/catalog.ts`）里该 ID 仍由既有接线切面维护，`available` 的置真与安装
  预览文案不在本条内；不得把「已导出的常量」说成「已可用」。

## 插件能说什么

请求是四个精确形状，字段集合是白名单，多一个字段就是协议错误：

```ts
type PluginWorkspaceFilesReadRequest =
  | { view: "list"; path?: string; limit?: number }
  | { view: "search"; query: string; limit?: number }
  | { view: "page"; cursor: string }
  | { view: "range"; path: string; offset?: number; length?: number };
```

- **没有工作区字段**。`workspacePath`、`workspaceIdentity`、`workspaceKey`、`rootPath`、
  `absolutePath` 一律拒绝，`path: null` 也拒绝（缺省 `path` 才是工作区根）。宿主不需要先拼路径
  再过滤，因为请求里根本没有可以覆盖根的东西。
- **没有写入或命令字段**。`command`、`args`、`shell`、`encoding`、`mode`、`content` 等一律拒绝；
  本适配器不新增写、删除、改名、chmod、订阅或子进程 API，也不读 `stdin`/环境变量。
- `path` 是**工作区相对 POSIX 路径**。`""` 表示根；其余必须满足可移植名称规则：
  - 非空、≤ `maxPathChars`、无首尾空白、无控制字符、无 `\`、无 `:`；
  - 不以 `/` 开头、不以 `/` 结尾、不出现空段、`.` 段或 `..` 段；段数 ≤ `maxDepth`；
  - 不出现盘符（`C:/x`、`c:x`）与 Windows 数据流形态（`a.txt:stream`）。
- `view: "search"` 只匹配**文件名**（大小写无关的子串），不匹配正文、不解释 glob 或正则。
- `view: "page"` 只接受上一页给的 `nextCursor`。游标不透明：没有「从第几条继续」之外的语义。
- `view: "range"` 的 `offset`、`length` 是字节量。`length` 缺省 `defaultRangeBytes`，下限按
  `minRangeBytes`（4 字节，一个 UTF-8 字符的上界）计，上限 `maxRangeBytes`；数值越界按上限钳制，
  负数、非整数与 `NaN` 按协议错误拒绝。

## 交付形状

字段全部是公开 DTO：没有绝对路径、没有 `rootPath`、没有 `workspaceKey`、没有 fs 错误原文。

### 页（`list` / `search` / `page` 的返回）

| 字段         | 语义                                                                 |
| ------------ | -------------------------------------------------------------------- |
| `kind`       | `"list"` / `"search"`：这一页列举的是什么（`page` 请求按游标回填）   |
| `path`       | 列举页是被列举目录的相对路径（根为 `""`）；搜索页为 `null`           |
| `query`      | 搜索页回显查询串；列举页为 `null`                                    |
| `entries`    | 有界条目数组，≤ 请求 `limit`（缺省即上限）                           |
| `scanned`    | 本页实际检查的目录条目数，用作预算证据                               |
| `truncated`  | 本次没有覆盖完整个允许空间（条目上限、扫描预算、深度上限或数量上限） |
| `nextCursor` | 可继续读取下一页的游标；无法继续时为 `null`                          |

条目只有 `path`（工作区相对 POSIX）、`name`、`type`（`file`/`directory`）、`sizeBytes`（目录为
`null`）。不交付 `mode`、`uid`、`mtime`、`ino`、链接目标或绝对路径。

列举只返回**普通文件**与**真实目录**：符号链接、目录联接、设备、FIFO、socket、名称不可移植的
条目都不出现，因此每个返回的 `path` 都能被同一个适配器再次读取。搜索只返回普通文件。

搜索是广度优先：每个目录的子项按名称排序后处理，扫描预算按 `maxScanEntries` 计，固定跳过
`.git`、`.hg`、`.svn`、`node_modules`，深度超过 `maxDepth` 的目录不进入并置 `truncated`。
它不复用 `@` 提及索引，也不应用 `.picodeignore`：忽略规则与索引缓存属于索引服务，插件读取不
为了搜索去创建配置文件。

### 文本范围（`range` 的返回）

| 字段         | 语义                                                        |
| ------------ | ----------------------------------------------------------- |
| `path`       | 回显归一后的工作区相对路径                                  |
| `offset`     | 实际起点：请求起点不在字符边界时向后对齐                    |
| `text`       | 有界 UTF-8 文本；`binary` 时为空串                          |
| `bytes`      | `text` 的字节数，≤ 请求长度且停在完整字符上                 |
| `totalBytes` | 打开句柄时的工作区文件大小                                  |
| `truncated`  | 当前位置之后还有内容                                        |
| `nextOffset` | 继续读取的起点；没有更多内容时为 `null`                     |
| `binary`     | 内容不是 UTF-8 文本（含 NUL、非法编码，或末尾只剩半个字符） |

- 交付永远停在完整字符上：起点向后对齐，末尾半个字符不交付，所以 `text` 不会出现因截断产生的
  替换符。按 `nextOffset` 连续读取可以逐字节拼回原文。
- 含 NUL、非法 UTF-8，或文件末尾只剩半个字符时按 `binary` 结算，正文不交付但 `bytes`、
  `totalBytes`、`truncated` 仍然可用。
- 每次读取只打开一个句柄，读 `offset - 3` 到 `offset + length + 4` 的窗口：回看最多 3 字节用于
  起点对齐，前瞻最多 4 字节用于终点对齐，窗口大小由 `maxRangeBytes` 约束。

## 上限

```ts
PLUGIN_WORKSPACE_FILES_READ_LIMITS = {
  maxPathChars: 400,
  maxQueryChars: 200,
  maxListEntries: 200,
  maxSearchResults: 100,
  maxScanEntries: 1_000,
  maxSearchMatches: 1_000,
  maxDepth: 16,
  maxRangeBytes: 65_536,
  defaultRangeBytes: 4_096,
  minRangeBytes: 4,
  maxCursorChars: 512,
};
```

- 列表、搜索结果与文本范围按上限**截断并标记**：`truncated` 说明本次没覆盖完，`nextCursor` /
  `nextOffset` 说明从哪里继续。
- 标量越界（非整数、负数、NaN、未知枚举、未知字段、路径形态不合法）按**错误**拒绝：那是插件
  映射 bug，不能伪装成事实。
- 列举一页最多翻到 `maxScanEntries` 条（跳过已交付条目也要计入扫描预算），搜索一页最多检查
  `maxScanEntries` 个条目、最多翻到 `maxSearchMatches` 个匹配。预算耗尽且无法继续时给
  `truncated = true` 与 `nextCursor = null`，不编造一个会重复或跳条目的游标。
- 请求侧仍受 runner 的每动作读取次数、在途上限与输入字节上限约束；本条不重复定义那些数字。

## 游标

- 游标是 `base64url(JSON) + "." + HMAC-SHA256`，密钥每个适配器实例随机生成一次。篡改、截断、
  超长字符串、来自另一个工作区适配器的游标都返回 `cursor_invalid`。
- 签名绑定（kind、目录/查询、已交付条数、页大小）：翻页不能改查询、不能换目录，也不能把游标
  当路径通道。游标里只有工作区相对路径。
- 游标不保证快照一致性：两次读取之间工作区变化，下一页看到的是变化后的目录。需要一致视图的
  插件应自行比对条目，而不是把游标当快照。

## 路径、符号链接与竞态

```text
用户选中工作区（workspaceIdentity?.trim() || workspacePath）
  └─ 适配器创建：realpath 一次 → 真实根锚点（宿主侧，插件不可见）
        └─ read(载荷) → 字段白名单 + 数值范围 + 路径形态
              ├─ 逐段 lstat：任一段是链接 / 非目录 → symlink / not_directory
              ├─ 目标 lstat：必须是普通文件或目录 → 否则 not_regular_file
              ├─ open（O_NOFOLLOW 可用时带上）→ fstat 与 lstat 比 dev/ino
              └─ 有界页 / 有界 UTF-8 范围（含 binary 判定）
```

- 根可以被选中为符号链接或目录联接（用户确实选了那个路径）：适配器 `realpath` 一次并以此为锚点。
  根以下的任何一段都不允许是链接，链接目标即使仍在工作区内也拒绝——同一个字符串不应有两种解释。
- 打开前 `lstat` 的是普通文件，打开后 `fstat` 必须仍是同一个 inode；不一致返回 `path_changed`。
  这样「验证的是普通文件、打开的却是链接目标」的窗口不会漏内容。原子保存（写临时文件再改名）
  会让读取失败一次，重试即可，比静默读到未经校验的新 inode 更安全。
- 不支持 inode 的文件系统（`ino === 0`）跳过身份比对，仍保留「打开后 `fstat` 必须是普通文件」
  与逐段链接拒绝这两道判断。
- 列目录时逐个 `lstat`，链接与特殊文件直接跳过；`readdir` 与 `lstat` 之间条目换成链接也不会被
  跟随，因为读取走的是独立请求的完整校验链。

错误码（`ok: false` 时的 `error.code`）：

| 码                  | 含义                                                                           |
| ------------------- | ------------------------------------------------------------------------------ |
| `invalid_request`   | 载荷形状、未知字段、非法数值、空查询、非字符串游标                             |
| `invalid_path`      | 路径形态或包含性不合法（绝对、上跳、盘符、冒号、反斜杠、控制字符、空段、超长） |
| `cursor_invalid`    | 游标伪造、截断、超长或来自另一个工作区                                         |
| `not_found`         | 目标或中间目录不存在（含列目录时目录已消失）                                   |
| `not_directory`     | 列举目标不是目录，或工作区根不是目录                                           |
| `symlink`           | 路径任一段是符号链接/目录联接                                                  |
| `not_regular_file`  | 目标不是普通文件（目录、设备、FIFO、socket 等）                                |
| `path_changed`      | 校验与打开之间目标被替换（inode 不一致）                                       |
| `outside_workspace` | 解析结果落在真实根之外（字符串级兜底判断）                                     |
| `unreadable`        | 其它 IO/权限失败；不交付 fs 错误原文与绝对路径                                 |

## 不属于这条切面

- **不发布**变更监听（`workspace.files.changed` 之类）、订阅租约或晚到事件语义；本条不预告未
  实现的事件 ID。
- **不发布**任何写操作：创建、写入、追加、删除、改名、复制、移动、chmod、上传、下载与执行命令
  都与本能力无关，也不因读取授权变得可用。
- **不改造**宿主适配器池的键：它仍按受信 stdio client 持有适配器。跨插件、跨区块的游标隔离由
  CLI 边界的区块绑定票据完成（见「CLI 接线」），不把授权实例换成插件自报的身份。
- **不登记**公开目录的 `available`、不改安装预览/详情文案（含 i18n 键）；适配器侧不新增
  barrel 或 `index.ts` 再导出（帧契约由共享 barrel 导出）。
- **不复用** `@` 提及索引的缓存与 `.picodeignore` 加载（后者首次使用会创建配置文件，属于写操作），
  也不改既有 `fileService`、`workspaceFileIgnore`、`workspaceFileSearch` 的行为。
- 不改 `tasks.md` 勾选状态、仓库 catalog 与本任务之外的本地改动。

## 验收

```bash
npx vitest run packages/services/src/file/nativePluginWorkspaceFilesRead.test.ts
npx oxlint packages/services/src/file
npx tsc -b packages/services
```

覆盖项：

- 能力 ID `workspace.files.read`、契约版本与上限常量；适配器只有 `read` 与宿主侧 `workspaceKey`
  两个键，`workspaceKey` 取 `workspaceIdentity?.trim() || workspacePath`。
- 载荷：`workspacePath`、`workspaceIdentity`、`workspaceKey`、`rootPath`、`absolutePath`、`command`、
  `args`、`shell`、`encoding` 全部拒绝；未知视图、非对象载荷、`path: null`、`limit: 0`、`limit: 1.5`、
  `limit: "10"`、空查询、超长查询、缺失 `path` 的 `range`、非法 `offset`/`length` 拒绝。
- 成功载荷与失败文案都不含工作区绝对路径或临时目录前缀。
- 列举：根与嵌套目录、条目元数据、空目录、文件当目录（`not_directory`）、缺失目录；`limit` 分页
  游标不重复不丢条目；伪造/截断/跨工作区/超长游标（`cursor_invalid`）；符号链接文件与目录联接
  不出现在列表里，链接目录不可列举也不可穿透读取；扫描预算限制单页可覆盖条目数。
- 路径逃逸：绝对路径、`..`、嵌套上跳、尾随上跳、反斜杠、盘符、数据流冒号、NUL、控制字符、
  尾随斜杠、空段、`.` 段、首尾空白、超长——`list` 与 `range` 都拒绝（`invalid_path`）。
- 搜索：名称大小写无关匹配、不进入 `.git`/`node_modules`、不跟随目录联接、分页游标续页、
  扫描预算耗尽时 `truncated` 且不给游标、超过深度上限标记 `truncated`。
- 范围：ASCII 片段边界、UTF-8 尾部半个字符不交付、起点落在字符中间向后对齐、按 `nextOffset`
  循环拼回原文、长度按上限钳制、过小长度仍保证前进、越过 EOF 返回空片段、非法 UTF-8 与 NUL
  标记 `binary`、目录/缺失/符号链接分别报 `not_regular_file`/`not_found`/`symlink`、
  POSIX 上的 socket 报 `not_regular_file`、工作区根是链接时按真实根锚定。
- 竞态：注入的文件系统在 `lstat` 之后把目标换成另一个文件，读取报 `path_changed`；换成指向
  工作区外的符号链接时被拒绝；并发反复替换真实符号链接与普通文件时，任何一次成功读取都不得
  出现工作区外内容，失败码限定在已知集合内。

## 宿主私有 stdio 端口（`nativePlugin/readWorkspaceFiles`）

### CLI 接线

文件树打开时显示 `workspace.files.actions` 区块。外部临时目录不挂载区块。区块展示、执行及文件读取各有独立授权。动作须声明 `workspace.section.run` 与 `workspace.files.read`，读取仅在当前动作调用期间可用。文件路径及查询向 Window Host 的白名单验证转发，工作区由 CLI 绑定提供。

每个区块 runner 持有一份随机密钥，用于给 Host 的原始分页游标签名。私有 stdio 帧接受最长 512 个字符的原始游标。runner 交付的区块游标最长 556 个字符。续页时 CLI 先校验请求结构，再校验签名。缺字段、字段类型错误或额外字段返回 `invalid_request`。格式正确但游标超长、签名错误或来自其他实例时返回 `cursor_invalid`。Host 无法在预算内签发原始游标时，返回当前页并标记 `truncated: true`，`nextCursor: null`。Host 的读取结果以 `available`、`failed` 或 `unavailable` 表达。

```text
文件树区块 → CLI 附件与动作授权 → 校验区块游标 → Window Host 工作区读取
文件树动作 ← 复核授权 ← 签发区块游标 ← 有界投影或稳定失败码
```

适配器自己拿不到工作区：它由窗口 Host 在**已授权的附件**上创建并持有。本切面发布这条私有帧与
Host 侧应答，让插件 runner 的 `workspace.files.read` 只有一个入口。

| 项     | 值                                                                              |
| ------ | ------------------------------------------------------------------------------- |
| 方法   | `nativePlugin/readWorkspaceFiles`（`zcodeProtocolMethods.nativePluginReadWorkspaceFiles`） |
| 方向   | CLI → 窗口 Host（Host 应答），只走已连接的受信 stdio client                     |
| 帧     | `{ workspace: { workspacePath, workspaceIdentity? }, input: unknown }`          |
| 结果   | `available`（有界视图）/ `failed`（稳定错误码）/ `unavailable`                |

- `input` 是插件载荷原样：字段白名单、上限与路径形态仍由适配器复核（上一节）。帧里的 `workspace`
  是 CLI 的绑定，**只用于比对**；读取目标始终取 Host 侧托管工作区，帧里的 `workspacePath`
  不参与寻址，插件载荷里更没有可以覆盖根的身份字段。
- 应答只有三种形状：
  - `available` 带一次有界视图（页或文本范围），字段与适配器公开 DTO 同形但没有 `ok`/`message`；
  - `failed` 只带稳定错误码（`invalid_request`、`invalid_path`、`cursor_invalid`、`not_found`、
    `not_directory`、`symlink`、`not_regular_file`、`path_changed`、`outside_workspace`、
    `unreadable`）；
  - `unavailable` 表示这次没读到：帧不合法、client 不受信、工作区不匹配、Host 没有读取端口、
    读取抛错，或宿主交付的结果越界。
- 交付前用共享帧契约复验：页条目数与 `kind`、游标长度、扫描计数、范围字节数与 `nextOffset`
  都必须与本次交付自洽。越界的宿主输出按 `unavailable` 结算，不放宽上限，也不回传校验细节。
  失败不带文案、绝对路径或文件系统错误原文。

### 授权与游标所有权

```text
用户选中工作区（workspaceIdentity?.trim() || workspacePath）
  └─ 窗口 Host：受信 stdio client（一个 client = 一次附件/代次）
        ├─ 帧校验：strictObject + 工作区块形状（多一个字段即不可用）
        ├─ 托管比对：该 client 仍是本工作区当下的 active client 且未释放
        │    └─ 帧里的 identity 与 path 必须与托管工作区的 identity 与 path 都一致
        ├─ 适配器池：每个授权实例一个适配器（WeakMap 持有，实例消失即回收）
        ├─ 读取：适配器锚定真实根、列举/搜索/范围与游标签名
        └─ 交付前复核：托管比对与附件/代次再跑一次，不成立就不交付
```

- **游标归授权实例所有**：适配器实例按授权实例（client 附件对象）存放在 `WeakMap` 里，实例消失
  即被回收；没有按工作区、页面或结果缓存，也没有跨实例共享游标密钥。旧附件签发的游标在新附件
  里一律 `cursor_invalid`。
- **换代由调用方复核**：应答方在读取前后各比对一次「仍是该工作区当下的 active client 且未释放」，
  适配器池不做这个判断——它只认为拿到的实例就是这次授权的实例。撤权、断开或换代后，迟到的读取
  结果不得交付。
- 只服务本地工作区：`transportKind` 必须是 `stdio`；远端工作区（非空 `remoteSessionId` 或远程
  identity）一律 `unavailable`。
- 适配器创建（首次 `realpath`）失败会从池里移除，同一实例下次请求重新创建，不会把失败永久固定在
  实例上；创建成功但读取失败时适配器保留，游标仍可续页。
- 该帧不注册为 RPC 与 MessagePort channel：渲染器与插件页面拿不到这个入口。

### 不在这个切面

- **不接** runner 的 `hostRead` 处理器与能力授权结算：只发布帧与 Host 应答；授权是否成立由 Host
  比对托管 client 完成，能力 ID 与范围复核仍属 runner/Host API 切面。
- **不改** bootstrap、渲染器、能力目录、安装预览文案或 `available` 标记，也不改 `tasks.md` 勾选。
- **不加入**监听、订阅或写操作：本切面只读，不预告未实现的事件 ID。

### 验收

```bash
npx vitest run packages/shared/src/plugin-workspace-files.test.ts
npx vitest run packages/services/src/picode-agent/nativePluginWorkspaceFiles.test.ts
npx oxlint packages/shared/src/plugin-workspace-files.ts packages/services/src/picode-agent/nativePluginWorkspaceFiles.ts
npx tsc -b packages/shared packages/services
```

覆盖项：

- 帧：`workspacePath` + 可选 `workspaceIdentity` + 不透明 `input`；缺字段、多字段、`workspaceKey`、
  `remoteSessionId`、空路径、非字符串路径全部拒绝。
- 结果：`available` 只接受一页（`kind`、目录/查询互斥、条目上限、条目路径必须就在被列举目录下、
  目录条目 `sizeBytes = null`）或一段范围（`bytes` 与 `text` 自洽、`binary` 不带正文、不超过
  `maxRangeBytes`、不越过 `totalBytes`、`nextOffset` 只在有内容时等于 `offset + bytes`）；
  多字段、超限条目、超长游标、绝对路径条目、`failed` 带未知码与 `unavailable` 带字段全部拒绝。
- 应答：受信 stdio 主 client + identity/path 全等才读；非 stdio、远端工作区、非托管 client、
  没有读取端口、帧与托管工作区漂移、读取抛错、结果越界都只回答 `unavailable`，且只回答一次。
- 交付前复核：读取成功后托管绑定被撤或换代，结果不得交付（回答 `unavailable`，不带路径与异常
  文本）。
- 游标所有权：同一授权实例可以按 `nextCursor` 续页；换一个授权实例（新附件/代次）拿同一游标读
  报 `cursor_invalid`；适配器创建失败后同一实例重试可以成功。
- 上限：帧镜像的 `NATIVE_PLUGIN_WORKSPACE_FILES_LIMITS` 与适配器 `PLUGIN_WORKSPACE_FILES_READ_LIMITS`
  逐字相等，错误码集合与适配器的 `PluginWorkspaceFilesReadErrorCode` 相等。
