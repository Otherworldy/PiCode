# Design

## Context

`V4ComposerToolbar` 从目标 Host 的 `ModelSelectionView` 取得档位和顺序，从 Composer 的有效模型选择取得当前值；`resolveDraftThoughtCurrentValue` 会把未选择或失效值保留为空。现有 `ThoughtLevelCycleControl` 同时被自动化、错峰任务和子代理设置使用，各入口的提交语义不同。本设计只更换聊天入口。

## Goals / Non-Goals

- 保持工具栏收缩优先级、浮层互斥、禁用状态、快捷键和焦点规则。滑轨在弹层内，不参与工具栏宽度分配。
- 不创建另一份已接受的档位状态，不修改草稿结构或 Host 命令，不把滑动路径当作一串模型切换。

## Decisions

1. **聊天专用的受控选择器。** 参考 [Codex 模型与思考强度入口](https://learn.chatgpt.com/docs/models)，`V4ComposerToolbar` 只显示一个模型按钮：模型名后以次级文字附上当前档位，不显示渠道前缀；档位未选、已失效或模型没有档位时只显示模型名。档位随工具栏收缩优先隐藏，且始终单行。短名取自当前目录条目或插件的模型显示名，不拆分模型名中的 `/`。详情使用同一选择的渠道显示名（缺失时使用渠道 ID）与短名；内置套餐也保留渠道。悬停提示和可访问名称附上当前档位。档位面板底部的模型身份始终占一行。弹层保留默认宽度，按名称适度扩展且不越过视口；空间仍不足时只截断文字，保留两侧图标和完整的悬停、读屏名称。点该行后可在模型菜单标题查看完整选择。无有效模型时沿用占位，不拼接渠道。`activeConfigPicker` 互斥选择紧凑档位面板或原模型菜单，两者复用同一工具栏按钮位置；点面板里的模型名或按 Ctrl+M 显式进入模型菜单，不复制其连接、插件、管理入口或提交逻辑。有可见的 `session.composer.modelPopup` 动作时始终打开紧凑弹窗并在模型行下方展示；否则没有模型，或既没有 Fast 开关又没有可调整档位时直接进入模型菜单；唯一未选档允许显式确认。其他场景的共享选择器保留原行为。按钮文字使用本地化消息，折叠时保留可访问名称。面板顶部居中着色展示当前或预览的英文档位，不显示序号或总数，右上角可恢复同一 provider/model/pluginConfiguration 下仍受支持的 Host 首选档位。档位区与底部整行的模型入口用分隔线区分。PiCode 按当前显示档位在候选序列中的索引取离散色阶，不按译名查色；普通明暗主题都使用白色底轨并标出每个停靠点。将指针位置取最近的档位索引，拖柄位置、填充长度、填充色和名称全部由这个整数派生，不插值、不补档。左上角的闪电控制 Fast，按模型的实际请求协议决定是否显示。粗胶囊轨道沿用约 20px 的可见高度；渐变和静态星点只绘制在填充层，渐变色由当前显示档位决定，未填充部分保持白色。圆形拖柄与停靠点共享中心线。触控目标仍为整行，强制颜色下不绘制装饰背景，改用系统高亮。档位名是只读文本，直接取 `shown`，不带箭头、不展开选项。多档时面板默认聚焦滑轨，用点按、拖动或方向键选档；数值范围保留在滑轨的 ARIA 属性中，不作为可见文字。浅色和深色沿用各自浮层表面。聊天输入框把渠道候选投影为同一份显示序列：已知档按 `off → on → minimal → low → medium → high → xhigh → max → ultra` 的顺序排列；按原值识别标准值及别名，同强度稳定排序，自定义值留在原槽位。滑轨、方向键和 Ctrl+T 都消费这份序列；提交继续使用原始值，不改 Host 目录或当前选择。档位是渠道术语：悬停提示、面板标题和可访问名称直接展示原始英文值（含大小写及别名）；只有原值本身是已识别的中文档名时才显示对应标准英文，无已知英文名的自定义值原样显示。占位和操作提示继续本地化，共享选择器不受影响。
2. **预览是一次手势，而不是草稿。** 只在面板内保存本次指针操作预览的档位索引。点刻度或完成拖动时，经同一入口检查目标上下文、可用性、候选成员和是否与当前值相同，再调用已有 `onSelectThought`。键盘每次有效移动是一次独立操作，面板保持打开以便连续调整。取消手势、面板卸载、禁用或作用域/候选变化均使手势失效。不要在渲染、同步候选或关闭面板的 effect 中提交。
3. **未选择与第一档不同。** 无有效当前值时使用已有占位语义，不画出已选首档；点第一档也必须能提交。若只剩一个候选且未选，仅提供一个应用该档位的按钮，不显示滑轨或列表；已选则仅展示。零候选只隐藏档位，不隐藏模型选择。
4. **提交效果不变。** 空闲时继续更新 Composer 草稿；运行中继续让 `SessionPane.handleSelectThought` 按既有条件调用 `applyRunningModelSelection`。避免每经过一个刻度就进入这条链，不在控件中直接调用服务、保存设置或监听会话投影。

```text
Host catalog (raw values)         --> order known slots --> slider / shortcuts
Composer selection (raw value)    --> find its displayed stop (no writeback)
model name / Ctrl+M               --> existing model menu --> existing model selection path
pointer move                      --> nearest index --> thumb + fill + label (preview only)
release / tick / arrow / restore / single --> validate target --> onSelectThought (keep panel open)
                                                       --> Composer draft
                                                       --> existing running-session path, if eligible
outside / trigger / Escape        --> activeConfigPicker closes panel
cancel / close / context change   --> discard preview
```

## Risks / Trade-offs

- **拖动期间上下文变化**：预览绑定当前工作区/会话、模型身份以及渠道候选值的原始序列；即使重排后显示顺序相同，原始序列变化也取消旧手势。失效后不接受旧手势的释放；即便两个模型恰好有同名档位也不例外。
- **窄屏与长翻译**：弹层宽度不超过可用视口，保证拖柄两端不被裁掉，滑动时标题可换行显示完整的自定义档位名；不依靠悬停说明为触屏补信息。按既有策略处理桌面回焦与触屏软键盘。
- **假阳性测试**：除断言最终标签外，浏览器用例还要在松手前后分别读取提交次数和值，以便发现中间档位误发。

无需迁移或新增持久化数据；回退只需恢复聊天工具栏原来的选择器。

## Fast 开关与请求顺序

```text
Pi 模型 api → 目录 supportsFastMode → 聊天入口
会话草稿 → 发送时冻结 modelSelection.options.fastMode → Pi Host 会话
运行时切换 → switchModelConfig.fastMode → 同一会话 → 下一次主请求
明确拒绝 → 当前会话记录渠道和模型 → 通知客户端 → 去掉参数重试一次
```

开关默认关闭。Host 独立检查协议，模型名不参与判定。闪电表示用户请求加速，渠道可能静默忽略。桌面实时更新与手机重连快照共用会话配置。没有可调整档位时仍可通过面板使用 Fast。主请求有输出后不再回退，避免重复生成。

同模型调档 → 更新草稿 → 按 Host 解析的模型与支持档位校验并展示 → 提交。目录查询只依赖选型身份和插件配置，调档不切换目录所有者。
