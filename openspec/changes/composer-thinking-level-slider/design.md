# Design

## Context

`V4ComposerToolbar` 从目标 Host 的 `ModelSelectionView` 取得档位和顺序，从 Composer 的有效模型选择取得当前值；`resolveDraftThoughtCurrentValue` 会把未选择或失效值保留为空。现有 `ThoughtLevelCycleControl` 同时被自动化、错峰任务和子代理设置使用，各入口的提交语义不同。本设计只更换聊天入口。

## Goals / Non-Goals

- 保持工具栏收缩优先级、浮层互斥、禁用状态、快捷键和焦点规则。滑轨在弹层内，不参与工具栏宽度分配。
- 不创建另一份已接受的档位状态，不修改草稿结构或 Host 命令，不把滑动路径当作一串模型切换。

## Decisions

1. **聊天专用的受控选择器。** 参考 [Codex 模型与思考强度入口](https://learn.chatgpt.com/docs/models)，`V4ComposerToolbar` 只显示一个「模型名 · 档位」按钮。`activeConfigPicker` 互斥选择紧凑档位面板或原模型菜单，两者复用同一工具栏按钮位置；点面板里的模型名或按 Ctrl+M 显式进入模型菜单，不复制其连接、插件、管理入口或提交逻辑。没有模型、没有档位、或唯一档已选时直接进入模型菜单；唯一未选档允许显式确认。其他场景的共享选择器保留原行为。按钮文字使用本地化消息，折叠时保留可访问名称。参考用户提供的 Codex 面板，头部左侧闪电仅作标识，中间上下排列档位名和真实模型名，右侧的恢复按钮仅提交同一 provider/model/pluginConfiguration 且仍受支持的 Host 首选档位。下方胶囊轨道取色参考 [Codex 公开交互示例](https://learn.chatgpt.com/docs/models) 的蓝色填充和 Ultra 的蓝紫渐变。PiCode 按当前显示档位在候选序列中的索引取离散色阶，不按译名查色；普通明暗主题都使用白色底轨并标出每个停靠点。将指针位置取最近的档位索引，拖柄位置、填充长度、填充色和名称全部由这个整数派生，不插值、不补档。保留静态星点、浅色圆形拖柄和强制颜色下的系统高亮。点标题可打开文字选项，不再常驻标签行；浅色和深色沿用各自浮层表面。聊天输入框把渠道候选投影为同一份显示序列：已知档按 `off → on → minimal → low → medium → high → xhigh → max → ultra` 的顺序排列；按原值识别标准值及别名，同强度稳定排序，自定义值留在原槽位。滑轨、列表、方向键和 Ctrl+T 都消费这份序列；提交继续使用原始值，不改 Host 目录或当前选择。档位是渠道术语：合并按钮、面板标题、列表和可访问名称直接展示原始英文值（含大小写及别名）；只有原值本身是已识别的中文档名时才显示对应标准英文，无已知英文名的自定义值原样显示。占位和操作提示继续本地化，共享选择器不受影响。
2. **预览是一次手势，而不是草稿。** 只在面板内保存本次指针操作预览的档位索引。点刻度或完成拖动时，经同一入口检查目标上下文、可用性、候选成员和是否与当前值相同，再调用已有 `onSelectThought`。键盘每次有效移动是一次独立操作，面板保持打开以便连续调整。取消手势、面板卸载、禁用或作用域/候选变化均使手势失效。不要在渲染、同步候选或关闭面板的 effect 中提交。
3. **未选择与第一档不同。** 无有效当前值时使用已有占位语义，不画出已选首档；点第一档也必须能提交。若只剩一个候选且未选，提供一次明确的点选动作；已选则仅展示。零候选只隐藏档位，不隐藏模型选择。
4. **提交效果不变。** 空闲时继续更新 Composer 草稿；运行中继续让 `SessionPane.handleSelectThought` 按既有条件调用 `applyRunningModelSelection`。避免每经过一个刻度就进入这条链，不在控件中直接调用服务、保存设置或监听会话投影。

```text
Host catalog (raw values)         --> order known slots --> slider / list / shortcuts
Composer selection (raw value)    --> find its displayed stop (no writeback)
model name / Ctrl+M               --> existing model menu --> existing model selection path
pointer move                      --> nearest index --> thumb + fill + label (preview only)
release / tick / arrow key        --> validate target --> onSelectThought
                                                       --> Composer draft
                                                       --> existing running-session path, if eligible
cancel / close / context change   --> discard preview
```

## Risks / Trade-offs

- **拖动期间上下文变化**：预览绑定当前工作区/会话、模型身份以及渠道候选值的原始序列；即使重排后显示顺序相同，原始序列变化也取消旧手势。失效后不接受旧手势的释放；即便两个模型恰好有同名档位也不例外。
- **窄屏与长翻译**：弹层宽度不超过可用视口，保证拖柄两端不被裁掉，所有档位均可从标题展开按名称点选；不依靠悬停说明为触屏补信息。按既有策略处理桌面回焦与触屏软键盘。
- **假阳性测试**：除断言最终标签外，浏览器用例还要在松手前后分别读取提交次数和值，以便发现中间档位误发。

无需迁移或新增持久化数据；回退只需恢复聊天工具栏原来的选择器。
