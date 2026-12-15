# 子智能体启用状态与工具覆盖

## 内置角色开关

设置页为每个内置角色显示独立开关，默认启用。关闭后保留只读角色行、编辑入口及模型和工具覆盖，不提供删除。用户级开关维持原状，项目和插件角色不增加开关。相同名字的其他来源按原有优先级解析。

```text
设置页 Switch → ISubagentsService.setEnabled({ agentId, enabled })
             → subagentsService.writeQueue → v2/agents-state.json.disabledAgentIds
                 ├→ list → 设置页显示状态，输入框过滤停用项
                 └→ loadZCodeAgentProfiles → normalizeAgentProfiles → 模型目录和调用校验
```

- 用户级状态沿用目标 Host 的现有存储和稳定 ID（`createAgentStateId` 的 source、scope 均为 `built-in`）。重复设置同一值幂等，无需迁移。桌面与 Web 共用服务接口，保存后重读，写入失败提示错误，不改变会话流或回放。
- Pi 主会话下一次发起对话时刷新工具说明，已发出的上下文和在跑的任务保持不变。每次前后台派发均重新查目录，关闭后凭旧名称无法启动。目录读取失败时不沿用旧快照。无可用角色时不向模型声明 `picode_subagent`，重新启用可恢复。兼容 core runtime 在创建时使用相同过滤规则。
- 状态文件不存在时默认启用。文件损坏或无法读取时，设置服务报错且不覆盖原文件，运行时不提供内置角色。有效旧对象缺少禁用列表时按空列表处理。
- 验收覆盖单个角色关停和恢复、重建服务仍保留状态与覆盖、禁用全部内置后仅剩自定义角色或目录为空、同一会话中工具说明变化、旧名称派发被拒绝。

## 工具覆盖

设置页「子智能体」可以为内置的 7 个角色（`scout`、`researcher`、`evidence-auditor`、`worker`、`reviewer`、`oracle`、`delegate`）配置启用哪些工具。用户级、项目级、插件代理不走这条：它们的 Markdown / 插件清单本来就带 `tools`，由各自的编辑入口维护。

## 所有权与存储

唯一所有者是 `<storageRoot>/v2/agents-state.json` 的 `builtInToolOverrides`：角色名 → 覆盖对象。模型覆盖 `builtInModelSelectionOverrides`、禁用列表 `disabledAgentIds` 同一文件、同一写队列（`subagentsService` 的 `writeQueue`）。

```json
{
  "builtInToolOverrides": { "researcher": { "tools": ["read", "one_search"] }, "worker": "inherit" }
}
```

- 没有这个 key = 继承角色默认工具（`packages/shared/src/builtin-subagents.ts` 的 `tools`）。
- `tools` 三种取值：省略 = 角色默认；`"inherit"` = 当前可用的 Pi 内置工具；数组（可为空）= 白名单。**空数组是有效值，表示无工具**；删除覆盖要传 `tools: null`。
- `excludeTools` 在 `tools` 解析之后做减法。显式数组在设置页投影与 `normalizeAgentProfiles` 里就直接减完；`"inherit"` 保留 `tools: ["*"]` 与 `toolsExclude`，到 Pi 白名单那一层再减。
- 工具名遵循 Pi 精确工具名；扩展工具在选择器中显示实际注册名，不做展示别名替换。
- 非 7 个角色的名字直接拒绝，不写盘。
- 内置角色仍然 `readOnly: true`：覆盖不写角色 Markdown，也不改任何用户/项目代理文件。

## 读写两侧

设置页和运行时通过 shared/node 的 `readSubagentStateFile` 读取和解析同一份状态，设置服务负责写入开关及覆盖。

| 侧                | 入口                                                                                                 | 结果                                                                                                  |
| ----------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 设置页            | `subagentsService.list()` → `createBuiltInAgents`                                                    | `tools` 是生效列表（`["*"]` 表示全部内置工具）；有覆盖时带 `toolsOverride`，inherit 时另带 `toolsExclude` |
| `picode_subagent` | `bootstrap` 的 `loadZCodeAgentProfiles` → `pi-capabilities.listSubagents` → `normalizeAgentProfiles` | 覆盖替换角色默认 `tools`，再交给 `piToolNamesForAgent` 收口成 Pi 白名单                               |
| core runtime      | `loadZCodeAgentProfiles` → `runtimeConfig.subagents.builtInToolOverrides` → `normalizeAgentProfiles` | 同上                                                                                                  |

`builtInToolOverrides` 的解析只在 `parseBuiltInSubagentToolOverrides`（shared）里做一次规则定义：只接受 7 个角色名，接受覆盖对象或早期的裸数组，逐条 trim、去重、丢非字符串。两个 reader 都调它，不得各自补默认值。

## 子代理工具与扩展

PiCode 不为任何特定扩展维护工具别名或默认工具清单。内置角色默认只声明 PiCode/Pi 内置工具；扩展工具由用户通过通用子代理工具覆盖配置选择。工具目录从当前 workspace 实际可用的 Pi 内置工具与 Pi 扩展工具扫描生成，使用精确工具名。显式选择的扩展工具仍按工具名反查 provider 并只加载对应扩展；当前不可用时按既有规则报错。

白名单（`tools`）仍然是声明面的唯一入口：未列出的工具不会被声明给模型，扩展自己调 `setActiveTools` 不在这个保证内。

扩展在子会话进程本地加载并执行；SSH 工作区只有内置读写工具走远端，扩展工具仍在本地。给 SSH 工作区的角色配工具时，别把只对远端有意义的扩展工具写进覆盖。

工具目录按当前工作区扫描可用的 Pi 内置工具、普通 Pi 扩展工具及 [PiCode 原生插件工具](../../../../docs/specs/picode-native-plugin-capabilities.md#子代理使用原生插件工具)，并分别标注来源。筛选遵循 PiCode 插件启用计划，工具项保留 Pi 注册原名。MCP 与子代理派发工具仍排除。

清单拉取失败时，编辑器只展示当前生效的工具名并提示失败，不隐藏已有选择。

## 设置页交互

- 三种模式：角色默认（不写覆盖）、全部内置工具（`tools: "inherit"`，未勾选的写进 `excludeTools`）、自定义（`tools` 数组，至少留一个；空列表只可能来自手改状态文件）。
- 「恢复角色默认」清掉覆盖；「使用全部内置工具」切到 inherit 模式。
- 保存时模型覆盖与工具覆盖各写一次，走同一条写队列。

## 事件顺序

1. 用户在编辑表单里勾选工具，保存。
2. `setBuiltInToolOverride` 进写队列，串行写状态文件；模型覆盖仍在同一次保存里调 `setBuiltInModelOverride`。
3. 下一次 `picode_subagent` 调用时 `listSubagents` 重新读盘，新白名单与扩展加载立即生效，不需要重启会话。core runtime 的子代理端口在创建时归一化一次，覆盖要等新的 runtime 才生效；父会话提示词里的角色工具面在新建 runtime 后同步。

## 验收场景

- 覆盖 `researcher` 只留 `read` + `example_search`：子会话只声明这两个工具及其对应 provider，不会自动加入其他扩展工具。
- `tools: "inherit"` + `excludeTools: ["bash"]`：`normalizeAgentProfiles` 保留 `tools: ["*"]` 与 `toolsExclude`，`piToolNamesForAgent` 展开全部内置工具后减掉 `bash`。
- `tools: []`：子会话没有任何工具，启动照常。
- 清空覆盖：`tools` 回到角色自己的 Pi 内置工具默认值，不包含第三方扩展工具。
- 覆盖里显式列出的扩展工具在当前环境没有提供者：启动即失败并列出缺失工具名；角色默认里的扩展工具缺失只静默裁剪。
- 用户/项目/插件代理的 `tools` 不受影响，仍由各自文件决定。
- 工具清单接口失败：编辑器仍显示当前生效工具，保存照常写覆盖。
