## ADDED Requirements

### Requirement: 按模式动态生效的声明式工具策略
宿主 `NativePluginCapabilityHost` SHALL 支持将 `kind: "toolPolicy"` 贡献绑定到同插件的 `whenMode`，仅在该插件对应模式激活时生效，且严格只收紧工具权限。

#### Scenario: 绑定模式的策略在模式关闭时不拦截
- **WHEN** 插件声明 `kind: "toolPolicy"` 且设置 `whenMode: "plan"`，当前会话 `activePluginMode` 为 `null` 或其他模式
- **THEN** `NativePluginCapabilityHost.checkToolPolicy` 不应用该策略，普通读写与 Shell 工具按会话既有权限规则运行

#### Scenario: 绑定模式的策略在模式激活时立即收紧
- **WHEN** 宿主将 `activePluginMode` 切换为 `{ pluginId, modeId: "plan" }`，且该插件声明了 `whenMode: "plan"`, `readOnly: true`, `denyShell: true`, `tools: ["plan_submit", "plan_progress"]`
- **THEN** 只读内置工具（`read`/`ls`/`find`/`grep` 等）及白名单工具（`plan_submit`/`plan_progress`）放行
- **AND** `write`、`edit`、`bash`、`powershell` 与其他未白名单写工具全部以 `plugin_capability_tool_policy` 拒绝

### Requirement: 嵌套工具与子代理防逃逸
当任一 `toolPolicy` 处于生效状态时，宿主 SHALL 阻断所有无法证明受路径/只读约束的嵌套入口，包括 `picode_subagent`，并将活跃工具策略下传子会话权限闸。

#### Scenario: 活跃只读策略拦截子代理与代码执行逃逸
- **WHEN** 任意声明式 `toolPolicy` 生效期间，模型尝试调用 `codemode`、`node_repl`、`js` 或 `picode_subagent`
- **THEN** 宿主权限闸直接拒绝调用，不允许通过嵌套入口或子代理绕过只读/路径白名单约束
