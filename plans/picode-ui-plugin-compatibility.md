# PiCode 插件页与 ZCode UI_PLUGIN 兼容实施计划

## 背景与目标

`main` 已回退至 `bb45758c`。`1557b668` 仅作为 UI 参考，不恢复或整笔 cherry-pick。保留「PiCode 插件 / Pi 插件」×「已安装 / 可安装」设计；`UI_PLUGIN` 是 PiCode 唯一原生插件机制，复用 ZCode 的清单、MCP Apps 宿主及插件市场，支持从兼容的 ZCode 插件源安装发布产物。

## 推荐方案

### 页面和分类

- 「设置 → 插件」是统一入口。一级为「PiCode 插件 / Pi 插件」，二级为「已安装 / 可安装」，普通进页默认「PiCode 插件 / 已安装」。切换任一级保留另一层选择和搜索词；一级计数是该类已安装数，不随搜索变化，数据未知时不显示假计数。
- 恢复 `1557b668` 的视觉和交互：单列紧凑行、列表内滚动、来源 chips、PiCode 详情抽屉、行菜单、共享卸载确认，以及安装/更新/卸载反馈；支持中英文、窄屏、键盘和减少动态效果设置。Pi 的推荐、目录、安装来源与 User/Project 作用域仍在 Pi 侧。MCP、技能、命令等独立设置页不改分组。侧栏、设置页与历史入口都落到同一页：浏览打开「可安装」，添加来源打开「可安装」并弹出来源表单，指定 PiCode 插件则按该 Host 的目录/库存定位详情（已装优先；找不到时提示，不切换 Host）。复用一条设置导航意图，设置已打开也能消费，不另建商店。
- 按**安装所有者**分组，不按插件文件名或能力判定。PiCode 管理的普通 MCP、技能等包仍正常展示、安装和管理，不是第三套机制，也不冒充 `UI Plugin`。`UI Plugin` 是交互能力，不作安装门槛：侧栏由有效 `ui.surfaces` 声明，工具附页由运行时 `_meta.ui.resourceUri` 提供。首版不加目录专用类型字段，不为展示标签去下载未选中的包或启动 MCP；没有可靠信息时不贴标签，也不标为「无 UI」。

### 兼容来源与平台

- 从「PiCode 插件 → 可安装 → 添加来源」显式添加 ZCode 发布的兼容市场。保留现有 `zcode-plugins-official` 的 ID、刷新、安装和内置恢复；不把保留 ID 的仓库根或 CDN 复制成个人来源，也不默认订阅新的外部源。内置恢复继续调用 `restoreBuiltin`，在「已安装」提供独立恢复入口，不算已安装，不走下载。不因来源被移除而移除已安装包或数据；原来源重新添加前不可更新。
- 复用现有 Host 支持的 Git/GitHub、HTTP(S) 市场 JSON 和本地市场目录。接受的是目录及其引用的**已构建可运行产物**，不把 GitHub 网页链接、`ui-plugins/<name>` 源码目录或缺产物的仓库当作市场。首个实际来源使用固定版本的 ZCode `dist/local-marketplace`；网络路径用同版产物验证 HTTP(S) 目录到实际下载/安装，目录需引用可访问的 Git 仓库或 ZIP 等受支持的网络产物，不能假设相对本地路径会转成下载地址。ZIP 沿用 SHA-256 校验。实际线上地址未验证，不写死、不宣称全量兼容；首版不在客户端编译插件，也不新增 ZCode 专属安装器。
- 直接兼容 `.zcode-plugin/plugin.json`、现有配置/数据路径及 MCP Apps 语义。交互只承诺 **Desktop 本地工作区**；Desktop 远端、Web、手机保留已有管理范围和普通 MCP 工具记录，不新增交互页。安装和页面可用是两件事，安装成功不代表 MCP 已连好；已有会话继续使用现有重载入口。保持页面沙箱和工具审批，不为兼容放宽 CSP 或开放 Node；页面沙箱不隔离 MCP 服务进程。**不恢复** PiCode 专用 `.cjs` Agent 加载器、`extension.apiVersion`、旧 API 版本徽标或官方源退役过滤；不限制 Pi 扩展或 MCP 服务使用 `.cjs` 实现。

### 状态所有者与事件顺序

```text
设置页意图 -> 共享搜索 / 分类 / 状态（页面拥有）
  PiCode -> 所选目标的 pluginManagementService -> Host（市场、安装记录与配置）
         -> 操作回执 -> 该目标重新读取目录/库存 -> UI 投影
  Pi     -> 所选目标的 Pi 会话服务 -> Pi（包与 User/Project 配置）
  使用   -> 本地会话的 MCP 服务 -> 既有 UI_PLUGIN bridge -> Desktop 页面沙箱
```

PiCode 市场操作使用目标 Host 的 User inventory，不能把 Pi 的 Project scope 当成安装目标。保留 `workspaceIdentity?.trim() || workspacePath`、`remoteSessionId` 与实际附件的既有解析。远端未连接时禁止写入，不静默回退本机；桌面目录选择只用于路径对该 Host 可见的本地操作。目标切换保留页面选择，但关闭旧目标的详情和确认框。现有管理 store 的库存、详情和写入回执都按目标身份、实际附件与配置范围检查归属；写成功后推进读取代次，不复用写前请求。安装、更新、启停、卸载成功后，侧栏从同一目标的变更信号触发现有 `listSurfaces`；不双写库存，不新增事件通道。不改 Desktop / 手机的会话流式订阅。

## 关键文件与复用

| 实施位置                                                                                                                                                                                                      | 修改与复用                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/ui/src/settings/SPEC.md`、`CONTEXT.md`、`UI_PLUGIN.md`、`UI_PLUGIN.en.md`                                                                                                                           | 先补产品 spec；更新已过时的商店入口术语，双语记录来源格式、真实安装步骤和平台边界。不复活已撤回的 `.cjs` 文档。                                                                                                                                                                               |
| `packages/ui/src/settings/PluginsSection.tsx`、`packages/ui/src/SettingsPage.tsx`、`packages/ui/src/App.tsx`、`packages/ui/src/lib/settingsNavigation.ts`                                                     | 用现有 `Tabs`、`SettingsSearchInput` 组织合并页。复用设置导航意图传递商店目标，处理现有 `pluginStoreNavigation.ts` 入口及 `packages/ui/src/app-shell/useWorkspaceTaskNavigation.ts` 的历史重放；添加来源不再离开设置后重进。按需从历史 `PluginInventoryView.tsx` 取展示骨架，不搬旧分类代码。 |
| `packages/ui/src/settings/PluginStoreCard.tsx`、`PluginStoreDetailView.tsx`、`PiPluginsSection.tsx`、`PiPluginMarketView.tsx`、`PluginUninstallConfirmDialog.tsx`、`packages/ui/src/styles.css` 与双语 locale | 复用行操作、详情数据、Pi 搜索/安装及确认组件；恢复行布局和动效。复用 `AddMarketplaceSourceDialog`、`PluginStoreSourcesDialog`，不复制安装、卸载或来源表单。                                                                                                                                   |
| `packages/ui/src/settings/pluginStoreListing.ts`、`packages/ui/src/store/pluginManagementStore{,Loading}.ts`、`packages/ui/src/hooks/useWorkspaceServices.tsx`                                                | 沿用 `buildStoreItems` 和 `storeItemMatches`；若有仅剩安装记录、没有运行时元数据的条目，合并到同一投影，保留卸载入口。沿用 `useWorkspaceServicesResolution` 和现有 `IPluginManagementService`；补上现有 store 对附件换绑、迟到详情及写后读的保护，不并建库存 store。                          |
| `packages/ui/src/plugin-ui/adapters/usePluginUiSurfaces.ts`、`usePluginUiHost.ts`                                                                                                                             | 将侧栏从旧 `pluginStore.ts` 指纹切到现有管理 store 的目标变更，继续调用 `listSurfaces`；不改宿主与沙箱能力。                                                                                                                                                                                  |
| `apps/picode-cli/packages/adapters/src/plugins/marketplace.ts`、`apps/picode-cli/packages/bootstrap/src/picode-protocol/plugins.ts`                                                                           | 复用现有来源解析、版本安装、启停、更新与卸载；**默认只加测试，不改接口**。若真实产物暴露兼容问题，先补 Host 回归再修对应入口。首版不新增共享协议字段、数据表或启动路径。                                                                                                                      |
| `packages/ui/src/settings/PiPluginsSection.test.tsx`、`packages/ui/test/picode-plugin-store-browser.mjs`（新增）、`packages/desktop/scripts/mcp-apps-host-e2e.mjs`                                            | 保留 Pi 回归，参考历史商店 Electron fixture 重建插件页场景；复用现有桌面宿主 fixture 校验 MCP Apps，不拿宿主直连测试代替设置页真实安装验收。                                                                                                                                                  |

## 兼容样本记录

- **Windows x64、Excalidraw 0.2.3 / 0.3.4**：使用上游发布 ZIP 中的产物，核对 `.zcode-plugin/plugin.json`、服务入口、`ui.surfaces` 与 SHA-256；0.3.4 的摘要与上游目录一致（`3ff2bbe7bfbf906bc19ee79cbbd3797daa5b6fb2f8b60513ca7793b7914ed7f3`）。CLI 通过本地市场及 loopback HTTP 目录配上游 ZIP 两条路径实装 0.3.4；隔离的真实 Desktop 设置页实装本地市场 0.3.4。这不代表验证了上游公开市场 URL 可以直接添加。
- **真实产物的 Electron 沙箱验证**：0.2.3 打开画布，MCP 编辑后读回同份数据；关闭旧会话后更新到 0.3.4，重开仍读到同一画布。启停会改变 surface 清单；活跃 MCP 持有 SQLite 时 Windows 报 `EBUSY`，修复后的卸载保留安装记录及入口；关闭持有 SQLite 的 Agent 后重试成功，新会话不再返回该 surface。不宣称热卸载通过。
- **夹具验证**：无 `ui.surfaces` 的最小包仍可安装并从 tool row 呈现附页。生产 CSS 的 Electron 插件页夹具和现有 MCP Apps 链通过。
- **真实 Desktop 运行阻塞**：给隔离 profile 补齐 Pi `models.json` 后，会话能发送消息，也能在侧栏列出 Excalidraw。点击打开会报 `This session does not support the requested Core capability`：`mcp-ui/protocol.ts` 的 `openMcpUiInstance` 经 `legacyApp(record)` 拒绝 Pi-hosted 会话。现有沙箱验证跑的是旧会话路径，不能证明新 Pi 会话的面板、工具附页或聊天联动可用。该 bridge 需切到 Pi 会话拥有的 MCP 连接，本次不做运行时重构。

## 实施步骤

- [x] **先定 spec 和测试。** 确认目标模块架构上下文；写入分类、来源、平台、失败与兼容规则，先补目录/安装记录投影、来源错误和目标切换测试。记录真实样本的来源、版本、平台及可测试的更新版本；缺真实安装产物是兼容验收阻塞，不把 fixture 冒充 ZCode 实测。
- [x] **恢复展示与导航。** 从 `1557b668` 单独取布局、状态和动效，接当前 Pi 与 PiCode 数据。来源失败只影响该来源；空目录可以添加来源；不覆盖已有官方源、内置恢复和 Pi User/Project 语义。基于 `DESIGN.md` 对照宽窄屏后再接真实 Host。
- [x] **接入安装链并验证。** 复用目标 Host 的添加、刷新、安装、启停、更新、卸载与详情读取；添加来源与安装保持两个显式操作。覆盖远端断连/重连、同路径不同 Host 和写后重读。跑固定版本 Excalidraw，按证据修必要缺口，再验证工具附页包；不做运行时重构。
- [x] **更新中英文指引和独立复核。** 写清如何添加产物目录和兼容发布源、何时重载或开新会话、哪些平台可开界面；只列验证过的发布地址/版本组合。复核旧机制未回流，运行最终验证并逐项报告结果。

## 验证

| 场景                                         | 通过条件                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **插件页（Electron UI fixture + 生产 CSS）** | 两级切换、搜索、计数和列表内滚动符合设计；宽/窄屏、键盘、动效降级、详情抽屉和卸载取消/确认可用；侧栏、设置已打开时的显式跳转和历史前进/后退均进入正确状态，不打开第二个商店页。普通 PiCode 包不落入 Pi，Pi 安装、配置、更新、卸载及 User/Project 切换正常。                                                                                                                                                                                                                                                                                 |
| **目录、生命周期与隔离（确定性 fixture）**   | 添加有效目录只登记、不安装；添加失败保留输入且不写假记录。用测试 HTTP(S) 市场和固定产物验证从目录到下载并安装，摘要不匹配时不激活。一个来源刷新失败不影响其余；保留 ID 不可重复添加；官方目录和 `restoreBuiltin` 正常。移除个人来源后已装项仍可管理/卸载，并无更新入口。用两个可控版本验证刷新目录、更新记录/产物和失败不覆盖旧版；不靠现场索引变化触发更新。切 Host / 同路径重绑时旧弹窗关闭、迟到响应不回写；远端未就绪不改本机。                                                                                                         |
| **真实兼容验收（隔离的 Desktop 本地配置）**  | 从设置页添加固定版本 ZCode 市场，从本地构建产物安装/启用 Excalidraw；新会话从实际工作区侧栏打开面板，MCP 工具修改的数据在同一份画布可见，重开仍读到；启停变化触发现有侧栏重读，卸载后新会话无入口；有第二个真实版本时验证升级与数据保留。若没有第二个真实可运行版本，真实升级单独标未验证，两个夹具版本只能证明通用安装链。再用无 `ui.surfaces` 的最小工具附页包证明不被过滤、能显示附页；远端/Web/手机不尝试建页。若真实产物依赖宿主未支持的能力，记录具体差异，不放宽沙箱来通过测试。对外发布的网络目录若未能实装验证，不列为已兼容地址。 |

在获批实施后执行：`pnpm exec vitest run --config packages/ui/vitest.config.ts packages/ui/src/settings/PiPluginsSection.test.tsx`、新增的定向回归、`pnpm --filter @picode/web build`（产出 UI fixture 所用 CSS）、`node packages/ui/test/picode-plugin-store-browser.mjs <构建 CSS>`、相关 MCP Apps 桌面宿主场景，以及仓库 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`。页面 fixture 与真实产物 E2E 分开记录；环境、网络或产物缺失如实列为未验证。
