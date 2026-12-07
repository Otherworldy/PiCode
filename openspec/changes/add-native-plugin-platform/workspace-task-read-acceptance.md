# 自动化读取 ZIP 验收

在 Windows Electron 和同窗口配对 Web 构建中，从插件商店安装无 `mcpServers` 声明的样包。桌面选中测试工作区，分别批准区块展示、区块执行和自动化读取。

| 表面 | Electron | 配对 Web |
| --- | --- | --- |
| 自动化区块触发自动化列表读取 | 收到符合投影契约的空列表 | 收到符合投影契约的空列表 |

样包只记录动作种类、投影校验与列表是否有行。工作区变更监听见[文件区块验收](file-section-acceptance.md)。

## 自动化事件样包

在 Electron 和配对 Web 分别打开自动化区块并触发读取，随后提交自动化变更。每次提交后，确认 runner 收到递增修订号且载荷仅含修订号。撤销读取授权后再次提交，确认旧订阅停止。

```bash
python openspec/changes/add-native-plugin-platform/fixtures/native-task-events/build.py D:/tmp/picode-native-acceptance/task-events
pnpm exec vitest run packages/services/src/session/nativePluginAutomationProjection.test.ts
```
