# PiCode 插件配置接入原生设置 owner 的切片

OpenSpec `add-native-plugin-platform` task 4.1 的产品切片：把**现有的人类插件配置保存/清除/读取**
（`plugins/configure` 与插件列表/设置抽屉 DTO）接到已存在的插件设置 owner 与既有凭据存储上，
并且只对满足显式声明条件的本地安装包生效。

适配器实现已在 `apps/picode-cli/packages/adapters/src/plugins/settings/`；本切片只做接线，
不新增存储。详情抽屉写敏感值时使用可选请求属性 `credentialOptionKeys`，不改变读取 DTO。

## 产品规则

- 接管条件只看**权威元数据的声明**，不看运行期解析结果：
  1. 该插件当前是**本机导入的安装包**：`installed_plugins.json` 里有它的安装记录，
     `marketplace === "picode-local"` 且记录带本地来源标记（`source.source === "local"`），
     discovery 来源为 `cache`。普通目录（`plugins.dirs`）、官方内置、市场安装不接管。
  2. 该插件**显式声明了设置字段**：清单 `userConfig` 至少声明一个字段。设置 schema 的唯一来源
     仍是这份声明（`pluginSettingsSchemaFromManifest`），宿主不发明字段。
  3. 该插件**没有 MCP 声明**：`declaredMcpServerNames` 为空（这份清单包含清单 `mcpServers`
     与包内 `.mcp.json` 的声明），官方 Host 注入的 MCP 连接名为空，且没有针对该插件的
     error 级诊断。判定必须用声明而不是解析后的 `mcpServerNames`：未启用插件的解析结果为空，
     用它会把「有 MCP 但当前停用」的插件错判成无 MCP。
- **载入失败 fail closed**：清单里的旧形态（MCP 承载的 `ask`/`status`、声明 `server` 的贡献）
  与读不出来的 `.mcp.json` 都会留下 error 级诊断并让声明集合变空。只要该插件还有 error 级诊断，
  就不接管，按旧路径处理——宁可留在旧语义，也不把读不到的声明当成「没有 MCP」。
- 不接管的插件保持今天的行为完全不变：旧配置入口把标量值（含声明为 sensitive 的明文）
  写进 `plugins.options[pluginId]`，`${user_config.*}` 展开、MCP/UI_PLUGIN/混合插件、
  非本地来源包、官方内置包都不受影响。
- `credentialOptionKeys` 是整批提交的约束。Host 在存储锁内重新检查接管条件，并要求每个列出的键在当前清单中仍是敏感字段且携带待写入值；校验失败不写入其他键。旧 Host 的严格 schema 拒绝未知属性，旧客户端不发送该属性，兼容路径不变。
- 键名是数据，不按 JS 原型语义解释：解释已存层、迁移输出与视图投影里逐项复制按键名的值一律写自有属性（`Object.defineProperty`），不用 `obj[key] = value`。因此 `__proto__` 这类自有键不会在往返里静默丢失，也不会把本地对象的原型换成配置值。
- 接管的插件由 `pluginSettingsOwner` 唯一定义写入语义：值仍写既有 `plugins.options[pluginId]`
  （含 `$settingsVersion` 信封版本），声明为 sensitive 的字段只经既有 shared credential store
  （User / Workspace 各自命名空间），配置文件里不出现明文。
- 一次保存是**一次提交**：界面一次提交多个键（以及同时清除若干键、写入/清除敏感字段）时，
  owner 端口的 `writeBatch` 在一次授权提交里完成「待迁移明文 → 凭据 → 本次敏感写入/删除 →
  一次配置原子写」。不允许因为界面拆成多个键就变成多次独立提交，从而只落一半。
- `dryRun` 语义不变：只解析目标，不写配置、不写凭据、不迁移。
- 恢复继承语义不变：`plugins/resetConfig` 的 Workspace 仍只删除启用开关覆盖，不动 options；
  User 仍整条删除。本切片不改 reset，也不因为接管而新增清理凭据的路径（见「已知边界」）。
- 读取投影（列表/设置抽屉 DTO）对接管插件来自设置视图：
  - 只交出**已保存的**非敏感值（来源 `user`/`workspace`），键名与 `optionSources` 一致；
  - 不交出敏感值；已配置的敏感字段只给出所属层（`optionSources` 的 user/workspace），
    与既有列表遮蔽一致（设置抽屉靠它显示归属徽标与「清除」入口），凭据只回答是否存在，
    不回读明文；
  - 不把清单默认值当成已保存值（`optionSources` 只有 user/workspace，`default` 来源的字段
    不进 DTO），`$settingsVersion` 等宿主键也不出现在 DTO；
  - 视图不是 `ok`（版本迁移失败、存量明文敏感值尚未迁移）时，一个值都不交：配置里的明文
    敏感值不经过设置界面读出，用户仍可在设置界面保存来完成迁移；
  - 声明本身（`userConfig` 的 `title`/`type`/`required`/`default`）照旧随 DTO 下发，与今天一致：
    本切片只保证 `configuredOptions`/`optionSources` 不含默认值、秘密值与宿主键。
- 未接管插件的 DTO 保持原样：`configuredOptions` 按声明过滤掉 sensitive 键，`optionSources`
  逐键给出来源，缺省值不写入。

## 所有权与提交路径

```text
设置抽屉保存（Renderer，一次提交 options + clearOptionKeys）
  → plugins/configure（敏感写入带 credentialOptionKeys）
  → bootstrap configureZCodePlugin
      withPluginStorageLock(storageRoot) 内重新解析安装与配置
      选择目标插件（选择器语义不变）
      dryRun → 返回，不写任何存储
      接管？ ── 否 ─→ 既有 updatePluginOptionsInFileConfig（原样）
              └─ 是 ─→ pluginSettingsOwner.writeBatch（一次授权提交）
                         prepare（无副作用）：字段校验 + 该层解释与迁移计划
                         write（唯一落盘点）：凭据迁移 → 敏感写入/删除 → 一次配置原子写

插件列表/设置抽屉读取
  → plugins/list
  → bootstrap resolveZCodePlugins（一次 discovery）
  → 接管插件：pluginSettingsOwner.read（只读，不写盘、不取凭据状态）
  → 非接管插件：既有 configuredOptions/optionSources 投影
```

人类提交没有插件 principal：owner 端口的 `authorize/commit/deliver` 由 Host 侧直接实现为
「用户已通过设置界面发起」，不新增第二份授权状态，也不把插件能力授权当作人类配置的前提。

## 已知边界

- 凭据与配置文件没有共同提交点（沿用 `picode-plugin-sensitive-settings-migration.md` 的
  既有结论）：凭据写成功、配置原子写失败时是「凭据新值 + 配置旧明文」，下一次提交按同一
  顺序重试且幂等。本切片不引入补偿或第二份状态。
- `plugins/resetConfig`（User 作用域）删除 `plugins.options[pluginId]` 时不会删除同名凭据键；
  保留 reset 的既有语义是本切片的要求，清理旧凭据留待后续任务。
- 只接管已经存在的两种设置视图（User 默认值、Workspace 覆盖）。插件私有存储的页面入口
  （`session.panel`/`pages` 等）不在本切片。
- DTO 不新增字段：敏感字段「是否已配置」不单独发布（只凭 `optionSources` 归属表示已配置）。
- 自有键名只在设置 owner 的这一段内保证往返：`plugins.options` 的真实文件读取还要经过既有配置合并（另一所有者），它当前丢弃 `__proto__` 这类键，所以清单声明同名字段时视图仍读不到已存值。配置合并是否保留任意键名不在本切片范围。
- 保留配置重装：非敏感值随 `plugins.options[pluginId]` 保留（卸载时显式 `keepData`），敏感值在共享凭据存储里按 `plugin-settings:<pluginId>:…` 命名，卸载路径不枚举这些键；因此同 ID 重装仍能读到已配置状态。反过来说，彻底的普通卸载也不清理残留凭据，敏感值会随重装回来；清理凭据属于卸载所有者，本切片不改。

## 验收

- 本机 Desktop 与配对 Web 的本地工作区详情抽屉都能通过既有插件管理服务提交 User 配置。两端保存后重新读取同一 Host 的已提交配置。独立 Web 及远端工作区沿用原入口。
- 本地安装、声明 `userConfig`、无 MCP 声明的插件：保存非敏感值后配置里出现该值与
  `$settingsVersion`；保存敏感值后凭据文件里有加密值、配置文件无明文；再次读取列表 DTO
  只有非敏感已保存值与来源，没有明文、没有默认值、没有 `$settingsVersion`。
- 同一次保存同时给出值、清除键、敏感新值与敏感清除键：一次配置原子写，凭据与配置同时正确；
  任一提交前校验失败（未知键、类型不符、敏感键走错入口）时磁盘不变。
- `dryRun` 保存不产生配置写入也不产生凭据写入。
- Workspace 覆盖只改该工作区：User 层值与其它工作区不受影响，DTO 在 User 视图里仍只显示
  User 来源。
- 声明 MCP（清单 `mcpServers` 或 `.mcp.json`）的本地包、`${user_config.*}` 引用 MCP 的包、
  官方内置包、`plugins.dirs` 目录包：保存仍走旧路径，明文写配置、无 `$settingsVersion`、
  DTO 形态与今天一致。
- `.mcp.json` 读失败等 error 级诊断存在的本地包：不接管，按旧路径保存。
- 本机导入包默认启用、卸载保留数据与恢复继承行为不变。
