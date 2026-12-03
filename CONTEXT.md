# PiCode 插件商店（Plugin Store）

插件设置页及其市场浏览/安装体验的领域词汇表。本文件统一定义商店相关术语，供页面、服务和文档使用。

## Language

### 市场与来源

**Official Marketplace（官方市场）**:
PiCode 官方运营的唯一分发渠道，市场 id 为 `zcode-plugins-official`，内容 = 内置插件 + CDN 插件。是"分发渠道"而非"作者归属"——其中可以收录社区作者的插件。
_Avoid_: "官方"泛指一切受信市场

**Builtin Plugin（内置插件）**:
随应用包一起分发、启动时播种进官方市场的插件。是官方插件的子集。
_Avoid_: 预装插件、bundled plugin（口语可用，文档统一"内置"）

**CDN Plugin（CDN 插件）**:
官方市场中通过官方 CDN 以 sha256 校验的 zip 包分发、按需下载安装的插件。
_Avoid_: 网络插件、在线插件

**Personal Source（个人来源）**:
用户自行添加的一切插件来源：git/GitHub/URL/本地目录市场、inline 插件。
_Avoid_: 无

**Local Import（本地安装）**：
用户从本机选择 ZIP 或插件目录，Host 校验并复制到受管库存。安装 ID 使用 `<name>@picode-local`，重新选择包可更新已安装快照。

**Source Disabled（来源已关闭）**:
用户对单个市场来源的启停。关闭后该来源不再刷新、不再出现在可安装目录，也不接受安装、更新与校验；来源登记、同源缓存与已安装插件都保留，可随时重新开启。状态按目标 Host 存储根持久化，与"移除来源"不是同一操作。
_Avoid_: 停用来源、删除来源（移除是另一件事）

**Manual Refresh（手动刷新）**:
在设置中的 PiCode 插件页手动刷新来源；作用于所选目标 Host 的目录，不等于安装或更新插件。
_Avoid_: 刷新、检查更新（口语可用，文档统一"手动刷新"）

### 插件页结构

**Plugin Owner（安装所有者）**：
「PiCode 插件」由目标 Host 管理，市场使用该 Host 的 User 库存；「Pi 插件」由 Pi 管理，保留 User/Project 作用域。按安装所有者分组，不按文件格式或能力分组。

**Installed / Available（已安装 / 可安装）**：
两种插件各自的二级视图。已安装用于管理现有安装；可安装用于浏览目录、登记来源和安装。PiCode 的来源筛选以同一可安装视图内的 chips 呈现，不另开商店。

**UI Plugin（UI 插件）**：
通过插件清单和 MCP Apps 为 PiCode 提供交互页面的包。有效 `ui.surfaces` 提供侧栏面板；工具可通过 `_meta.ui.resourceUri` 提供附页，不要求声明侧栏。UI 是能力，不是独立的安装分类或安装门槛。

### 元数据

**Store Listing（商店信息）**:
目录条目携带的展示性元数据：显示名、icon、分类、开发者、网站/隐私政策/服务条款链接、hero 图、示例提示词。描述"如何在商店里呈现"，不影响插件功能。
_Avoid_: 插件元数据（含糊，可能指 manifest）

**Plugin Manifest（插件清单）**:
插件包内 `plugin.json` 的功能性定义（commands/agents/skills/hooks/mcpServers/userConfig…），描述插件是什么、做什么。PiCode 原生插件的标准路径是包根目录下的 `.picode-plugin/plugin.json`。仅当该文件不存在时读取兼容路径 `.zcode-plugin/plugin.json`。两份同时存在时只使用标准路径的清单，不合并字段。
_Avoid_: marketplace.json（那是目录，不是清单）

**Example Prompt（示例提示词）**:
Store Listing 提供的可点击提示词，点击后新建会话并预填（不自动发送）。是详情页唯一的"新建会话"入口。
_Avoid_: 快捷指令、prompt 模板、立即试用

### 生命周期状态

**Plugin Lifecycle（插件生命周期）**:
用户从发现插件开始，经过查看、安装、配置、启停、使用、检查更新、升级、持久化恢复，直到卸载或恢复内置插件的完整产品路径。每个阶段都必须同时验证可见 UI 状态和对应的持久化或运行时结果。
_Avoid_: 仅把“安装成功”称为完整生命周期

**Restorable Builtin（可恢复内置插件）**:
被用户卸载并进入持久化抑制状态的 Builtin Plugin。应用重启不得自动重新播种；在「PiCode 插件 → 已安装」单独显示「恢复」入口，不计入已安装，也不走下载。
_Avoid_: 未安装 CDN 插件、临时禁用的内置插件

**Orphaned Installed Plugin（孤立已安装插件）**:
对应 Personal Source 已被删除、但安装目录和用户数据仍保留的插件。它仍可使用、配置、启停和卸载；来源重新添加前不能更新，重新添加同一来源后恢复目录关联。
_Avoid_: 安装损坏、manifest 缺失、已卸载插件
