# PiCode 原生插件 Host API

## 产品边界

- PiCode 原生能力只能通过 PiCode Host API 执行。`mcpServers` 只承载标准 MCP 工具、资源及 MCP Apps，不为原生贡献握手、注册反向方法或转发原生事件。同一插件可独立声明两类能力。
- 原生可执行贡献共用 `entry`（插件根内的 `.mjs`）和 `tool: { name, description, inputSchema }`。现有 `ask` v2 不改清单形态；`status` v2 也可独立声明与执行工具，不需要声明 `ask`。原生贡献不得填写 `server`。旧 MCP 形态的 `ask`/`status` v1 和 `backgroundWork` v1 标为不支持，不能因已有授权或存在 `mcpServers` 恢复；合法的普通 MCP 声明仍加载。`turnSignal`、`backgroundWork`、`review`、`modelCatalog` 等没有生产宿主处理端口的能力不标为已支持，不新增占位实现。
- 声明式 `skill`、`toolPolicy` 继续由宿主求值，不必启动插件进程，没有 MCP 依赖。会话对外可用前加载工具策略。策略只能收紧既有工具权限；MCP 工具须用完整注册名称匹配策略，不接受同名的短名。撤销时停止应用。未实现原生工具适配的 Agent 不暴露原生工具，也不回退 MCP。

## 运行与状态

```text
安装记录 + 授权库存 → 绑定插件 ID / 安装摘要 / 授权代次 / 贡献 kind
会话工具调用 → 现有工具权限闸 → Host 复核绑定与安装树 → 每调用一个子进程
子进程帧 → Host 按绑定 kind 验权 → 会话问卷 / 状态所有者 → 既有 V4 投影
撤销、关闭或重载 → 终止旧代次 → 清理对应待答项和状态 → 拒绝迟到事件
```

- 宿主绑定会话、声明、插件 ID 和 epoch，不信任插件自报身份或会话。仅装配受信安装来源且有效授权、摘要一致的启用插件。启停在新会话或已有会话重载时生效，沿用[会话资源重载](session-resource-reload.md)；撤销授权不等重载。调用前异步核验当前安装树；工具重名保留已注册工具。授权不构成 OS 沙箱。
- 专用 stdin/stdout JSONL 协议 `version: 1`。Host 写 `{type:"invoke",version:1,args}`；子进程最终写 `{type:"result",text}` 或 `{type:"error",message}`。插件导出 `main()`，待整次调用完成后才返回；普通 Node 直接执行入口时也启动同一个 `main()`。stdout 仅写协议帧。
- `ask` 工具可写一次 `{type:"ask",questions}`，Host 用 `{type:"answer",result}` 回答，其中 `result` 为 `{answers: ...}` 或 `{cancelled:true}`。ExtensionUiHost 先登记再发布待答项，空提交不是取消；用户等待不受非交互阶段超时限制。撤销、取消、停止会话或进程退出会结算待答项，迟到答复不结算其他调用。
- `status` 工具可写 `{type:"status",key,text}` 或 `{type:"progress",id,label?,current?,total?}`，均为通知，无额外回执。Host 在存量 `ExtensionUiHost` 中投影状态，键按插件及调用隔离，单次调用内重复更新同键；限制频率、键数量及字段大小，调用结束、撤销或失效时清理。仅持有对应绑定的调用可发送该类帧，不能用问答权限写状态或反向借用。
- Desktop 连续流和手机可恢复流保持现有 V4 投影与恢复所有者；没有为原生插件创建额外会话、回放或写入路径。

## 验收

- 不同插件可分别通过同一执行入口完成问答与状态更新；无 MCP 握手或原生反向处理器。混合插件的普通 MCP 声明继续独立有效。
- 无授权、旧版本、错能力帧、越界或摘要变化均拒绝执行或投影。管理面与会话同进程时，撤销问卷和状态在管理回执前生效；独立管理进程的回执只确认持久化，会话按持久化授权复核拒绝旧调用，不能据回执断定投影已清理。V4 问卷仍支持等待、取消和迟到回执拒绝。
- 纯声明工具策略在没有 MCP 声明时仍生效；未接通的能力不会显示可用或静默成功。
