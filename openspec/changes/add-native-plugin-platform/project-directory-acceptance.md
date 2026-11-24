# 共享项目目录：应用侧验收

覆盖任务 3.1 的应用侧入口与同一窗口 Host 的桌面／手机附件，不等同于插件授权 API 验收。

```text
桌面 Renderer ──当前项目快照──> Main ──校验并转发──> Window Host
                                                        │
Electron / 配对 Web ──显式目录操作─────────────────────> 目录所有者
Electron / 配对 Web <──版本、增量── 落盘成功 <─ 文件事务┘
各端已打开的标签：各自 tabStore 持有；目录移除不写标签
```

## 实测

Windows Electron dev 构建及真实配对 Web 构建。两个隔离测试工作区通过 Windows 文件夹选择器打开。配对 Web 使用回环地址接入同一配对监听器，浏览器视口 390 × 844；本次未验证另一台设备通过 LAN 访问。

1. 桌面侧栏「项目」的加号菜单进入「项目目录」，显式登记 `catalog-alpha` 和 `catalog-beta`；目录按登记顺序展示两项。
2. 配对 Web 打开同一目录，把 `catalog-beta` 改名为 `Mobile Catalog Beta`，上移一位。桌面读到相同别名，两个客户端均显示 beta 在 alpha 之前；标签项目名仍为 `catalog-beta`。
3. 配对 Web 确认「移出目录」。持续打开的桌面目录实时只剩 alpha；手机目录也只剩 alpha，beta 重新出现在可登记列表。关闭目录后，两端的 beta 工作区标签仍在。

截图：`D:/tmp/picode-native-acceptance/final/desktop-project-directory.png`、`D:/tmp/picode-native-acceptance/final/phone-project-directory.png`。

## 原生插件项目行

通过 Electron 插件商店安装无 MCP 声明的项目目录探针 ZIP。在测试工作区逐项授予 workspace.section.view、workspace.section.run 和 projects.read，随后从「项目目录」展开该工作区行内的区块。

| 场景                                            | 实测结果                                                      |
| ----------------------------------------------- | ------------------------------------------------------------- |
| Electron 点击校验项目目录投影                   | runner 读到目录修订号和成员引用，投影字段校验通过。           |
| iPhone 14 视口的配对 Web 点击同一项目行         | 使用同一 Host 授权，投影字段校验通过。                        |
| 在 Electron 撤销 projects.read 后点击手机旧区块 | Host 拒绝调用，没有新的 runner 回执。重新打开区块后动作禁用。 |

## 插件项目分页

分页探针用独立授权的快照动作获得修订号，再用分页动作按单条翻页。区块的 `projects.changed` 租约保持 runner 存活，并通知它目录已提交变更。旧修订号动作检查目录提交后的失效。探针只记录分页终态、数量、字段白名单和成员是否连续，修订号和成员引用只在当前 runner 内存中保留。

通过 Electron 插件商店安装 `native-project-list-probe` v1.0.2 的无 MCP ZIP。Windows Electron 和通过原始配对地址连接的 iPhone 14 视口 Web 均读到连续两页。通过目录界面换序后，旧修订号只收到 `revision_conflict`，重读快照后可继续翻页。桌面撤销 `projects.list` 后，手机旧动作被拒，重开区块后按钮禁用，runner 没有新增回执。

## 边界

- 插件从项目行使用 `projects.read`、`projects.changed` 与 `projects.list`，各自按目录所有者的已提交修订读取或订阅。`native-menu-selection-probe` 的无 MCP ZIP 在 Electron 和配对 Web 均通过 `project.menu` 验收。两端从同一已打开项目的成员菜单读取目录投影，再通过「打开或聚焦」回到项目。
- 手机仅可聚焦当前附件已有工作区，桌面可复用已有打开流程打开本地成员。尚不从目录重建已断开的远端连接。
- 本次验证同一窗口的两端收敛；不宣称不同窗口 Host 之间实时广播。不同窗口的并发写由文件事务串行化。
