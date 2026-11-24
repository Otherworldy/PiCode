# 原生插件 Git 只读 DTO（有界状态与差异）

## 目的

OpenSpec `add-native-plugin-platform` 的 4.3 要求「Git 读取支持仓库状态、分支、变更摘要和有界
diff」，并让路径操作绑定插件的工作区。本条切面只交付**契约基础**：公开能力 ID、请求选择器、
状态/差异 DTO、上限常量与纯校验器，放在作者 SDK `@picode/plugin-sdk`（宿主经
`@picode/contracts` 再导出同一份实现）。

窗口 Host 的读取适配器在读取前、快照取得后与交付前复核绑定。状态投影只计入当前工作区路径。差异选择器必须匹配该次快照中同一文件与暂存侧。目录登记随契约发布，运行可用性由产品挂载确认。

## 能力与作用域

| 项 | 值 |
| --- | --- |
| 能力 ID | `workspace.git.read`（`PLUGIN_GIT_READ_CAPABILITY`） |
| 作用域 | `workspace` |
| 访问 | `read` |
| 契约版本 | `1`（`PLUGIN_GIT_READ_CONTRACT_VERSION`） |

- 一条能力覆盖状态与差异两种读取，不按视图拆成两条授权：两者读的是同一份工作区仓库，扩大
  读取面的不是视图数量而是选择器自由度，而选择器由下表的上限约束。
- 作用域是 `workspace`：读取目标只能是用户在界面上选中的那个工作区，不是「任意仓库」。会话级
  或应用级都没有这条能力，因此插件不能用它读别的项目。
- 能力目录已登记此 ID。工作区表面挂载前保持不可用。

## 插件能说什么：选择器

请求只有两个视图，字段集合是精确白名单，多一个字段就是协议错误：

```ts
type PluginGitReadRequest =
  | { view: "status" }
  | { view: "diff"; path: string; staged?: boolean };
```

- **没有工作区字段**。工作区由宿主从当前附件的用户选区推导
  （`workspaceIdentity?.trim() || workspacePath`），插件既不能指定也不能覆盖。请求里出现
  `workspacePath`、`workspaceIdentity`、`workspaceKey` 等字段一律拒绝。
- **没有命令、参数或引用**。请求里不承载子进程命令、argv、`git` 参数、分支、ref、commit、
  rev 范围、`since`/`until`、glob 或 pathspec magic。出现 `command`、`args`、`ref`、`rev`、
  `branch`、`commit`、`range`、`pathspec` 等字段一律拒绝：插件描述的是「看什么」，不是
  「跑哪条 git」。拒绝发生在字段白名单与 `path` 形态两处，宿主不需要先拼命令再过滤。
- `view: "diff"` 的 `path` 是**工作区相对 POSIX 路径**，并且必须是该工作区当前变更列表里的路径。
  SDK 只做形态校验（包含性 + 非引用形态），列表成员复核由宿主在交付前完成：
  - 必须非空、≤ `maxPathChars`、无首尾空白、无 NUL 与控制字符、无 `\`；
  - 不得以 `/`、`-`、`:`、`~` 开头，不得带盘符，不得以 `/` 结尾；
  - 段不得为空、`.` 或 `..`；不得出现 `//`；
  - 不得含 `..`、`^`、`~`、`@{`（ref/rev 范围与 reflog 形态）——这些字符在条目路径里可能
    合法（例如 `a..b.txt`），但作为**选择器**一律拒绝，避免同一个字符串有两种解释。
- `staged` 只是「看哪一侧」的布尔选择：缺省或 `false` 是工作区相对索引，`true` 是索引相对
  HEAD。它不是参数透传，宿主不得把它拼成任意 git 选项。
- 选择器是只读的：两个视图都不产生写操作，也不改变仓库状态（不 stage、不 fetch、不 checkout）。

窗口 Host 复用 Git 仓库解析。单文件补丁查询在仓库层再次校验工作区范围与文件类型，提交 `--literal-pathspecs`，关闭外置 diff、文本转换和重命名探测，按字节限制命令输出。不读取完整的前后文件内容。动态链接、目录、跨工作区路径和超限输出以不可用或截断状态返回。

## 交付形状

字段全部是公开 DTO，没有原始 git 输出、没有绝对路径、没有 `repoRoot`、没有提交图：

### `PluginGitStatusSummary`

| 字段 | 语义 |
| --- | --- |
| `repository` | `"available"` / `"unavailable"`：无 git、非仓库或工作区在仓库外时不可用 |
| `headRefType` | `"branch"` / `"detached"` |
| `branchName` / `trackingBranchName` | 分支名或 `null`，≤ `maxLabelChars` |
| `ahead` / `behind` | 非负安全整数，≤ `maxCommitDistance` |
| `dirty` | 是否有未提交变更 |
| `totals` | 完整计数：`changed`、`staged`、`unstaged`、`untracked`、`conflicted` |
| `changes` | 有界变更摘要数组，≤ `maxStatusChanges` 项 |
| `truncated` | `changes` 被上限截断时为 `true`；`totals` 仍是完整计数 |

`changes` 每项只有 `path`、`kind`（`modified`/`added`/`deleted`/`renamed`）、`section`
（`staged`/`unstaged`/`untracked`/`conflicted`）、`added`、`removed`。

### `PluginGitDiffSummary`

| 字段 | 语义 |
| --- | --- |
| `path` / `staged` | 回显本次读取的选择器（同一形态规则） |
| `availability` | `"patch"` / `"binary"` / `"truncated"` / `"unavailable"` |
| `patch` | 有界补丁文本，≤ `maxPatchBytes`；非 `"patch"`/`"truncated"` 时为 `null` |
| `patchBytes` | 实际交付的补丁字节数 |
| `added` / `removed` | 该文件的行数增量 |
| `summary` | 可选的短摘要，≤ `maxDiffSummaryChars`，不改写补丁 |

- 一次读取只给一个文件的一份差异：没有批量 diff，也没有跨分支比较。
- 不交付 `beforeContent` / `afterContent` 之类的整文件内容。读正文是 `workspace.files.read` 的
  职责；把整份文件塞进 diff 会让「有界」失效，也让一次授权扩成两次。
- 补丁按字节上限截断在行边界上：截断时 `availability = "truncated"`、`patchBytes` 是被交付的
  长度，`patch` 不追加省略标记（标记属于渲染，不属于 DTO）。

## 上限

```ts
PLUGIN_GIT_READ_LIMITS = {
  maxPathChars: 400,
  maxStatusChanges: 200,
  maxLabelChars: 200,
  maxCommitDistance: 1_000_000,
  maxPatchBytes: 65_536,
  maxDiffSummaryChars: 500,
}
```

- 列表与补丁文本按上限**截断并标记**（`truncated`、`availability = "truncated"`），因为「部分
  事实 + 明说被截断」比「整次失败」有用；标量越界（计数、长度、枚举、`totals` 与 `changes`
  不自洽）按**错误**拒绝，因为那是宿主映射 bug，不能伪装成事实。
- 请求侧还受 runner 既有的每动作 16 次读取、单次输入 `maxInputBytes` 与两帧在途上限约束，
  本条切面不重复定义这些数字。
- 作者侧用同一份校验器复核宿主交付：`boundPluginGitStatusSummary` /
  `boundPluginGitDiffSummary` 同时完成形态校验与截断，宿主与作者只有一套口径。

## 用户选中的工作区

```text
用户选中工作区（workspaceIdentity?.trim() || workspacePath）
  └─ 附件绑定（Host 推导，插件不可见）
        └─ hostRead("workspace.git.read", { view, path?, staged? })
              ├─ 选择器校验（本切面：字段白名单 + 路径形态）
              ├─ 授权复核（能力 ID + 版本 + 作用域 + 目标工作区 key）
              └─ 成员复核（path 必须在当前变更列表内）→ 有界 DTO
```

- 插件拿到的是「当前选区里的仓库」，不是绝对路径，也不能把它带到另一个工作区。
- 用户切换工作区、附件换代或撤权后，旧读取不得交付（迟到结果按既有 `hostRead` 结算规则丢弃）。
  这是接线切面的义务；本切面只保证 DTO 里没有可以被用来跨工作区寻址的字段。
- 状态里的 `path` 是工作区相对路径，本来就在 `workspace.files.read` 的可读范围内，不构成新的
  路径暴露；绝对路径（`repoRoot`、`workspacePath`）不下发。

## 不属于这条切面

- **不接** `hostRead` 处理器、不读真实仓库、不拼 git 命令、不做仓库缓存与失效判断。
- **不发布**变更监听（`workspace.git.changed` 之类）与订阅语义。4.3 的监听部分另行交付，本条
  切面不预告未实现的事件 ID。
- **不发布**任何写操作：stage/unstage/discard/commit/push/checkout 与本能力无关，也不因读取授权
  而变得可用。
- **不发布**提交图、分支列表、reflog、跨分支比较、任意 ref/rev 读取与原始 git stdout。
- **不登记**公开目录、不改安装预览/详情文案（含 i18n 键）、不声明 `available`。
- 不改 `catalog.ts` 与设置类文件，也不动本任务之外的本地改动。

## 验收

```bash
node_modules/.bin/tsx --test apps/picode-cli/packages/plugin-sdk/src/workspace/git-read.test.ts
node_modules/.bin/oxlint apps/picode-cli/packages/plugin-sdk/src/workspace
pnpm --dir apps/picode-cli --filter @picode/plugin-sdk typecheck
```

覆盖项：

- 能力 ID、契约版本、作用域与访问方向由常量给出，`workspace.git.read` 只能声明为 `read`。
- `view: "status"` 与 `view: "diff"` 通过；未知视图、缺字段、多余字段（`workspacePath`、
  `command`、`args`、`ref`、`rev`、`branch`、`commit`、`range`、`pathspec`）被拒绝。
- 选择器路径：绝对路径、盘符、反斜杠、`..`、`.`、空段、`//`、尾随 `/`、NUL、控制字符、
  超长、`-`/`:`/`~` 开头、`a..b`、`@{`、`^` 全部拒绝；合法嵌套路径通过。
- 状态摘要：超过 `maxStatusChanges` 的条目被截断且 `truncated` 置真，`totals` 保持完整；
  条目路径越界、`totals` 与 `changes` 不自洽、计数为负或超过 `maxCommitDistance` 被拒绝。
- 差异摘要：超过 `maxPatchBytes` 的补丁在行边界截断、`availability = "truncated"`、
  `patchBytes` 是交付长度；`availability` 非补丁类却带 `patch`、摘要超长被拒绝。
- 两个 bound 函数对已合法的输入幂等，不反复改写 `truncated`。
