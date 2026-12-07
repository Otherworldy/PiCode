# 工作区 Todos 退役

桌面与手机 Web 的工作区侧栏不再提供 Todos 入口或看板。Host 移除工作区待办服务、会话对齐和对应 RPC。旧版 `tasks-index.sqlite` 中的 `todos`、`todo_seq` 和 `todo_tag_catalog` 随原文件保留，既有附件、Git 分支、worktree 与会话随原位置保留。已有会话仍由会话索引和 V4 会话服务读取，会话内的计划步骤及 Pi 扩展继续使用各自的工具链。

原生插件目录移除 `workspace.todos.actions`、`workspace.todos.read`、`workspace.todos.complete` 和 `workspace.todos.changed`。旧清单按既有未知贡献规则诊断。Host 的旧待办读写请求和事件订阅不可用，已有授权无法恢复这些能力。工作区 scope、自动化授权及 revision 订阅沿用原所有者和路由。

```text
工作区导航 → 会话 / 自动化 / 其他现有视图
历史会话 → 会话索引 → 工作目录与会话历史
自动化提交 → 自动化仓库 → 工作区 revision → 对应插件订阅
                                     ├─ 桌面实时连接
                                     └─ 手机远控重连后的原有恢复链路
```

## 验收

- Electron 与配对手机 Web 打开工作区，侧栏无 Todos 入口，仍能进入聊天与自动化。
- 使用包含旧待办表的数据库启动，原有记录与 worktree 保留。既有关联会话的数据、索引和恢复路径沿用原实现。原生 Pi 会话冷恢复时仍可能从 Git worktree 的执行目录推导工作区身份，这条既有恢复路径不在本次退役的修改范围内。
- 旧插件贡献报告无效，同一清单中的有效贡献照常解析。已退役的 Host 请求由协议拒绝。
- 桌面持续连接与手机回放式连接分别验证原会话计划的展示。自动化变更订阅仍按工作区隔离，释放后停止交付。
