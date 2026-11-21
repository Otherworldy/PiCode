# PiCode 原生插件能力

原生插件与普通 MCP 是两条独立通道。运行入口、协议与验收详见 [PiCode 原生插件 Host API](picode-native-plugin-host-api.md)。

## 范围

在 PiCode 插件清单 `.picode-plugin/plugin.json`、市场安装链、PiCode 私有数据目录和 `UI_PLUGIN` 页面之上，增加**版本化、按能力授权**的宿主接口。插件作者不需要 Pi `ExtensionAPI`，也不需要在宿主进程内加载 `.cjs`。

非目标（V1 明确不给）：

- 不复刻 Pi 扩展 API，不恢复 `.cjs` Agent 加载器，不开放 Pi 事件总线。
- 不给运行时工具替换；`toolPolicy` 只收紧，不能替换实现或放宽审批。
- 不给任意 TUI/worker/API 注入、通用 KV、原始模型请求/headers、密钥容器、包管理控制。
- 不把能力授权描述成 OS 沙箱。插件进程以运行宿主的用户身份运行，拥有该用户已有的文件/进程/网络权限。
- 不自动迁移任何现有 Pi 包；现有 UI 设计模式（`pi-host/src/ui-design-mode.ts`）与 `pi-processes` 专用桥（`pi-host/src/pi-process-bridge.ts`）并行保留。

## 所有者与事件顺序

```text
市场安装（adapters/marketplace，持 pluginStorageLock）
  → 安装记录 installed_plugins.json（唯一权威）
  → 安装树摘要 installDigest（首次激活前核验）
  → 能力授权 plugin_capability_grants.json（唯一权威，插件 id + 能力 + epoch）
  → 会话创建：按授权 + 摘要复核装配能力（不匹配 → stale，不装配）
  → Host 加载声明，或调用已绑定的原生插件入口
  → 宿主仲裁：模式 / 工具门禁 / 队列 / 预算
  → V4 投影：Desktop 连续推送；手机按位点恢复
正式撤销 → 持久化新 epoch → 目标 Host 结算活跃会话的旧绑定及问卷 → 返回管理回执
```

- 授权与安装记录的写者只有 CLI 侧插件管理（`bootstrap/src/picode-protocol/plugins.ts` + `bootstrap/src/plugins.ts`），都在 `withPluginStorageLock` 内。Renderer 只发意图。
- 会话侧不持有可写授权副本；每个请求在应用前比对当前 epoch 与授予集合，不匹配即拒。
- 插件侧传入的 `pluginId`/`sessionId` 不作为身份凭据；宿主从调用绑定推导。

## 安装权限确认

- 设置页从本地 ZIP、目录或市场安装 PiCode 插件时，Host 先预览包和依赖声明的宿主权限。预览期间不写入安装记录、启用状态或授权，也不运行插件。存在权限声明时，设置页列出权限并要求用户在「安装并授权」「仅安装」和「取消」中选择。来源不可授权或宿主尚未支持的权限仍然列出并标明原因。只有来源合格且宿主支持的权限可以授权。没有权限声明时直接继续安装。
- Host 在提交前核对实际安装树与依赖闭包。包内容变化时拒绝旧确认，用户可以重新审阅。确认授权后，按包调用现有授权命令并附上预览摘要。安装完成后授权失败时保留安装并显示授权失败。仅安装不创建新授权，已有授权继续按摘要规则处理。
- 已安装插件的详情直接展示「宿主能力」、权限状态和授权、撤销操作。关闭确认框或切换目标 Host 后，丢弃尚未提交的选择。

```text
设置页选择包 → 目标 Host 暂存并预览权限与摘要 → 用户选择
          仅安装 / 安装并授权 → Host 核对并提交安装 → 按用户选择提交授权 → 重读库存
          取消 / 换目标       → 丢弃预览
```

CLI 与既有协议调用保留原入口。Host 持有库存和授权，设置页只持有当前确认框的预览。验收覆盖本地 ZIP、目录和市场入口，依赖权限、三种选择、内容变化拒绝、已安装详情撤销、目标切换和旧 Host 明确错误。

## 清单契约

- 新的 PiCode 插件在安装包根目录使用 `.picode-plugin/plugin.json`。宿主的发现、校验、市场安装、ZIP 根目录识别和插件同步均支持此路径。内置插件和从市场条目合成的清单使用此路径。
- `.zcode-plugin/plugin.json` 及各入口既有支持的第三方清单路径继续可用。两种 PiCode/ZCode 路径同时存在时选 `.picode-plugin`。主清单有误时，安装和会话加载报告其错误，禁止用旧清单掩盖错误或合并两份清单的字段。
- 清单路径由共享插件契约定义，现有插件适配器负责安装与运行时发现。安装时在缓存落盘前核对所选清单的 `name` 与市场条目一致。插件 ID、缓存和授权记录继续按现有键使用，旧安装目录无需重写。插件主动重新发布为新清单路径时，安装树摘要照常重新计算。
- 验收覆盖仅有新清单、仅有旧清单、两者并存及新清单有误的校验与会话发现，以及新格式 ZIP 安装后按同一清单加载。

在清单中使用可选的 `contributions: { schemaVersion: 1, entries: [...] }`。条目有独立的 kind 和版本。重复 ID 或无效条目由 contracts 校验，adapters 将诊断投影到插件库存或安装预览。不因旧原生条目失效而停止普通 MCP 服务。

## 能力授权

- 授权文件使用既有 `<pluginStorageRoot>/plugin_capability_grants.json`，以插件 ID 保存能力集合、安装摘要、核验来源及可递增的 epoch。
- 仅宿主核验过发布摘要的 ZIP、官方种子和本地 Host 导入的受管快照可申请原生能力。普通目录、Git、npm 和 `plugins.dirs` 保留普通插件能力。详见[本地安装规约](picode-local-plugin-install.md)。
- 安装树摘要变化使既有授权过期，用户须重新审阅。撤销提交后旧代次失效，已执行的外部副作用不回滚。授权、页面权限同意、应用数据保留是独立状态。
- 管理面使用既有 `plugins/capabilities`、`plugins/grantCapabilities`、`plugins/revokeCapabilities`（版本 1）；不支持的宿主或能力不得显示为可用。

## MCP 连接归属

- 标准 MCP 工具、资源和 MCP Apps 仍使用 Pi 所持连接。`pluginMcpServerName` 生成 Pi 可接受的平铺名称，冲突不合并。连接归属由宿主从实际注册入口绑定；用户的 `mcp.json` 覆盖无插件身份。
- MCP Apps 实例按 owner 和连接代次隔离；重连和重载后旧响应失效。原生授权不依赖连接存在，也不改变普通 MCP 的启停。
