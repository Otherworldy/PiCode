# 插件市场来源启停

OpenSpec：`add-plugin-marketplace-source-toggles`（本文件是可执行约束摘要，规范正文在 `openspec/changes/add-plugin-marketplace-source-toggles/`）。

## 状态所有者

- 唯一所有者：目标 Host 的 `pluginStorageRoot`。状态文件 `disabled_marketplaces.json`（`{ version: 1, disabledMarketplaceIds: string[] }`），与 `known_marketplaces.json` 是**两个独立文件、两次独立提交**，不构成跨文件事务。
- 读取：`listDisabledMarketplaceIdsSync` / `isMarketplaceSourceEnabled`（adapters 市场模块）。
- 提交：`setMarketplaceSourceEnabled`（显式目标值，幂等，原子替换）。调用方负责加 `withPluginStorageLock`：协议层 `plugins/marketplace/setSourceEnabled` 已加锁，不得在 bootstrap 内再嵌套。
- 状态只由两种动作改变：显式提交；用户真正移除来源且该 id 不再出现在 `plugins.extraKnownMarketplaces`（由 bootstrap 编排 `removeMarketplace` 后清理）。刷新、默认补齐、声明物化、重复添加同一 id 一律保留状态；显式新增一个既不在 known 也不在声明中的 id 视为新来源，清理残留关闭记录。

## 判定函数与判定点

统一判定：`assertMarketplaceSourceEnabled({ marketplace, storageRoot })`，错误 `MarketplaceSourceDisabledError`（`code: "marketplace_source_disabled"`）。

| 判定点 | 行为 |
| --- | --- |
| `ensureMarketplaceManifestAvailable` | 关闭时先抛错，**有缓存也不放行** |
| `installMarketplacePlugin` / `previewMarketplacePluginInstall` / `validateMarketplacePlugin` | 入口再判一次；关闭时不解析包来源、不写安装或授权记录（含关闭前打开的预览确认） |
| `updateMarketplace` | 关闭时拒绝刷新（全量刷新由 bootstrap 先过滤目标） |
| `resolveDependencyClosure` / `resolveDependencyClosureFromManifest` | 依赖来源关闭即按同一错误结束，不读其清单 |
| `describeMarketplacePlugin` | 已安装副本优先；无副本且关闭时直接返回诊断，不回源 |
| `validateMarketplaceSource` / `addMarketplace` | 新地址（未识别 id）保持既有校验；识别出已关闭的同 id 时按关闭结束，不物化 |
| `getZCodePluginsOverview` / `listPlugins` 投影 | 摘要保留，可安装条目、商店信息 join、更新 pin、刷新失败诊断全部排除关闭来源 |
| CLI `plugins marketplace add|remove|update` | 复用同一 Host 函数，自动继承门禁；不新增开关子命令 |

## 在途语义

- 关闭提交后**新发起**的操作被拒绝；提交前已被接受的刷新/安装/更新按既有序列完成。
- 关闭前打开的安装预览：预览本身已完成，但最终确认发生在关闭之后，必须在入口被拒绝，且不写授权与安装记录。
- 幂等目标值合法；只丢弃失去归属的响应（目标切换、上下文换代、较新请求已回执）。

## 协议兼容

- 旧方法 `plugins/overview` 与既有 schema 形状不变；新能力经 `plugins/overviewWithSources`（结果 = 既有字段 + 必填 `marketplaceSources: [{ id, enabled }]`；该方法自身必须返回该数组，缺失即校验失败）与 `plugins/marketplace/setSourceEnabled`（最小回执）提供。`marketplaceSources` 缺席只发生在服务层对旧 Host 的降级：回退旧方法后返回的旧形状结果里没有这个字段。
- 客户端只在确认“方法不存在”（agent `code: -32601`、RPC 通道同类错误及 `Method not found:` 文案）时降级。超时、断线、校验失败一律按失败处理，保留已显示目录。
- 桌面 `desktop-continuous` 与配对 Web `web-remote-replayable` 都经各自的附件将市场读写转发到选定 Host。非本机桌面附件的权限守卫须保留远端 RPC 代理动态提供的插件方法，包括 `listPlugins`、新旧目录读取及来源开关。本地路径安装与成形状能力授权仍由现有权限规则决定。

```text
桌面或配对 Web → 附件权限守卫 → 目标 Host 的插件服务 → 来源状态提交 → 回执后重读
```

## 不变量

- 关闭来源不卸载插件、不撤销授权、不清配置、不删同源缓存，不改插件启用状态；已安装副本继续可读。
- 本地导入（`picode-local`）、内置插件种子与「恢复内置插件」、`Pi 插件` User/Project 作用域不受来源开关影响。
