# Tasks

## 1. Host 来源状态与门禁（adapters）

- [x] 1.1 在 `apps/picode-cli/packages/adapters/src/plugins/marketplace.ts` 新增关闭来源集合的读取、判定与提交（按 `storageRoot` + 来源 ID）；提交在调用方锁内以原子替换落盘，顺序固定为"先登记、后开关"；验证：新增 `marketplace-source-toggle.test.ts` 覆盖文件缺失视为全开、显式关闭、残留未知 ID 被忽略且不报错、同一存储根并发写入后状态唯一
- [x] 1.2 落实"只有两种动作改变状态"：显式提交与真正移除（`removeMarketplace` 且该 ID 不再出现在 `extraKnownMarketplaces` 声明）；目录刷新、默认来源补齐、`materializeDeclaredMarketplaceForExplicitAction`、重复添加同一 ID 一律保留既有状态；验证：单测覆盖刷新后仍关闭、默认补齐后仍关闭、声明仍在时移除登记后仍关闭、声明已消失后重新添加为开启
- [x] 1.3 在 `ensureMarketplaceManifestAvailable` 与安装/预览/校验入口（`installMarketplacePlugin`、`previewMarketplacePluginInstall`、`validateMarketplacePlugin`、`updateZCodeMarketplacePlugin`）统一门禁，关闭时返回带明确 code 的错误且不解析包来源、不写安装记录；验证：单测分别覆盖"无缓存"与"有有效目录缓存"两种情形，断言均不产生包来源访问
- [x] 1.4 `resolveDependencyClosure` 与 `resolveDependencyClosureFromManifest` 在依赖来源关闭时以同一错误结束；验证：单测覆盖"依赖来源有有效目录缓存仍被拒"，断言诊断为来源已关闭且安装记录未变
- [x] 1.5 `describeMarketplacePlugin` 保留已安装副本优先读取，无本地副本且来源关闭时直接返回诊断、不调用 `ensureMarketplaceManifestAvailable`；验证：单测覆盖"有安装副本可读"与"无副本不回源"两条路径
- [x] 1.6 新地址登记校验保持既有语义：`validateMarketplaceSource` 与 `addMarketplace` 的 dryRun 在尚未识别来源 ID 时不套用开关；一旦识别出已关闭的同 ID，按来源已关闭结束且不物化；验证：单测覆盖"未知新地址可校验"与"同 ID 已关闭被拒"两种输入
- [x] 1.7 新增 `docs/specs/picode-plugin-marketplace-source-enablement.md` 记录存储位置、两种状态变更动作、判定点与在途语义，并在 `CONTEXT.md` 的「市场与来源」补充来源关闭术语；验证：文档所述判定点与 1.1–1.6 的实现逐条对应，术语与代码文案一致

## 2. Bootstrap 目录投影、刷新与 Host 函数

- [x] 2.1 `getZCodePluginsOverview` 投影：关闭来源的摘要保留、条目不进 `availablePlugins`，商店信息 join 跳过关闭来源，关闭期间不上报其过期刷新失败诊断；验证：bootstrap 单测断言摘要、条目、诊断三项，并断言该投影与新读方法复用同一构造
- [x] 2.2 `resolveMarketplaceRefreshTargetIds` 过滤关闭来源，`updateZCodePluginMarketplace` 显式单源与 `materializeDeclaredMarketplaceForExplicitAction` 对关闭来源返回明确诊断且不发起请求；验证：单测覆盖全量跳过、显式单源拒绝、声明来源拒绝物化，并断言其余来源的既有失败规则不变
- [x] 2.3 新增 `setZCodeMarketplaceSourceEnabled`（`bootstrap/src/plugins.ts`）：在 `withPluginStorageLock` 内提交显式目标值并返回 `{ id, enabled }` 回执；验证：单测覆盖正常切换、未知来源报错、重复提交同一目标值幂等且不产生游离错误
- [x] 2.4 新增只读聚合 `getZCodePluginsOverviewWithSources`：复用 2.1 的目录构造与门禁，结果 = 既有 overview 字段 + `marketplaceSources`；验证：单测断言既有字段与旧方法逐项一致，来源状态与 2.3 提交结果一致
- [x] 2.5 确认 `picode plugins marketplace add|remove|update` 复用同一 Host 函数从而继承门禁，且不新增开关子命令；验证：CLI 命令层单测或 dispatch 测试断言已关闭来源的 `update` 返回来源已关闭诊断

## 3. 共享协议、路由与"不支持"判定

- [x] 3.1 `packages/shared/src/picode-protocol/index.ts` 新增 `plugins/overviewWithSources`（结果 schema = 既有字段 + 必填 `marketplaceSources`）、`plugins/marketplace/setSourceEnabled` 及其最小回执 schema；`zcodePluginMarketplaceSummarySchema` 与 `zcodePluginsOverviewResultSchema` 保持不变；验证：schema 单测断言旧形状仍可解析、新方法结果缺少 `marketplaceSources` 时校验失败（缺失只由服务层对旧 Host 的降级产生）、显式空数组与缺失可区分，并运行 `pnpm typecheck`
- [x] 3.2 `bootstrap/src/picode-protocol/server.ts` 增加两个命令的派发，`transport-routing.ts` 只把 `setSourceEnabled` 归入写操作分类；验证：`transport.test.ts` 断言写操作串行、且 `plugins/list|overview|overviewWithSources|capabilities|describe` 在市场写入在途时仍被旁路
- [x] 3.3 `packages/services/src/picode-agent/picodeAgentService.ts` 增加新读方法与写方法的远端请求与 schema 校验，`picodeAgent.ts` 暴露对应接口，`pluginManagementService.ts` 新增 `getPluginsOverviewWithSources` 与 `setMarketplaceSourceEnabled` 并在 agent 返回 `-32601` 时降级为不带来源状态的旧结果；验证：`plugins-dispatch.test.ts` 覆盖合法与非法载荷、旧 agent 降级，断言 schema 校验失败时不落状态
- [x] 3.4 `packages/rpc/src/proxy-channel.ts` 的方法不存在错误补上 `code: -32601`，并在 `channelServer.ts`/`channelClient.ts` 的错误序列化中保留该 `code`（保留 `message` 文案兼容）；验证：rpc 单测断言旧 Host 缺方法时调用方拿到带 `code` 的错误，且其他错误的 `message`/`stack` 行为不变
- [x] 3.5 新增共享谓词 `isMethodNotFoundError`（识别 agent `-32601`、RPC `code: -32601` 与 `Method not found:` 文案后备）；验证：单测覆盖三种信号命中和超时、断线、校验错误、其他 RPC 错误不命中
- [x] 3.6 按协议规则同步 `packages/shared/src/picode-protocol-v4/`（命令名或类型映射需要时）；验证：协议相关单测与 `pnpm typecheck` 通过，且 v4 不产生第二份来源状态

## 4. UI 来源管理与国际化

- [x] 4.1 `packages/ui/src/store/pluginManagementStore.ts` 的加载流程改用新的读方法，仅在 `isMethodNotFoundError` 命中时回退旧方法并隐藏开关；其它错误保留已有目录并呈现错误态；验证：store 单测覆盖新 Host、旧 Host 回退、超时/断线不隐藏开关也不清空目录
- [x] 4.2 新增 `setSourceEnabled(marketplace, enabled, service)`：走 `runWorkspaceOperation` 的 `operationId` 忙碌态与 `contextGeneration`/`readGeneration` 守卫，回执后重读作为显示事实；验证：`pluginManagementStore.test.ts` 覆盖成功重读、重复提交同一目标值幂等、失败回滚显示态、迟到响应与目标切换后不覆盖
- [x] 4.3 `PluginStoreSourcesDialog.tsx` 每行增加开关（官方来源无移除按钮但必须有开关），关闭时展示影响提示文案，操作互斥仍按 `operationId` 禁用；验证：`packages/ui/test/picode-plugin-store-browser.mjs` 覆盖关闭/开启、忙碌态、官方来源行无移除但有开关、关闭后刷新按钮不再适用于该来源
- [x] 4.4 `PluginInventoryView.tsx` 的来源 chips 只渲染已开启来源，`PiCodePluginStoreView.tsx` 的自动刷新 effect 跳过已关闭来源；验证：浏览器验收脚本断言关闭来源 chip 消失、不为其发起自动刷新，开启后恢复呈现
- [x] 4.5 补充 `zh-CN`/`en-US` 文案（开关名、来源已关闭提示、关闭影响说明、旧 Host 无开关的降级呈现），排版使用 `text-ui-*` 且不引入任意字号；验证：`pnpm lint` 通过，抽查两种语言文案键完整、长文案在桌面与窄屏不溢出
- [x] 4.6 关闭来源后已安装插件仍可启停、读取配置、卸载与恢复内置插件；关闭后提交此前打开的安装预览确认会被拒绝；验证：浏览器验收脚本覆盖已安装视图条目保留、详情可读、预览确认被拒且授权未写入

## 5. 集成验证

- [x] 5.1 执行 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`，记录真实结果（含既有失败，不写成通过）
- [x] 5.2 在隔离环境验收市场来源启停，保留可复跑的命令、退出状态和脱敏界面记录或日志。
  - 产物预检：运行 `node scripts/build-desktop-agent-cli.mjs` 和 `pnpm --filter @picode/desktop build:no-runtime-assets`，确认实际加载的 Agent、桌面和 Web 产物含新功能。运行 `node packages/desktop/scripts/workspace-plugin-no-session-e2e.mjs`，再验证测试工作区已恢复、市场目标已绑定、来源行和开关已读取。
  - 桌面：验证关闭后重启保持、全量刷新与官方默认补齐不重置、仅声明未物化的来源可切换、重新开启立即投影已有缓存、关闭有缓存的依赖来源后跨市场安装被拒。
  - 配对 Web：使用桌面的手机远程控制入口挂接同一 Host，验证双向操作后的主动重读、重新挂接和桌面重启后重新配对。验收记录只保留来源状态与目录结果。
  - 独立目标：通过同一客户端从 A 切到存储根不同的 B 再切回 A，核对同名来源状态互不影响。独立 profile 的结果可作为存储隔离证据。
  - 时序：使用可暂停的测试市场，让桌面刷新进入处理，再由配对 Web 提交关闭，释放刷新后核对开关回执后的目录重读。七个场景证据齐备后勾选。
  - 本轮实测（同一套源码构建，均 exit 0）：
    - 产物预检：`node scripts/build-desktop-agent-cli.mjs` 与 `pnpm --filter @picode/desktop build:no-runtime-assets` 通过；`bundled-agents/win32-x64/glm/zcode.cjs` 含 `overviewWithSources`，`out/main`、`out/host`、`out/renderer` 与 `web/dist` 均含来源开关与新方法；`workspace-plugin-no-session-e2e.mjs` 3/3 PASS。
    - 必须先 typecheck 再重建桌面：`pnpm typecheck` 会让 `tsc -b` 把 host 的 tsc 产物写回 `out/host`，覆盖 tsup 打包结果（表现为 Host 启动即退出、`Cannot find module './hostDatabaseStartup.js'`）。重建后 `out/host/index.js` 为打包产物（不含该相对 import）才能启动，验收记录据此顺序执行。
    - 桌面 8 项 PASS：目标 Host 绑定、关闭后隐藏 chip/卡片但保留来源行、重开立即投影已有缓存、全量刷新只刷开启来源、仅声明未物化来源可切换、关闭依赖来源后父插件安装被拒且安装与授权文件不变、重启保持关闭且默认补齐不重置、重启后 chip 仍缺席。
    - 配对 Web 4 项 PASS：真实手机远控入口挂接同一 Host 后双向读取、桌面再次挂接复用缓存且零来源请求、桌面刷新在途时 Web 提交关闭并串行化（HTTP 暂停点观测 1 次拉取，释放后目录已隐藏）、桌面重启后重新配对读到持久关闭。
    - 独立目标：两个独立桌面 profile A 关闭 / B 开启、回到 A 仍关闭；同一客户端切入真实 Docker 工作区（临时容器、独立 `~/.PiCode` 存储根）后本地与远端各自读写 `disabled_marketplaces.json`，本地关闭 → Docker 开启 → 切回本地仍关闭。
    - 远端读取曾失败于 `Method not found: listPlugins`：桌面 Host 把远端 `ProxyChannel.toService` 代理展开成普通对象，丢掉了按属性动态解析的插件方法。现改为 Proxy 守卫并保留本地路径安装与成形状授权的拒绝语义，新增回归用例先在旧实现上失败、修复后通过。
  - 复跑：`node D:/tmp/picode-52/harness.mjs desktop|web|profiles|docker`（每次一个参数，失败非 0 退出），日志见 `D:/tmp/picode-52/{desktop-fixed,web-fixed,profiles-fixed,docker-fixed}.log`。脚本在隔离 profile 内运行，只记录来源状态与目录结果；配对地址、口令、cookie 与二维码不打印也不落盘。
- [x] 5.3 回归既有插件测试：`marketplace.ui-plugin.test.ts`、`default-marketplaces.test.ts`、`plugins-dispatch.test.ts`、`transport.test.ts`、`picode-plugin-store-browser.mjs`；验证：全部通过或明确列出与本变更无关的既有失败
- [x] 5.4 兼容取证：用不含新方法的旧客户端读取新 Host 目录成功；用新客户端连不支持来源状态的 Host 时开关隐藏且目录可用；构造超时/断线错误确认不被当作不支持；验证：记录四种组合的实测结果

## Workflow follow-up

- 归档前按项目评审要求完成 Review，并执行 `openspec archive add-plugin-marketplace-source-toggles`。
- 归档后确认主规范 `openspec/specs/plugin-marketplace-source-management/spec.md` 的 Purpose 与场景完整保留。
