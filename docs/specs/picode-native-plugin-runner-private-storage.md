# 原生 runner 的插件私有存储读写帧

OpenSpec `add-native-plugin-platform` task 4.1 的 runner 切片：运行中的原生动作可以读写**该插件自己、
该工作区**的私有存储。读走既有 `hostRead`（能力 `plugin.settings.read`），写走新增的 `hostWrite`
（能力 `plugin.settings.write`）。两条授权互不隐含；写入只经既有设置 owner，不新建第二份存储。

```text
Host ─ call {hostWrite: true} (已声明动作，要求 plugin.settings.write) ─> runner
runner ─ hostWrite {id: callId, sequence, capability, input?} ─> 同一动作
  Host: 仍在途且已发出 → 动作声明 + 已签发绑定 + 写等级 → 设置 owner 提交
       owner: authority.commit（准备前、提交前复核）→ 文件锁内再复核 → 原子替换文档
  Host: 完成后复核调用与授权 → hostWriteResult {id, sequence, status, output?}
```

## 产品规则

- 私有存储的命名空间是 `<storageRoot>/data/<pluginId>/settings-private/user` 与
  `.../settings-private/workspace-<hash>`，与既有插件数据同一个 `storageRoot`。文档是单个有界 JSON，
  Host 不解释插件语义。
- 目标（插件 ID、工作区）只来自 Host 装配：插件 ID 取自已签发绑定，工作区取自实例装配的附件工作区。
  帧里没有插件、工作区、作用域、路径或附件字段；出现即按协议错误终止该代 runner。
- 只有**工作区作用域**跑 runner 能取得这两条绑定（能力目录里两条 ID 的作用域都是 `workspace`）。
  会话、资源与 app 作用域的 runner 不能借用私有存储。
- 读写是两条独立授权：持有 `plugin.settings.read` 不等于能写，反之亦然。没有对应绑定的动作连
  子进程都不会启动（`plugin_runner_capability_not_granted`）。
- 私有存储需要区块声明执行授权及本次动作的私有读或写授权。区块列出动作前，Host 按方向检查目录与当前授权；Git 区块的私有存储动作不借用 Git 读取授权。已安装插件详情维持仅执行的既有契约。
- 两条方向各自还要通过公开能力目录：`supported` 仍为 `false` 时生产路径**即使已签发绑定、已批准
  授权也不装读写端口**，帧只拿到 `denied`，不读、不写、不进入任何命名空间。测试通过
  `capabilitySupported` 注入覆盖 `supported` 翻转前后的行为，生产不能借这个参数放宽。
- 生效时机：读每次直达当前文档，Host 不缓存；一次写落盘后，后续读即看到新值，运行中的其他调用
  不会自动收到通知。通知只在 `plugin.settings.changed` 被**明确 opt-in** 时启用；默认仍不发布事件，
  也不改变能力目录支持状态。值不经过配置 schema、凭据存储或 `${user_config.*}` 展开，与人类插件配置是两条路径。
- 文档键名按自有属性处理：合并、删除与读取都逐项按自有属性复制（`Object.defineProperty`），所以
  `__proto__` 这类键名能原样往返——写入后再读仍是同一个键，也不会改写对象原型。键名限额仍是
  长度 1..128 的非空字符串。

## 可选的私有文档变更事件（staged）

此节规定工作区区块的候选接线。订阅必须由贡献显式声明 `plugin.settings.changed`，并通过公开事件目录的可用性检查。当前公开目录仍关闭该事件。

- 唯一事件源是上述设置 owner。在工作区私有文档通过 `plugin.settings.write` 的授权原子提交成功后，owner
  才能发出失效通知；准备失败、校验拒绝、写入失败、撤权导致提交拒绝均不得通知。写入成功但调用者授权
  随后失效时，文档提交不回滚，但该绑定不得收到通知。
- 接收者必须是同一 `pluginId`、同一 workspace identity/path fallback 的工作区 runner，并同时满足：贡献声明
  事件、当前授权单独验证 `plugin.settings.read`、且当前 runner 代与租约仍有效。写授权不隐含读授权；
  私有存储只向自身插件可见，不能跨工作区观察。
- 通知仅包含有界的 dirty/current revision（不带键、值、用户配置、敏感值、应用设置或其他工作区标识）。
  它只提示读取当前私有文档，不提供变更历史、字段差异或文档快照。
- 每个订阅最多一个 in-flight 通知和一个 pending 最新 revision；合并只保留最新当前 revision。ACK 后可发送
  pending；租约关闭或权限撤销时丢弃在途与 pending。无持久化、重放、跨 runner 恢复或重试语义。
- revision 必须由同一文档提交 owner 在原子提交成功边界产生并保持单调；不能通过写后额外读取文档推测，
  也不能从调用帧、调用者输入或其他 workspace 的状态构造。

设置 owner 在原子替换成功后、释放文件锁前交付 `{ pluginId, workspaceKey }`。同一 runtime 的发布器在该回调中给活跃订阅分配内存 revision，将通知交给各自的 runner 租约。新订阅从开始接收时建立水位。旧 runner 未通告 `hostPluginSettingsChangesEvents: true` 时跳过此通道。

## 帧与限额

| 方向 | 帧 | 说明 |
| --- | --- | --- |
| Host→runner | `call.hostWrite: true` | 只有该动作声明了写等级能力且 Host 装了写端口时才出现；缺省不写该字段 |
| runner→Host | `hostWrite {id, sequence, capability, input?}` | `id` 必须在途且拿到过 `hostWrite: true` |
| Host→runner | `hostWriteResult {id, sequence, status, output?}` | `status` 为 `ok`/`denied`/`unavailable`；失败不回传 `output` |

- 读帧与写帧的 `sequence` 各自在同一动作内严格递增；重复或更小的序号按迟到帧丢弃且不回执。
- 单个动作至多 16 次读、8 次写；同一 runner 同时允许 2 个在途读、1 个在途写；每个 runner 的
  动作调用与帧率上限沿用 `PLUGIN_UI_RUNNER_LIMITS`。
- 入参上限沿用动作输入预算；实际数据限额（64 键、128 字符键名、4096 字符值、64 KiB 文档）由设置
  owner 校验。读只接受空对象；写只接受 `{ set?, clear? }`，且至少一项非空，多一个键就拒绝。
- 写是「按键合并/删除」而不是追加：同一意图重复送达不会产生第二份数据。

## 授权与失败语义

- 读：`authority.deliver` 在读前、读后各复核一次；撤权、重装、附件换代或租约轮换期间读到的值不
  交给子进程。
- 写：`authority.commit` 在准备前与提交前各复核一次；私有存储的读-改-写在**同一文件锁内**完成，
  并在替换文档前用同一绑定再复核一次。等待锁期间撤权 → 文档一字节都不改，也不重试。
- 越过 owner 提交点的写入保留真实结果；撤权只影响回执是否交付。
- 端口或帧失败回 `denied`/`unavailable`，不回放领域异常、堆栈、文件路径或凭据。回执不能入有界写
  缓冲时终止该代子进程并结算这一代在途动作；状态为 `denied`/`unavailable` 的失败回执走同一条
  路径。
- 成功回执（`status: "ok"`）不能入有界写缓冲时，那次写入已经越过 owner 提交点：终止同一代
  子进程、结算这一代在途动作，错误与诊断只说明「回执丢失、结果未知（可能已落盘）」，不得
  改写成「未持久化」，也不换下一代子进程静默重放这次写。
- 权限撤销、安装换代、附件 detach 或实例关闭后，旧实例与旧连接的帧不再被接纳。
- 当前 Host 经插件管理入口安装、更新或卸载时，库存提交记录变更的存储根与插件 ID。释放安装锁后，
  Host 在返回回执前复核这些绑定并关闭失效的区块和订阅。库存已经提交时，即使后续启用配置或授权清理失败，
  仍需结算旧租约。未提交的预览、dry-run 或失败请求保留有效租约。

## 产品验收

使用 `openspec/changes/add-native-plugin-platform/fixtures/native-private-storage/` 生成无 MCP 的 ZIP。在 Electron 与配对 Web 的 Git 面板中，通过宿主按钮写入样例值，再通过独立按钮读回。每次读只记录值是否匹配，验收文件不包含配置值或工作区标识。双端共用同一 Host 时，应读到同一工作区的写入。切换工作区后首次读取应为空。保留能力目录禁用的候选用于确认已批准授权也不会修改文档。

已实测：隔离候选产物在 Electron 中通过「从本地安装」安装 ZIP 并授权四项能力。默认工作区的 Git 面板用两个独立按钮触发写入和读取，依次得到 `write/ok` 与 `read/ok/matches:true`。从产品配对入口打开 390 × 844 的 Web 页面，返回工作区后通过同一区块读到了桌面写入的标记。随后在 Web 写入并再次读取成功。落盘路径哈希与默认工作区一致。另在 Electron 中分别给两个测试项目授权，`workspace-a` 写入后读回标记，`workspace-b` 第一次读取返回 `ok`、`matches:false`，且读取前后没有为 B 创建 `values.json`。

两端截图与不含配置值或工作区标识的回执位于 `D:/tmp/picode-native-acceptance/private-storage/`。ZIP 的 SHA-256 为 `9d7ae2cc50dfff941ced16c0e7477361517d22475efdff51d8956f5f7111277e`，隔离候选 Agent 的 SHA-256 为 `1bd5a64f4baaf4443022ff1c258194a8497d16427cf33bbbfdbd66dc6fc0e8e4`。只有隔离候选产物启用了私有存储能力。测试环境设置了 `ZCODE_DATA_BASE_DIR`、`ZCODE_STORAGE_DIR`、`ZCODE_SESSION_DB_PATH`、`PI_CODING_AGENT_DIR` 和隔离 `USERPROFILE`，将任务索引、安装授权、会话数据和 Pi 转录与日常环境分开。

## 不覆盖

- 会话、资源与 app 作用域的 runner（`session.panel`、`app.page`、`settings.section`）。
- 隔离页面与宿主组件树的私有存储读取（4.1 的页面入口）。
- `plugin.settings.changed` 订阅的持久化和回放。
- 私有存储目录发布与产品侧禁用候选复验。公开目录的 `plugin.settings.read` 和 `plugin.settings.write` 仍为 `supported: false`，禁用条件已有定向测试。
