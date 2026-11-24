# 声明式命令贡献（`kind: "command"`）

本规范覆盖 OpenSpec `add-native-plugin-platform` 4.5 的**命令段**：把清单 `contributions.entries` 里 `kind: "command"` 的条目接进既有斜杠命令链路。`prompt` kind、输入上下文、通知、问答、确认、进度与用户发起的会话输入仍不在本切片内，保持现状。

## 产品边界

- **只有一个命令所有者**：命令目录解析与展开属于既有 custom command adapter（`apps/picode-cli/packages/adapters/src/commands`），插件的命令根由既有插件发现交给它（`extraResolvedRoots`）。本切片不新增命令注册表、第二份菜单来源、第二个展开入口或协议字段。
- **只复用既有 generated markdown 适配器**：`kind: "command"` 与顶层 `manifest.commands` 走同一份"写成 markdown 文件 → 交给既有扫描"的实现（`adapters/src/plugins` 的 generated markdown 适配器），只多一个授权门槛与一个独立生成目录。宿主不加解释器、不在发现期执行插件代码。
- **`prompt` kind 不接入**：仍按未就绪能力显示，不生成文件、不进命令目录。同一份清单里同时声明两种条目时，只有 `command` 生效。
- **不新增菜单展示**：`commands` 目录与顶层 `manifest.commands` 的插件命令本来就不进 `/` 列表（`commandsService` 的插件命令枚举为空），本切片沿用该语义；命令由用户键入 `/name` 展开，与既有插件命令一致。
- 生成内容只来自受管清单（命令正文就是条目 `prompt`），不读插件自报路径；发现期不启动插件进程、不连 MCP。

## Pi 会话投递

`CommandInbox` 接纳用户输入后，Pi Host 在实际交付给 SDK 时查询一次已授权命令。普通排队保存用户键入的原文，出队时读取当前授权。Pi SDK 已注册的扩展命令继续优先。普通输入、目标模式首条输入和 GUIDE 保持各自已有的行为。

Bootstrap 复用自定义命令所有者的优先级与静态正文展开器。只有本次发现登记的声明式命令可经此入口展开。生成根登记当前清单中实际写出的命令名，旧版本遗留文件不参与发现。命令的模板展开沿用既有静态规则。

```text
Desktop / 配对 Web → CommandInbox 接纳 → Pi Host 交付
  → Bootstrap 重新发现授权命令 → 同一命令所有者裁决同名与展开
  → Pi SDK prompt
```

## 清单与命名

- 条目字段由公开作者 SDK 校验：`id`、`kind`、必填 `title` 与 `prompt`、可选 `description`。本切片不改清单形状，也不给 `command` 增加新字段。
- 命令名 = 条目 `id` 规范化（去前导 `/`、转小写），必须匹配既有命令名规则 `^[a-z0-9][a-z0-9_:-]{0,63}$`：
  - 不匹配（如含 `.`）时记 `plugin_contribution_invalid`（错误，指向清单路径）并跳过该条，同插件其它条目照常生效。
  - 同一插件内两个条目规范化到同一个命令名时记 `plugin_contribution_duplicate_id`（错误），保留先出现的条目。
- 生成文件：`<pluginStorageRoot>/data/<sanitized-plugin-id>/generated-contribution-commands/<name>.md`。
  - frontmatter 只写 `description`：条目 `description`，缺省用 `title`。
  - 正文是条目 `prompt` 原文（既有 frontmatter 会被剥掉，与顶层 `manifest.commands` 一致）。
- 生成目录与顶层 `manifest.commands` 的 `generated-commands` **平级不嵌套**：命令扫描是递归的，嵌套会让"没有授权时仍留在盘上的旧文件"被父根重新扫到，等于绕过授权门槛。

## 授权门槛

唯一权威仍是 `<pluginStorageRoot>/plugin_capability_grants.json`。只有同时满足下列条件才写文件并登记命令根：

```text
插件已启用（含 enabledPlugins / suppressedBuiltins 既有判定）
  + 受管清单声明了 kind: "command" 条目
  + 授权记录 capabilities 含 "command"
  + 记录 installDigest === 当前安装树摘要（computePluginInstallDigest）
  → 写 <dataPath>/generated-contribution-commands/*.md
  → 生成根按插件优先级进 commandRoots，交给既有命令所有者
```

- 任一条件不满足：不写文件、不登记根。之前生成的文件留在插件 data 目录但**不被扫描**（根不在 `commandRoots` 里），因此不构成可用命令。
- 摘要按需计算：只有"确有条目 + 记录已含 `command`"时才走整树摘要；链接、特殊文件、越界路径或读取失败一律按未授权处理（fail closed），不降级成"内容没法核验就放行"。
- `epoch` 不进入命令链路：命令没有逐调用绑定，不需要代次令牌。撤销会从记录里删掉该 kind 并递增 `epoch`，而每次插件发现都重读授权文件并重新比对能力集合与安装摘要，因此**撤销、卸载、内容变化不需要重载会话或重启进程**就生效；不存在"用旧 epoch 继续物化"的路径。
- 授权是 kind 级、对整组条目生效，不做逐条目授权。来源资格沿用授权写入侧的既有判定（只有宿主核验过摘要的 ZIP、官方种子与本机导入的受管快照可获授权），命令链路不再自建第二套来源判断。

## 优先级与冲突

插件的命令根优先级由既有发现顺序决定（数值越小越先扫描，先到先得）：

```text
插件 commands/ 声明目录          priority = p + 1
顶层 manifest.commands 生成根    priority = p + 2
声明式 command 生成根            priority = p + 3
user / project 命令根            既有优先级（低于插件的 p）
```

- **顶层 `manifest.commands` 与 `commands/` 目录行为不变**：它们不经过新门槛，仍在原有位置、原有优先级上生成与解析。声明式条目排在它们之后，只补名字，不顶替同名既有命令。
- 同插件内同名：先扫描者胜，后者由命令所有者按既有规则记 `custom_command_duplicate_name`（警告）并忽略。
- 与 user / project 命令同名：沿用既有的"先到先得"（用户与项目根先扫描），本切片不改顺序、不改胜负。
- 与内置或保留命令同名：沿用既有规则——`assemblePiSlashCommands` 让内置命令先占名，`resolveZCodeCustomCommandPrompt` 不展开保留名。本切片不在适配器里复制第二份保留名表。

## 验收

适配器层用真实安装记录、真实授权库存与真实生成目录验证（`adapters/src/plugins/contribution-commands.test.ts`）：

- 未授权：不生成文件、不登记根，命令所有者找不到该命令；同清单里顶层 `manifest.commands` 与 `commands/*.md` 照旧可用。
- 已授权（本机导入的记录 + `grantPluginCapabilities`）：生成目录出现、frontmatter 为 `description`、正文为 `prompt`；命令所有者从 `commandRoots` 解析出同一个命令并可读回正文。
- 撤销 `command` 后（`revokePluginCapabilities`，`epoch` 递增）不需要重载：下一次发现不再登记根，命令所有者不再解析到该命令。
- 安装树内容变化（摘要与记录不一致）后不再物化；停用插件时即便授权仍在也不物化。
- 命名与冲突：非法命令名被拒绝并记诊断、大写 `id` 规范化成小写命令名、条目间同名保留先出现的、与 `commands/` 或顶层 `manifest.commands` 同名时既有来源仍胜出。
- `kind: "prompt"` 条目在任何情况下都不生成命令。

Windows Electron 已通过插件商店安装 v1.0.0 无 MCP ZIP。桌面和配对 Web 均在授予后向本地模拟模型投递展开正文，撤销后在原会话投递原始斜杠命令。夹具见 [声明式命令 ZIP](../../openspec/changes/add-native-plugin-platform/fixtures/native-declarative-command/README.md)。

## 剩余工作（真实 ZIP 验收）

- 重启 Host 后的授权状态与被撤回命令仍需实机核对。
- 与同包顶层 `manifest.commands`、`commands/*.md`、user/project 同名命令的实际胜负与诊断呈现。
- 安装内容在授权后被改写、同版本重导入、卸载后重新导入时的命令可用性与"需要重新确认"提示。
- 4.5 其余部分（`prompt` kind、输入上下文、通知、问答、确认、进度、用户发起的会话输入）仍未接入。
