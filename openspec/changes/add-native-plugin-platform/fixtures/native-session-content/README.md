# 会话内容读取分权夹具

OpenSpec `add-native-plugin-platform` 任务 3.4 的**打包、安装与 runner 线协议前置**夹具。
它与 5.1 的 [无 MCP 双渲染器 ZIP](../native-dual-renderer-zip/README.md) 并列存在：那个夹具的
源码与 ZIP 摘要属于双渲染器证据，本夹具不引用、不重建，也不改写它的任何文件。

清单声明一个 `session.panel` 原生贡献（`session-content`）与四个真实手势动作，覆盖六个彼此
独立的会话内容读授权：附件元数据、附件预览、附件字节、工具元数据、工具参数、工具结果。
包内没有 `mcpServers`，也没有 `.mcp.json`。

## 动作与读授权

| 动作 ID                 | 按钮标题           | 动作内读取                       | `requires`（除 `session.panel.run`、`session.read`）                    |
| ----------------------- | ------------------ | -------------------------------- | ----------------------------------------------------------------------- |
| `inspect-attachments`   | 读取附件元数据     | 附件元数据                       | `session.attachments.metadata`                                          |
| `preview-attachment`    | 预览附件分片       | 附件元数据 → 附件预览分片        | `session.attachments.metadata`、`session.attachments.preview`           |
| `read-attachment-bytes` | 读取附件字节分片   | 附件元数据 → 附件字节分片        | `session.attachments.metadata`、`session.attachments.bytes`             |
| `inspect-tools`         | 读取工具参数与结果 | 工具元数据 → 工具参数 → 工具结果 | `session.tools.metadata`、`session.tools.input`、`session.tools.result` |

三个附件动作都要先读元数据，因为附件引用（`attachmentId`）只由元数据下发；工具参数与结果
同样先靠工具元数据拿到 `toolCallId`。六个读授权仍各自判定：缺少附件预览授权只会让
「预览附件分片」不可触发，其余三个动作照常。四个动作都是 `access: "write"`、`gesture: true`。

面板打开时 Host 按动作 `requires` 的并集，为每条读授权各签发一份会话作用域的绑定；撤销其中
一项只结算需要它的动作，不会顺带收回其它五项。

## 目录

```text
fixtures/native-session-content/
├── build.mjs                 # 纯 Node 的确定性 ZIP writer
├── report.mjs                # 动作、能力、已知缺口与界面选择器
├── host-frames.mjs           # 脚本化 Host 帧、哨兵与预期回执（不进 ZIP）
├── harness.mjs               # 隔离目录、回执断言与 runner 子进程 Host 桩
├── verify.mjs                # 真实安装前置 + 本地安装 + runner 线协议冒烟
└── src/
    ├── plugin.json           # 打包时映射为 .picode-plugin/plugin.json
    └── ui/main.mjs           # 四个动作共用的 runner
```

ZIP 条目固定为：

```text
.picode-plugin/plugin.json
ui/main.mjs
```

`build.mjs` 使用 STORE 条目和固定的 1980-01-01 DOS 时间戳，并把文本统一为 LF，因此同一份
源码重复构建得到相同字节与相同 SHA-256。它不依赖 `yazl`/`yauzl`：解包与安装交给真实安装链路。

## 构建

```bash
node openspec/changes/add-native-plugin-platform/fixtures/native-session-content/build.mjs
```

默认输出（Windows）：

```text
D:/tmp/picode-native-acceptance/session-content/native-session-content-probe-1.1.0.zip
```

可用 `--out <path>` 覆盖，或用 `PICODE_NATIVE_ACCEPTANCE_DIR` 改隔离根目录。

## 验证

```bash
pnpm exec tsx openspec/changes/add-native-plugin-platform/fixtures/native-session-content/verify.mjs
```

需要已安装 workspace 依赖；若 `apps/picode-cli/packages/*/dist` 不存在，先执行
`pnpm --dir apps/picode-cli build`。

验证内容：

1. 构建 ZIP 并断言条目顺序；再构建一次，断言两次字节相同。
2. 用真实安装前置 `reviewPluginInstallTree` 审查 staging 树。
3. 用真实本地安装路径 `installLocalPlugin` 装入隔离 storage。
4. 比较 staging、安装树与安装记录的 `installDigest`，并逐文件比对 staging 与安装树。
5. 用作者 SDK 的 `validatePluginManifestContributions` 重新校验安装后的清单：一个贡献、
   四个动作、`requires` 与文档一致、视图按钮与动作一一对应。
6. 断言清单没有 `mcpServers`、安装树没有 `.mcp.json`。
7. 断言安装审查对九个声明能力的投影与公开目录一致，且全部可用。
8. 启动已安装的 `ui/main.mjs`，用脚本化 Host 帧验证调用 ID、递增序号和读取结果的外层结构，再跑两轮：
   - 正常轮：四个动作各点一次，按上表顺序发出六种内容读取，断言选择器（历史 `{kind:"page",limit:5}`、
     附件分片 `offset: 0`/`limit: 4096`、消息与引用只来自上一帧结果）；
   - 异常轮：元数据 `exceedsReadLimit`、预览 `denied`、工具结果 `unavailable` 与参数截断，
     断言只记录布尔与状态。
9. 断言 runner 的结果帧与回执文件只有 `kind`/`status`/`ok`/`count`/`total`/`truncated`/`overLimit`/`length`，
   字符串只能是预先声明的固定标签，且所有夹具哨兵（会话 ID、消息 ID、附件引用、工具调用 ID、
   正文、私有字段、base64、游标）都不出现。

当前已验证输出（本机 Windows，夹具 v1.1.0）：

```text
archivePath:   D:/tmp/picode-native-acceptance/session-content/native-session-content-probe-1.1.0.zip
archiveSha256: 74af45c424d350979ad5c52a0efd298fe7ecd141d545de96a24957942a427751
installPath:   D:/tmp/picode-native-acceptance/session-content/storage/cache/picode-local/native-session-content-probe/1.1.0
installDigest: 050f0643fc14301f5abc18163afbc1887c60c1929424ee2d9c41dcc28c24f9cd
runnerSmoke:   4 actions / 6 content reads / 8 happy receipts / 6 negative receipts
```

摘要随夹具内容变化：改动清单或 runner 后必须重新记录，不要沿用旧值。

## 投影与限额

六个读授权的可见范围与上限由 Host 的内容投影持有（见
[会话内容读取派发](../../../../../docs/specs/picode-native-plugin-content-read.md)），夹具只消费它：

| 项目     | 事实                                                                                                     |
| -------- | -------------------------------------------------------------------------------------------------------- |
| 消息范围 | 活跃分支上的 `realUserInput` / `visibleAssistant`；放弃分支的引用按 `content_reference_not_bound` 拒绝。 |
| 消息身份 | `session.read` 发布的 `messageId` 与内容读取的消息 ID 相同；正文仍只由历史交付。                         |
| 部件范围 | 只有附件 `FilePart` 与工具 `ToolPart`；没有消息正文、`<zcode-file>` 块、工具 `details` 或内联图片。      |
| 引用     | 附件与工具引用是 Host 签发的不透明绑定引用；不含路径、资产 `ref`、工作区或插件身份。                     |
| 私有字段 | 只放行 `metadata.pluginPrivate[本插件]`；宿主诊断与其他插件切片丢弃。                                    |
| 附件计数 | 每条消息最多列出 32 个附件，超出时 `attachmentsTruncated: true`。                                        |
| 分片     | 每次 1..512 KiB（`attachmentChunkMaxBytes`）；夹具固定读 4096 字节的一段。                               |
| 读取总量 | 图像／PDF 预览上限 20 MiB；视频预览与普通字节上限 30 MiB。超过时元数据仍可见，`exceedsReadLimit: true`。 |
| 工具参数 | 序列化后超过 8000 字符时 `truncated: true`，只给有界 `preview` 前缀。                                    |
| 工具结果 | 超过 16000 字符时 `truncated: true`。                                                                    |
| 选择器   | `messageId` / `attachmentId` / `toolCallId` 均不超过 512 字符。                                          |
| 历史     | 一次动作只读一页：`{kind:"page",limit:5}`，不跟随 `nextCursor`。                                         |

## 精确选择器

安装入口：

```text
[data-testid="picode-plugin-install-local-file"]
[data-testid="picode-plugin-install-review-dialog"]
[data-testid="picode-plugin-install-review-install-grant"]
[data-testid="picode-plugin-install-review-ui-capability"]
[data-testid="picode-plugin-install-review-ui-capability-unavailable"]
```

会话面板（贡献 `session-content`）：

```text
[data-side-pane-open-tab-item="native-plugin-panel:native-session-content-probe@picode-local/session-content"]
[data-testid="native-plugin-panel-pane"]
[data-testid="native-plugin-panel-content"]
[data-testid="native-plugin-ui-view"]
```

四个按钮没有按动作区分的 `data-testid`，按可见标题在 `[data-testid="native-plugin-ui-view"] button`
里定位：读取附件元数据 / 预览附件分片 / 读取附件字节分片 / 读取工具参数与结果。不可触发时旁边
出现 `[data-testid="native-plugin-ui-button-blocked"]`，不靠禁用态隐式表达。

## 当前能力可用性（安装审查投影）

```text
session.attachments.bytes     true
session.attachments.metadata  true
session.attachments.preview   true
session.panel.run             true
session.panel.view            true
session.read                  true
session.tools.input           true
session.tools.metadata        true
session.tools.result          true
```

产品双端读取与撤权恢复见 [会话内容验收记录](../../session-content-acceptance.md)。
样包冒烟验证打包、安装、授权投影和线协议。大文件限额与旧分支引用由领域及派发测试覆盖。
