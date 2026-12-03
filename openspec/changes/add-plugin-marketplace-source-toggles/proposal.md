# 提案：插件市场来源支持单独关闭与开启

## Why

「设置 → 插件 → PiCode 插件 → 插件来源」目前只能添加、刷新和移除来源：官方来源连移除都不提供（`PluginStoreSourcesDialog` 的 `isRemovableMarketplace` 直接排除公开来源），因此用户无法在不卸载任何插件的前提下让某个来源停止联网刷新和出现在可安装目录里。关闭来源应当是分发层面的操作，与插件是否安装、是否启用相互独立。当前缺少这个中间态，用户只能被迫接受所有来源的目录拉取，或者删除个人来源后丢失目录关联。

## What Changes

- 「插件来源」管理弹窗为每个市场来源提供独立开关，覆盖两条默认官方市场（`picode-plugins-official`、`zcode-plugins-official`）、手动添加的个人来源，以及 Host 用户配置 `plugins.extraKnownMarketplaces` 中声明但尚未物化的来源。没有历史记录的来源默认开启。
- 关闭来源后：其可安装条目从可安装视图、搜索、筛选与精选区隐藏，可安装视图的来源 chips 不再呈现该来源；自动刷新、手动单源刷新与全量刷新都跳过它；来源管理弹窗保留该行与开关，仍可重新开启。
- 关闭来源后：从该来源发起的市场安装、安装预览、更新与来源校验被拒绝并返回「来源已关闭」的明确结果，按来源 ID 的显式刷新返回同一类明确结果而不是静默跳过；全量刷新跳过已关闭项，其余来源仍按既有选择范围、节流与失败规则处理。
- 关闭期间不得借已有目录缓存绕过：缓存清单不能用来访问包来源、验证、安装、更新或满足跨市场依赖；只有已安装副本允许继续本地读取。对还没有可识别来源 ID 的新地址，登记校验保持既有语义，识别出同 ID 后才受开关约束。
- 关闭来源不重置、也不因内部重新登记而改变：目录刷新、默认来源补齐、配置声明物化、重复添加同一来源都保留既有开关状态。只有用户真正移除来源（且该 ID 不再被配置声明）后再次添加，才视为新来源而默认开启。
- 关闭来源不影响已安装插件：其插件保持原有启用、配置、授权与数据，可继续启停、配置、卸载和恢复；关闭来源本身不触发卸载、不撤销授权、不删除同源缓存。关闭前已打开的安装预览在关闭提交后最终确认被拒绝；关闭提交前已被接受的操作按既有序列完成。
- 重新开启后先投影同源仍然有效的缓存，缓存缺失时才按既有刷新规则获取；现有手动刷新与节流后的自动刷新照常可用。同 ID 异来源与保留 ID 的校验保持现状。
- 目标 Host 是来源开关状态的唯一所有者，状态按 Host 存储根与来源 ID 持久化并在重启后保持；桌面本地 Host、远程工作区目标与配对 Web 走同一份状态。
- 协议保持旧形状可用：既有 `plugins/overview` 的请求与响应 schema 不变，来源状态通过新增的只读方法与返回字段提供。旧客户端连新 Host 仍能正常读取目录；新客户端遇到不支持该能力的 Host 时隐藏开关并保留原有目录行为。
- 兼容边界不变：`Pi 插件` 的 User/Project 作用域、本地 ZIP 与目录导入（`picode-local`）、随应用分发的内置插件种子与「可恢复内置插件」入口都沿用各自既有路径。所有来源都关闭是正常空态，可随时重新开启。

**BREAKING**：无。既有协议方法与响应形状保持兼容。

## Capabilities

### New Capabilities

- `plugin-marketplace-source-management`：定义 PiCode 插件市场来源的启停状态归属与持久化，关闭后对目录投影、刷新、安装/更新/校验与跨市场依赖的门禁语义，已安装插件不受影响的边界，以及新旧客户端与 Host 的双向读取兼容。

### Modified Capabilities

无。现有 OpenSpec 主规范（`conversation-history-window`、`pi-history-and-guide-projection`）不覆盖插件商店行为；与插件商店相关的既有约束在 `docs/specs/picode-plugin-catalog-loading-availability.md` 等仓库文档中，本变更不改变它们的结论，只新增来源级门禁。

## Impact

- **共享协议**：`packages/shared/src/picode-protocol/index.ts` 新增只读方法 `plugins/overviewWithSources`（结果 = 既有 overview 字段 + 可选的来源状态列表，`zcodePluginMarketplaceSummarySchema` 不改）与写入方法 `plugins/marketplace/setSourceEnabled`（最小回执，不改 `zcodePluginsMarketplaceMutationResultSchema`）；`packages/shared/src/picode-protocol-v4/` 按协议改动规则同步。
- **服务与客户端**：`packages/services/src/plugins/pluginManagement.ts`、`pluginManagementService.ts`（新增读方法，Host 侧把"agent 不支持"归一化为"无来源状态"）、`packages/services/src/picode-agent/{picodeAgent.ts,picodeAgentService.ts}`。已 retired 的 `IPluginsService`（`packages/services/src/plugins/plugins.ts`、`pluginsService.ts`）与 `packages/ui/src/store/pluginStore.ts`、`usePlugins.ts` 不在此列。
- **RPC 通道**：`packages/rpc/src/proxy-channel.ts` 的方法不存在错误与错误序列化，用于让"对端不支持"判定不长期依赖文案（`packages/rpc/src/channelServer.ts`、`channelClient.ts`）。
- **Host 逻辑**：`apps/picode-cli/packages/bootstrap/src/plugins.ts`（`resolveEffectiveMarketplaceRecords`、`resolveMarketplaceRefreshTargetIds`、`materializeDeclaredMarketplaceForExplicitAction`、`updateZCodePluginMarketplace`、安装/预览/校验入口），`apps/picode-cli/packages/adapters/src/plugins/marketplace.ts`（来源开关存储、`ensureMarketplaceManifestAvailable`、`addMarketplace`/`removeMarketplace`、`describeMarketplacePlugin`、`validateMarketplacePlugin`、`resolveDependencyClosure` 与 `resolveDependencyClosureFromManifest`）。`bootstrap/src/picode-protocol/{server,transport-routing}.ts` 注册命令与写分类。
- **UI**：`packages/ui/src/settings/{PiCodePluginStoreView,PluginStoreSourcesDialog,PluginInventoryView}.tsx`、`officialMarketplaceAutoRefresh.ts`、`packages/ui/src/store/pluginManagementStore.ts`、`packages/ui/src/settings/pluginStoreListing.ts`，以及 `zh-CN`/`en-US` 文案。桌面与手机 Web 共用同一实现，需遵守 `DESIGN.md` 的 `text-ui-*` 规范与 `CONTEXT.md` 的市场术语。
- **CLI**：`picode plugins marketplace` 现有子命令（`add`/`remove`/`update`）必须走同一门禁判断，不新增开关子命令。
- **不涉及**：插件运行时发现与装配、能力授权存储、会话与工作区身份逻辑。
