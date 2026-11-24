# 任务行触屏长按的菜单目标

## 背景

任务列表的三处列表视图（工作区平铺列表 `TaskList`、置顶 `WorkspacePinnedTasksSection`、
时间线 `WorkspaceTimelineTasksSection`）都是**列表级单例菜单**：一个 `ContextMenu` +
`ContextMenuTrigger asChild` 包住整个 `<ul>`，行只通过 `<li onContextMenu>` 上报"这次菜单
属于哪一行"。桌面右键能工作，是因为浏览器派发 `contextmenu` 事件：

```text
右键 li ──► li onContextMenu 写入 contextMenuTaskId
        └► 冒泡到 ul ──► Radix trigger.onContextMenu ──► onOpenChange(true)
```

触屏长按不走这条链。`@radix-ui/react-context-menu`（`dist/index.mjs`）的 trigger 在
`onPointerDown` 里对非鼠标指针起 700ms 定时器，超时直接 `handleOpen(event)` →
`onOpenChange(true)`，**不派发 `contextmenu`**，于是：

- 行的 `onContextMenu` 从未执行，`contextMenuTaskId` / `contextMenuItemKey` 保持 `null`；
- 列表级菜单照样 `open`，但 `TaskListItemContextMenuContent` 的渲染条件是"目标存在"，
  所以菜单打开后没有任何内容；
- 依赖行菜单的入口（例如原生插件「会话插件面板」）在触屏上不可达，桌面与手机配对 Web 的
  右键路径都正常。

## 规则

1. **只在按下时记落点，不在按下时开菜单。** trigger 的 `onPointerDown` 用
   `target.closest("[data-task-item-key]")` 读出命中行的 `data-task-item-key` /
   `data-task-id`，写进一个 ref。此时不 setState、不渲染菜单内容、不发任何请求，
   避免一次触摸滚动就挂载菜单树并触发任务路径读取。
2. **在 Radix 真正打开时定目标。** `ContextMenu` 的 `onOpenChange(true)` 取用一次记录的落点，
   校验它仍在当前渲染行里，再复用既有的 `handleOpenTaskContextMenu(taskId)` /
   `openPinnedItemContextMenu(itemKey)` / `openTimelineItemContextMenu(itemKey)`。
   目标状态仍由各列表唯一持有，不新增第二份派生态。
3. **鼠标指针完全不参与。** 只有 `pointerType` 为 `touch` / `pen` 才记录落点；鼠标右键继续由行
   `onContextMenu` 上报目标，桌面路径不受影响，也不会被落点覆盖成同一行的重复写入。
   `pointerType` 缺失（合成事件、输入来源不明）同样按鼠标处理，fail closed。
4. **手势结束时清空落点。** `pointerup` / `pointercancel` / `pointermove` 与 Radix 清定时器
   的条件一致，落点也在这些事件清空，避免"一次被取消的长按"留下过期目标，被后来的
   空白处右键误用。
5. **分组视图不改。** `GroupedTaskRow` 每行自带 `ContextMenu` + `ContextMenuTrigger`，
   长按本来就能定位到本行，保持现状。

```text
触屏长按 li ──► trigger.onPointerDown 记录 data-task-item-key（仅 ref）
            └─► 700ms 后 onOpenChange(true) ──► 取用落点 ──► 校验在列表内 ──► 写入目标
指针移动/抬起 ──► 清空落点

鼠标右键 li ──► li.onContextMenu 写入目标 ──► ul 冒泡 ──► onOpenChange(true)（落点为空，不改写）
```

## 数据契约

- 行 DOM 契约：`<li data-task-item-key="{workspaceKey}:{taskId}" data-task-id="{taskId}">`。
  `data-task-item-key` 与置顶/时间线的 `itemKey`、`buildTaskWorkspaceKey` 口径完全一致；
  `data-task-id` 让平铺列表不必解析复合 key 就能拿回 `taskId`。
- 读取函数只做 DOM 属性解析（`readTaskRowPointerContextTarget`），不读服务、不读 store，
  因此可以在 node 环境直接单测。
- 落点只在一次手势内有效；目标是否可用由各列表用现有行集合校验，过期落点直接丢弃。

## 验收

- `packages/ui/src/lib/taskRowPointerContextTarget.test.ts`：触屏/手写笔命中行返回
  `{ itemKey, taskId }`；鼠标指针、缺失 `pointerType`、命中空白（`closest` 为 null）、
  行缺属性或属性空白都返回 `null`；不会因为行属性不完整而给出半个目标。
- 桌面右键行为不变：行 `onContextMenu` 仍是唯一上报路径（鼠标落点恒为空）。
- 触屏长按后菜单出现在按下的那一行，且菜单内容（含原生插件「会话插件面板」入口）可见。
- 分组视图长按行为不变。

### 真实手势 E2E（本切片不执行浏览器，交由手势取证）

Electron（触屏或 DevTools 触摸模拟）：

1. `pnpm dev:desktop` 打开工作区，展开侧栏任务列表。
2. 在某一任务行上按住不动约 0.8 秒后抬起。
3. 期望：右键菜单出现在该行，包含「会话插件面板」；点击后打开该行会话的面板。
4. 在同一行用鼠标右键，菜单与基线一致（同一行、同一份内容）。

手机配对 Web（iPhone Safari）：

1. 桌面开启手机远控并用 iPhone 扫码配对，进入任务列表。
2. 长按某一任务行约 0.8 秒后抬起。
3. 期望：菜单出现在该行并包含「会话插件面板」；列表滚动后再长按另一行，菜单跟随新行。
4. 反向验证：长按列表空白处不出现任何行的菜单内容。
