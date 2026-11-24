# Composer 输入上下文 ZIP 验收（4.5）

本夹具只声明 `session.composer.toolbar` 的 `adds: "composer-context"` 动作。ZIP 仅含 `.picode-plugin/plugin.json`，无 runner、MCP 或执行授权。步骤依据[输入上下文规格](../../../../../docs/specs/picode-native-plugin-composer-input-context.md)，以下是验收步骤，不是产品实测记录。

## 构建与检查

从仓库根目录执行：

```bash
python openspec/changes/add-native-plugin-platform/fixtures/native-composer-context/build.py D:/tmp/picode-native-acceptance/native-composer-context-probe-1.0.0.zip
node --import tsx --test openspec/changes/add-native-plugin-platform/fixtures/native-composer-context/manifest.test.mjs apps/picode-cli/packages/plugin-sdk/src/native-ui/parse.test.ts apps/picode-cli/packages/plugin-sdk/src/native-ui/parse-view.test.ts
```

## 产品双端步骤

1. 在隔离的 Electron 配置中从插件商店导入 ZIP，只授予 `session.panel.view`。用产品生成的原始 LAN 配对地址打开窄屏 Web（390 × 844），两端选择同一工作区和已恢复的会话。清空两端已有的插件上下文草稿，选用空闲会话以便观察会话输入是否变化。
2. 两端分别打开输入工具栏的「ZIP 输入上下文」，仅打开浮层不应出现草稿标签。在桌面浮层先用 `dispatchEvent(new MouseEvent("click", { bubbles: true }))` 对「添加验收上下文」做负对照，不应出现标签。再用真实鼠标点击（或 Playwright `locator.click()`），桌面的插件上下文标签应出现；打开标签确认正文为 `COMPOSER_CONTEXT_PROBE_45`，编辑区正文保持原样，配对 Web 仍无标签。再点同一动作，只应保留一个条目。
3. 在配对 Web 用触屏点击（或启用 touch 的 Playwright `locator.tap()`）添加同一条目。通过桌面标签的条目删除按钮移除它，桌面标签消失，Web 标签保持；再在 Web 移除，两个草稿均不含该条目。
4. 保持 Web 工具栏浮层打开且草稿为空，在桌面撤销 `session.panel.view`。等待 Web 的面板观察失效及重新读取被拒绝；旧按钮应该不可用或消失，不得新增上下文。恢复授权，在双端重新进入会话、打开工具栏浮层并确认取得新快照；新按钮必须再次真实点击才会添加。不要用刷新代替对旧浮层的失效观察。
5. 对两端记录添加、重复添加、删除和失效前后 Host 请求。允许面板发现及快照读取/观察（`nativePlugin/panel` 的 `list`、`observe`、`open`、`await`、`release`），但这些草稿操作不得产生面板 `invoke`、会话输入命令或消息/队列变化。仅以未出现 runner 回执不能证明没有 Host 调用。另做发送对照：删除上下文后，用隔离的本机模拟模型发送一条普通文本，确认这一次显式提交的输入不含标记。

选择器：入口 `[data-session-slot-entry="native-plugin-session-slot:native-composer-context-probe@picode-local/composer-context"]`；标签 `[data-composer-context-attachments-row] [data-testid="plugin-ui-model-context-chip"]`。

失效后旧按钮仍在 DOM 的短暂窗口用 `node packages/ui/test/native-plugin-composer-context-browser.mjs` 确定性验证：暂停重新 `observe`，真实点击旧按钮应被拒绝；恢复观察后点击新按钮才写草稿，面板 `invoke` 次数为零。该脚本是桌面/窄屏浏览器回归，不替代实际配对 Web 验收。
