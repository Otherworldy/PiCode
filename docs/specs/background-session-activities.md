# 后台会话活动切回恢复

## 行为与验收

- 会话 A 不在当前页面显示时启动子智能体或内置浏览器，切回 A 后仍能看到它自己的运行列表和浏览器 tab；后台事件不切换当前会话、不抢焦点。
- 同工作区切换会话、跨工作区切换、命中常驻会话投影以及重新订阅均遵守上述规则。相邻会话的运行数量相同也不能令目标会话的列表保持隐藏。
- 结束或取消的子智能体退出运行列表。已关闭浏览器不因迟到的 visibility 或 restore 事件复活；ready 继续遵守既有连续投递契约，不引入任意乱序重放恢复。工作区身份与远程连接必须保持隔离。
- 用户在当前会话手动收起面板的操作继续有效；切换会话时按目标会话当前事实初始化展示。
- 批量关闭只选择当前 workspace 与 owner 可见的 tab；等待 Main 授权期间切换会话或工作区，只删除发起时冻结的目标 IDs，不能波及新页面的 tab 或保留旧缓存副本。
- 后台受控网页的 URL 写回 tab 所属工作区；同一路径、同会话 ID 的不同远程工作区不共享 URL 或关闭集合。

## 所有者与事件顺序

- 子智能体运行事实由 Host 活表拥有，V4 会话快照负责投影；UI 只读快照，展开态属于当前会话的 UI。
- 浏览器生命周期由 Main 拥有，Renderer 从携带完整 workspace/session 身份的 ready、visibility、close 事件维护侧栏 shell。窗口当前侧栏状态保留所有仍在挂载的受控 `browser-use` shell；工作区缓存只保存归属本工作区的 tab。切换时以当前挂载的受控 shell 覆盖缓存中的同 ID 旧副本，保留最新 browser/residency 代次，不卸载其他工作区的受控 guest。普通手动浏览器仍沿用原有工作区恢复方式。后台关闭同时移除来源缓存与当前挂载 shell，避免切回后复活。
- 使用既有命令和订阅，不增加另一份运行事实、定时轮询或协议字段，不改变持久会话格式。

```mermaid
sequenceDiagram
    participant H as Host / Main 活动所有者
    participant P as 会话投影 / 侧栏 shell
    participant V as 当前页面
    H->>P: A 在后台启动活动（保留 A 身份）
    Note over V: 仍显示 B，不抢焦点
    V->>P: 用户切回 A
    P->>V: 展示 A 的当前活动及其 UI 展开态
    H->>P: 结束 / 关闭（精确身份与代次）
    P->>V: 移除对应活动
```

Desktop 继续使用 `desktop-continuous` 实时链路；手机远控使用 `web-remote-replayable` 的 snapshot / resume 恢复同一 Host 事实，不另起 Agent。内置浏览器仍只在支持该能力的桌面端显示。无效或陈旧的 owner/generation 不参与当前会话恢复。
