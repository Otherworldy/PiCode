# 会话行单会话写夹具（no-MCP）

OpenSpec `add-native-plugin-platform` 任务 3.2 的**会话行写入**夹具。它只打包一份清单，没有
`mcpServers`／`.mcp.json`，也没有 `runner`：`session.rename`、`session.unread`、`session.pin` 与
`session.archive` 是**直接写**动作，走私有 stdio 写帧 `nativePlugin/writeSessionMetadata`，不
经 runner、不经 `hostRead`。

清单声明一个工作区级 `session.row` 原生贡献（`session-metadata`），声明
`workspace.section.view` 展示授权与四条彼此独立的会话作用域写授权 `session.rename`／
`session.unread`／`session.pin`／`session.archive`。`session.row` 的「声明作用域 = 贡献作用域」
例外只对这一槽位成立。

## 动作与写授权

| 动作 ID  | 表单字段                                       | 载荷                                   | `requires`         |
| -------- | ---------------------------------------------- | -------------------------------------- | ------------------ |
| `rename` | `title`（text）                                | `{ title }`                            | `session.rename`   |
| `unread` | `unread`（boolean）、`expectedUnreadAt`（number） | `{ unread }` 或 `{ unread: false, expectedUnreadAt }` | `session.unread`   |
| `pin`    | `pinned`（boolean）                            | `{ pinned }`                           | `session.pin`      |
| `archive` | `archived`（boolean）                         | `{ archived }`（`false` 即恢复）       | `session.archive`  |

- 四个动作都是 `access: "write"`、`gesture: true`，`requires` **恰好一项**：追加任何读授权或多
  能力组合都会让 CLI 在发帧前按 `rejected` 结束。四条能力互相独立，只授予其中一条时另外三个动作
  既不列出也不接受调用。
- 载荷里没有会话或工作区字段。目标会话是打开区块实例时按活动 owner 租约冻结的选中行；载荷里
  出现 `sessionId`／`workspacePath` 只会让这次调用被拒绝。
- `pin`／`archive` 的载荷正好一个布尔字段，多一个键（包括另一个动作的字段）都会在发帧前被拒绝。
- 未读表单同时覆盖两条语义：勾上 `unread` 且不填时间戳 = 标未读；不勾但填任意时间戳 = 带
  `expectedUnreadAt` 的标已读 CAS。夹具的视图是静态声明，拿不到当前未读时间，因此 CAS 基本上
  会未命中——这正是有界 `stale` 回执要验证的场景。

## 目录

```text
fixtures/native-session-metadata/
├── build.py      # 纯 Python 标准库打包，唯一条目 .picode-plugin/plugin.json
└── plugin.json   # 清单：一个 session.row 贡献、四个直接写动作、四个表单
```

## 构建

```bash
python openspec/changes/add-native-plugin-platform/fixtures/native-session-metadata/build.py \
  D:/tmp/picode-native-acceptance/native-session-metadata-probe-1.0.0.zip
```

## 验收口径

安装后批准 `workspace.section.view`、`session.rename`、`session.unread`、`session.pin`、
`session.archive` 五项，打开本地工作区的一个会话使其实任务行成为选中行，展开行下的区块：

| 场景                                   | 期望                                                                 |
| -------------------------------------- | -------------------------------------------------------------------- |
| 填标题并提交 `rename`                  | 会话行标题按领域结果更新；区块无提示（`ok` 由领域标题事件收敛）      |
| 勾 `unread` 提交                       | 该行变未读；同样无提示                                               |
| 填任意时间戳提交 `unread`（CAS 未命中） | 该行保持未读；区块出现一条固定 `stale` 提示，本工作区任务列表被重读 |
| 提交 `pin`（勾选/取消）                 | 该行在置顶区与时间线之间移动；回执不带 `pinned`，由领域 `task_pinned` 事件重读 |
| 提交 `archive`（勾选/取消）             | 该行从时间线移入归档区或恢复；回执不带 `archived`，由领域事件重读   |
| 提交空标题                             | 按 `rejected` 结束，不产生写入，也没有回执提示                       |
| 写入期间撤权、断开或换代               | 没有数据交付；若帧已发出则按 `unknown` 提示并重读列表                |

渲染器只把这些 `receipt.status` 换成固定本地化文案（`nativePluginSection.receipt.stale`／
`unknown`），并按既有任务查询缓存所有者路径
（`markTaskQueryCacheScopesStale`）标脏本工作区；它不重试动作、不轮询、不缓存会话行。

## 目录状态

`session.rename`／`session.unread`／`session.pin`／`session.archive`／`session.deleteArchived` 已通过桌面与配对 Web 验收，公开目录标记为可用。归档删除的夹具单独打包，必须新建专用验收会话，不复用已有会话。`tasks.md` 3.2 仍未勾选：`session.create`（工作区作用域）与 `session.group`（现有领域排序
会改 Host 全局组顺序）仍未接入写帧。

```bash
python openspec/changes/add-native-plugin-platform/fixtures/native-session-metadata/build.py --delete-probe D:/tmp/picode-native-acceptance/native-archive-deletion-probe-1.0.0.zip
```

新建验收会话后，尝试在非归档态提交删除，任务应保留并收到 `stale`。归档并选中该行，未勾选确认或用脚本提交都不能删除。只有勾选确认并真实提交才触发带归档校验的批量删除，归档行应消失。记录结果布尔值，不记录会话内容或 ID。
