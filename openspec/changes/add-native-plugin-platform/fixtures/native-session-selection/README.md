# 会话选区 ZIP 验收

本夹具声明一个原生 `session.panel`，要求 `session.panel.view`、`session.panel.run` 和 `session.selection.read`。点击面板按钮时，runner 使用 `{}` 查询当前会话的已交付选区，并只记录结果类型、状态、条数和两个匹配状态。

```bash
fixture=openspec/changes/add-native-plugin-platform/fixtures/native-session-selection
zip=D:/tmp/picode-native-acceptance/navigation/native-session-selection-probe-1.0.0.zip
python "$fixture/build.py" "$zip"
pnpm exec tsx "$fixture/verify.mjs" "$zip"
```

1. 在隔离构建启用 `session.selection.read`。从 Desktop 安装 ZIP，授予所需能力并重载已有会话。打开配对 Web 并进入相同工作区。
2. 生成一条包含 `PiCode selection fixture amber 7319` 的助手消息。从会话侧边栏打开 **Selection Acceptance**，点击 **Check delivered selection**。首次读取在 `D:/tmp/picode-native-acceptance/navigation/selection-receipt.json` 得到 `kind: "empty"`。
3. 选中助手文本，点击「添加到当前任务」，确认编辑器出现一条对话引用。用编辑器发送消息，再点击面板的读取按钮。分别从 Electron 和配对 Web 执行提交及读取。

```json
{"status":"ok","kind":"selection","count":1,"roleMatch":true,"textMatches":true}
```
