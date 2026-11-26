# 已安装插件详情的原生区块（`plugins.detail`）

> **已替代（历史切片记录）**：旧 `plugins.detail` 区块已并入统一 `nativePlugin/gui` 的 `settings.section` / `settings.tab` 挂载点。最新开发指南见 [PiCode 原生插件开发指南](../picode-native-plugin-capabilities.md)。

本规范覆盖 OpenSpec `add-native-plugin-platform` 2.1 的插件详情切片：`plugins.detail` 在**真实已安装插件详情**里的挂载、已安装插件目标冻结、CLI 侧目标隔离与可用性边界。共享 UI 只负责挂载和呈现；安装代次、展示授权、runner 执行仍由既有区块链与 Host 端口拥有。本切片不新增能力 ID，不新增读取路径，也不把被查看插件的身份交给插件。

## 产品边界

- 扩展点 ID 早已在公开目录登记（`apps/picode-cli/packages/plugin-sdk/src/native-ui/catalog.ts`），本切片只接上真实装配点。
- 贡献仍是工作区作用域的原生区块：`scope: "workspace"`、`renderer: "native"`，展示需要 `workspace.section.view`，执行声明的 runner 需要 `workspace.section.run`。不引入第二套授权族。
- **插件不能自报目标**：被查看的已安装插件只由详情抽屉的当前行给出，渲染器在列举与打开时冻结成 `installedPluginId`；贡献的清单、视图、动作 `input` 与 `hostRead` 载荷都没有该字段的入口。
- **目标严格隔离**：列举只返回 `installedPluginId` 这个已安装插件自己的 `plugins.detail` 贡献；打开要求贡献的 `pluginId` 与 `installedPluginId` 精确相等。别的已安装插件的区块既不会被列举，也不能借这次打开签出实例。
- `plugins.detail` 已通过 Electron 和配对 Web 的无 MCP ZIP 验收，公开目录标记为可用。验收覆盖已安装插件详情中的原生区块。

## 挂载点

- 挂载位置是「设置 → 插件 → 已安装」的详情抽屉（`packages/ui/src/settings/PiCodePluginStoreView.tsx` 的 `PluginDetailDrawer.configuration`），与既有插件配置区、`settings.section` 区块并列。
- 只在目标已安装、已启用、且不是远端 workspace 时挂载；未安装、停用、远端目标与没有宿主服务时都不渲染，也不发 `listSections`。
- 桌面与配对 Web 使用同一份共享实现：配对 Web 通过本机窗口 Host 的既有插件管理附件读取同一份安装代次，不另起 Host、不另建会话。
- 挂载组件（`InstalledPluginDetailNativePluginSections`）以目标插件 ID 作为 `key`：切换详情行时先卸载旧目标，旧区块实例随卸载关闭，新目标重新列举。列表结果还会按目标插件 ID 再过滤一次，服务端即使回传了别的插件项也不会被渲染。

## 协议选择器

- 共享协议（`packages/shared/src/picode-protocol/native-plugin-page.ts`）：
  - 工作区区块槽位新增 `plugins.detail`。
  - `listSections` 新增可选 `installedPluginId`；该字段**只**允许与 `slot: "plugins.detail"` 同时出现，且该槽位上**必须**出现。其它槽位带它、该槽位缺它都按无效帧拒绝。
  - `openSection` 同样接受 `installedPluginId`；该槽位上必须出现，且必须与 `pluginId` 相等（目标插件只能打开自己的贡献）。其它槽位带它按无效帧拒绝。
  - `list`、`open`、`invokeSection`、`close`、`recheckCopyText` 与页面资源读取都不接受该字段：目标只来自列举与打开，动作帧不能改投别的插件或槽位。
- 上限与 `pluginId` 同一口径（256 字符），空串、纯空白与超长一律无效。
- `installedPluginId` 只是选择器，不是授权：附件、连接代次、工作区、安装代次与逐目标授予仍按既有区块链复核。

## 目标冻结与生命周期

```text
已安装插件详情（目标行 pluginId = X）
  └─ 列举：slot = plugins.detail + installedPluginId = X
        └─ CLI：认证附件 → 当前工作区安装代次 → 只取 X 自己的贡献
  └─ 真实展开：openSection(slot, pluginId = X, installedPluginId = X, contributionId)
        └─ CLI：目标相等校验 → 展示绑定 → 有界声明视图
              └─ 动作：既有区块实例；runner 需 workspace.section.run 的独立授予
```

- 列举与打开复用既有 `NativePluginSections` 的列表/打开/执行/关闭协议，不新增第二条区块协议。
- 同一附件、工作区、插件与贡献重复打开仍收口到同一实例；目标插件不在当前装配代次（未安装、停用、撤权后退役）时列举为空、打开按 `plugin_page_instance_unavailable` 拒绝。
- 切换详情目标、关闭抽屉、附件 detach、撤权或安装换代都释放对应实例；旧目标的迟到回执不会落到新目标上。
- 目标不匹配、缺少选择器或选择器出现在别的帧上按 `plugin_page_instance_invalid` 拒绝；贡献不属于目标插件按 `plugin_page_instance_unsupported` 拒绝，均不签发实例。

## 执行边界

- `plugins.detail` 的动作只接受一种 runner 声明：`access: "write"`、`gesture: true`、`requires` 恰为 `["workspace.section.run"]`。其它组合（追加读取能力、缺手势、无 runner 入口）不成立，动作保留文案但不可触发。
- runner 由既有按需装配启动，只持有 `workspace.section.run` 绑定；本切片不向它注入任何读口，也不把已安装插件身份、工作区路径或安装副本交给插件。
- 动作回执只有既有区块的结构化状态与稳定码；不返回子进程输出或私有诊断。重复 `commandId` 不重跑。

## 可用性

无 MCP 声明的两个验收 ZIP 由 `openspec/changes/add-native-plugin-platform/fixtures/native-plugins-detail/build.py` 生成。双端实测覆盖切换目标、真实点击、脚本点击、撤权和配对 Web 刷新。见 [插件详情验收记录](../../openspec/changes/add-native-plugin-platform/plugins-detail-acceptance.md)。

## 验收

- `packages/shared/src/picode-protocol/native-plugin-page.test.ts`：`plugins.detail` 进入工作区槽位白名单；`listSections` 与 `openSection` 必须带 `installedPluginId`；`openSection` 要求它与 `pluginId` 相等；其它槽位、其它帧、空串与超长值全部拒绝。
- `apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-settings.test.ts`：两个已安装插件都声明 `plugins.detail` 时，按 `installedPluginId` 列举只返回目标插件自己的区块；用目标 A 打开插件 B 的贡献被拒绝且不签发实例；缺选择器或目标插件未装配时拒绝；runner 动作在 `workspace.section.run` 授予后才可用。
- `packages/ui/src/native-plugin-sections/InstalledPluginDetailNativePluginSections.test.tsx`：把当前详情插件作为唯一 `installedPluginId` 交给既有区块组件；没有目标、没有服务或没有工作区时不渲染。
- `packages/ui/src/NativePluginSections.test.tsx`：列举与打开帧只在 `plugins.detail` 上携带 `installedPluginId`；列表结果按目标插件过滤，别的插件项不会被渲染。
