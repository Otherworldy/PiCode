# 公开模型目录 ZIP 验收

使用 `native-model-catalog-probe.zip` 1.0.1。清单声明 `settings.section`、`settings.section.view`、`settings.section.run` 和 `app.models.read`，没有 `mcpServers`。通过 Electron 插件页安装 ZIP，使用详情中的授权控件分别授权。隔离的 Pi 模型配置提供一条测试记录。

| 场景 | 实测结果 |
| --- | --- |
| Electron 展开区块并点击读取 | 收到一条回执。条数为 1，输出键和模型字段均符合白名单。 |
| 配对 Web 在 iPhone 14 视口展开区块并点击读取 | 收到一条同形状的回执。 |
| Electron 撤销 `app.models.read` 后在配对 Web 点击旧区块动作 | 动作失败，runner 没有新回执。 |
| 配对 Web 折叠并重新展开区块 | 区块仍显示，读取按钮禁用。 |

回执仅记录操作类型、条数和白名单校验结果。样包 1.0.1 补齐了 runner 直接执行入口。
