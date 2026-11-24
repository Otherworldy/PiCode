# 原生插件会话列表验收

通过 PiCode 插件商店从 ZIP 安装会话列表验收包，并分别授予 `workspace.section.view`、`workspace.section.run` 和 `session.list`。包声明一个工作区级 `session.row` 区块。点击动作后，runner 依次发出合法的 `kind: "timeline", limit: 1` 选择器和附带 `workspacePath` 的选择器。夹具只记录状态、条数和布尔值。

| 运行环境 | 场景 | 结果 |
| --- | --- | --- |
| Windows Electron | 选中已打开本地工作区中的测试会话，展开选中行下的原生区块 | 区块保持展开，点击动作后返回一条白名单内的会话元数据 |
| Windows Electron | 在选择器里额外指定工作区路径 | 返回 `invalid_request` |
| 配对手机 Web | 打开与桌面同一测试会话，重新展开窄屏侧栏并点击区块动作 | 仅挂载一个区块，返回一条白名单内的会话元数据，额外工作区字段返回 `invalid_request` |
| 配对手机 Web | 桌面撤销 `session.list`，检查手机上已打开的区块并重新展开 | runner 未新增回执，重新展开后读取动作禁用 |

配对验收使用隔离的 Electron 设置目录和同一源码构建的手机 Web。先打开夹具工作区并启动会话，再从手机侧选中对应会话。等贡献加载后重开窄屏侧栏，再执行动作。

服务回归检查覆盖工作区身份、分页、并发移除后游标超出尾部和额外字段拒绝。任务 3.2 的元数据写操作仍待验收。
