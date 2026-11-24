# 待办与自动化读取 ZIP 验收

在 Windows Electron 和同窗口配对 Web 构建中，从插件商店安装无 `mcpServers` 声明的样包。桌面选中测试工作区，分别批准区块展示、区块执行、待办读取和自动化读取。

| 表面 | Electron | 配对 Web |
| --- | --- | --- |
| To-Dos 区块触发待办列表读取 | 收到符合投影契约的空列表 | 收到符合投影契约的空列表 |
| 自动化区块触发自动化列表读取 | 收到符合投影契约的空列表 | 收到符合投影契约的空列表 |

样包只记录动作种类、投影校验与列表是否有行。工作区变更监听见[文件区块验收](file-section-acceptance.md)。

## 待办完成与事件样包

分别在 Electron 和配对 Web 展开待办区块与自动化区块。点击每个区块的读取按钮以启动它的 runner。通过产品入口提交待办和自动化的领域变更，检查订阅只收到对应领域的新修订号。在待办区块提交一个来自当前工作区的测试待办，确认待办被标记完成，重复提交和其他工作区待办均不会造成额外的状态变化。撤销对应读授权后继续提交领域变更，确认旧订阅停止。样包回执只保留类别、数量和布尔值。

```bash
python openspec/changes/add-native-plugin-platform/fixtures/native-task-events/build.py D:/tmp/picode-native-acceptance/task-events
pnpm exec vitest run --exclude '**/.worktrees/**' packages/services/src/picode-agent/nativePluginWorkspaceTodoComplete.test.ts packages/services/src/todos/nativePluginTodoProjection.test.ts packages/services/src/todos/todoRepoChangeSignal.test.ts packages/services/src/session/nativePluginAutomationProjection.test.ts
```

用 Windows Electron 从本地安装 `native-task-events-1.0.0.zip`。配对端用产品生成的 LAN 地址在 Chrome 的 iPhone 14 视口运行。

| 场景 | Electron | 配对 Web |
| --- | --- | --- |
| 新建待办和自动化 | 两个区块都通过列表投影校验，分别收到对应领域的修订通知 | 两个区块都通过列表投影校验，分别收到对应领域的修订通知 |
| 完成待审待办 | 插件提交使待办变为完成，重复提交后持久化修改时间不变 | 插件提交使待办变为完成，重进页面显示完成，重复提交后持久化修改时间不变 |
| 撤销单项读取授权后继续写入 | 桌面分别撤销待办和自动化的读取授权，并在每轮测试后恢复 | 撤权后从配对端提交业务变更，旧 runner 未收到对应领域的通知 |

跨工作区目标、运行记录的字段白名单、大小限制和有副作用的领域校验由上述 66 项自动化测试覆盖。配对端的通知来自同一窗口 Host，新连接重新读取，无历史事件回放。
