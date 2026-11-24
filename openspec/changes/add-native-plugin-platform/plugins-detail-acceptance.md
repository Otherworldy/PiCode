# 已安装插件详情区块验收（`plugins.detail`）

本记录对应 OpenSpec `add-native-plugin-platform` 2.1 的插件详情切片。样包没有 `mcpServers` 声明，用来证明该表面不需要启动 MCP、Agent 或 runner 之外的任何服务；runner 只在用户点击时按需启动，并只写一行本地回执。

## 样包

```bash
python openspec/changes/add-native-plugin-platform/fixtures/native-plugins-detail/build.py D:/tmp/native-plugins-detail-a.zip
python openspec/changes/add-native-plugin-platform/fixtures/native-plugins-detail/build.py D:/tmp/native-plugins-detail-b.zip \
  --name native-plugins-detail-other --title "ZIP 另一个插件详情"
```

两个 ZIP 的插件名不同，因此是两条独立的已安装记录；它们各自声明一个 `plugins.detail` 原生区块（`workspace.section.view` 展示、`workspace.section.run` 执行），区块标题不同，用来观察目标隔离。runner 把每次显式执行追加到系统临时目录下的 `picode-native-acceptance/plugins-detail-receipts.jsonl`。

## Electron

| 步骤                                                                                          | 期望                                                      |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| 设置 → 插件 → 已安装 → 从本地安装 A，授权 `workspace.section.view` 与 `workspace.section.run` | 安装成功；详情显示宿主能力与两项授权                      |
| 打开 A 的详情                                                                                 | 出现「ZIP 插件详情诊断」区块，正文说明不启动 MCP          |
| 展开区块并点击「记录一次执行」                                                                | 只发起一次执行；临时目录回执文件新增一行；不出现 MCP 连接 |
| 安装 B（不授权）后回到 A 的详情                                                               | 只显示 A 的区块标题；B 的区块不出现，也不请求 B 的列表    |
| 授权 B 后打开 B 的详情                                                                        | 只显示 B 的「ZIP 另一个插件详情」区块；A 的区块不出现     |
| 在 A 的详情撤销 `workspace.section.view` 后重新展开                                           | 区块消失；重新授权后可再次展开                            |
| 停用 A 后打开详情                                                                             | 不出现 A 的区块，也不启动 runner                          |

## 配对 Web

配对手机通过同一桌面窗口 Host 的插件管理附件读取同一份安装代次，不另起 Host。

| 步骤                                                          | 期望                                                     |
| ------------------------------------------------------------- | -------------------------------------------------------- |
| 在手机（390 × 844 视口）打开设置 → 插件 → 已安装 → A 的详情   | 出现 A 的区块，标题与 Electron 一致；B 的区块不出现      |
| 展开并点击「记录一次执行」                                    | 回执文件新增一行；Electron 打开的 A 详情不显示 B 的内容  |
| 刷新手机页面后重新进入 A 的详情                               | 区块重新列举并显示；旧实例已随刷新关闭                   |
| 在 Electron 撤销 `workspace.section.view` 后手机重开 A 的详情 | 区块不再出现；重新授权后重开恢复                         |
| 断开配对后重连                                                | 重新授权并列举；不重放已接纳的执行，回执行数不因重连增加 |

## 边界与取证

- 只记录区块是否出现、执行次数与回执行数；不记录工作区路径、插件私有数据、令牌、实例 ID 或配对地址。
- 两个插件同时安装是目标隔离的关键场景：A 的详情不得出现 B 的区块，反之亦然；切换详情行时旧实例应关闭。
- `plugins.detail` 已发布。本切片只完成 2.1 的插件详情入口。
- 自动化证据见 [插件详情规约](../../../docs/specs/picode-native-plugin-plugins-detail.md#验收)：共享 schema、CLI 目标隔离、共享 UI 挂载与列表过滤。

## 实测结果

| 客户端 | 两个插件分别显示自己的区块 | 脚本点击不执行 | 每次真实点击仅执行一次 |
| --- | --- | --- | --- |
| Windows Electron | 通过 | 通过 | 通过 |
| 配对 LAN Web，窄屏 Chrome | 通过 | 通过 | 通过 |

桌面撤销插件 A 的展示授权后，配对 Web 刷新并重开插件 A 详情，区块未出现，执行回执没有增加。停用场景由 CLI 测试覆盖。
