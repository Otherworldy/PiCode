# 原生插件公开模型目录

`app.models.read` 是应用级读取能力。宿主设置区块使用独立的 `settings.section.run` 执行绑定启动 runner。用户点击声明动作后，runner 在该次调用内以 `hostRead` 查询当前 Pi 可用模型。未单独授权模型目录时，动作不可用。

请求不含供应商筛选或身份字段。响应公开供应商 ID、模型 ID、显示名、上下文长度和思考档位。返回最多 100 个模型，稳定排序，超出上限时返回 `truncated`。Host 在异步读取前后校验相同的读取绑定。访问无需启动会话，不改变默认模型配置。

```text
用户点击 → 区块执行绑定 → runner 当前调用的 app.models.read → Pi 模型目录
         ← 状态回执       ← 同一绑定复核与有界投影
```

投影测试覆盖私有字段、排序和条数截断。区块测试由真实 runner 读取模型目录，并验证独立授权及撤权。实机结果已记录在 [公开模型目录 ZIP 验收](../../openspec/changes/add-native-plugin-platform/model-catalog-acceptance.md)。
