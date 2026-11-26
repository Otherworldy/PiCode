## ADDED Requirements

### Requirement: 同包 Pi Extension 模式同步接口
宿主注入到同包 Pi Extension 的 `PluginGuiSessionHandle`（`pi.gui`）SHALL 提供受当前插件隔离的模式查询、订阅与受控退出接口。

#### Scenario: 插件监听自身模式激活与退出
- **WHEN** 宿主切换会话 `activePluginMode`
- **THEN** 仅目标插件的 `onModeChange` 收到 `(true, modeId)`，其他插件的 `onModeChange` 在此前曾激活时收到 `(false, null)`
- **AND** `getActiveMode()` 返回当前宿主权威模式状态

#### Scenario: 插件受控请求退出自身模式
- **WHEN** 插件在用户批准计划后调用 `await gui.requestModeChange(null)`
- **THEN** 若当前会话激活模式属于该插件，宿主在串行边界内关闭该模式、停用对应 `toolPolicy` 并向双端广播 `activePluginMode: null`
- **AND** 若当前会话激活模式属于其他插件，宿主拒绝该请求且不改变他人模式

### Requirement: 通用非阻塞审查挂起原语
宿主 SHALL 通过 `gui.beginReviewHold(holdId, options?)` 与 `gui.settleReviewHold(holdId)` 提供通用的非阻塞审查挂起机制，取代 `projector.ts` 对特定工具名与英文通知文本的硬编码。

#### Scenario: 打开审查页期间保持当前回合运行态并允许交互
- **WHEN** 插件在回合中调用 `gui.beginReviewHold("plan-review", { modeId: "plan" })`
- **THEN** 当前回合在模型结束本轮工具输出后仍保持 `turnHeader.state === "running"` 与可停止状态，直到调用 `gui.settleReviewHold("plan-review")`

#### Scenario: 退出模式、用户中止或插件撤销时自动结算挂起
- **WHEN** 存在未结算的 review hold，且用户点击全局 Stop、关闭对应模式、或撤销/卸载该插件
- **THEN** 宿主自动结算该插件持有的所有 review hold，将对应回合收敛为完成/中断状态，绝不永久停留在运行中
