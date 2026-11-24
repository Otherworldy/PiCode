# PiCode 插件显式卸载的保留数据选项

## 产品规则

- 卸载默认仍是彻底清除：安装记录、安装缓存、`data/<plugin-id>`、用户配置里的插件条目与启用项一起清掉。这是已有语义，本期不改。
- 只有用户在卸载确认框里显式勾选「保留已保存的配置与插件数据」，产品才在 `plugins/uninstall` 请求里带上可选字段 `keepData: true`。这时 Host 保留用户配置 `plugins.options[<plugin-id>]` 与 `data/<plugin-id>`，其余照常清除。
- 能力授权**一律清除**，不因保留数据而保留。同 ID 再安装时沿用保留的配置，但必须重新决定启用状态并重新授权，旧批准不会复用。
- 复选框只属于 PiCode 原生插件的卸载确认框。Pi 插件走 Pi 服务的 `remove`，没有数据目录和产品配置概念，因此不提供该选项，也不把原生字段带进 Pi 流程。
- 复选框默认不勾选，每次打开都从不勾选开始（取消或确认后不留存上次选择）。目标未安装、清理失败等既有失败语义不变。

## 所有者与提交路径

```text
已安装行 / 市场面板操作菜单（唯一入口 actions.onUninstall）
        ▼
usePluginUninstall（keepData 唯一 UI 状态：默认 false，打开/取消/确认后重置）
        ▼
pluginManagementStore.uninstallPlugin(pluginId, service, removeCache, keepData)
        ▼
ZCodeAgentUninstallPluginParams.keepData（可选）→ plugins/uninstall
        ▼
shared schema zcodePluginsUninstallParamsSchema.keepData?: boolean
        ▼
bootstrap picode-protocol/plugins.ts uninstallPlugin 原样转发
        ▼
uninstallZCodeMarketplacePlugin({ keepData }) → 适配器 marketplace 卸载
```

`keepData` 由 `usePluginUninstall` 持有，弹窗只渲染受控复选框；`pluginManagementStore` 只转发，不解释语义；Host 侧 `uninstallZCodeMarketplacePlugin` 是唯一决定保留哪些文件的写者。

## 各对象在不同选择下的处理

| 对象                             | 普通卸载（未勾选 / 字段缺省） | 勾选保留数据（`keepData: true`） |
| -------------------------------- | ----------------------------- | -------------------------------- |
| 安装记录与安装缓存               | 删除                          | 删除                             |
| 配置里的启用项                   | 清除                          | 清除                             |
| 配置里的 `plugins.options[id]`   | 清除                          | 保留                             |
| `data/<plugin-id>`               | 删除                          | 保留                             |
| 插件能力授权                     | 清除                          | 清除                             |

内置（官方）插件同样适用：抑制项、授权与启用项照常写入/清除，官方不可变缓存保留；区别只在用户配置与数据目录是否按 `keepData` 保留。

## 兼容边界

- 请求字段可选（`z.boolean().optional()`），缺省等价于普通卸载，旧调用方无需改动。
- 不勾选时 UI **不发送该字段**，而不是发送 `keepData: false`：旧 Host 的严格 schema 不认识该键时会拒绝整条请求，省略字段才能让新客户端对旧 Host 保持可用。
- 旧客户端不发送该字段；升级后的 Host 行为与之前一致。

## 验收

- 打开卸载确认框：复选框存在且未勾选；取消后重新打开仍不勾选。
- 勾选后确认：请求里带 `keepData: true`，卸载仍照常移除该安装。
- 不勾选确认：请求里没有 `keepData` 字段（旧 Host 兼容）。
- Pi 插件卸载确认框没有该复选框，Pi 服务调用保持不变。

复现命令（仓库根目录）：

```bash
# store 转发与省略规则
(cd packages/ui && ../../node_modules/.bin/vitest run src/store/pluginManagementStore.test.ts)
# 设置页真实渲染：复选框、勾选转发、未勾选省略、Pi 流程不出现
node packages/ui/test/picode-plugin-store-browser.mjs "$(ls packages/web/dist/assets/index-*.css | head -1)"
```