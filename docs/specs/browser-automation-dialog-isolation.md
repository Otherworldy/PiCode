# 内置浏览器自动化弹窗隔离

## 产品规则与所有者

- 受 Agent 控制的浏览器页签（包括已认领的用户页签）调用 `alert/confirm` 时，不得打开 PiCode 原生系统对话框或抢占主窗口。
- `BrowserGuestManager` 按现有 tab owner、guest identity、claimable 与生命周期决定控制归属，是 pending dialog 的唯一所有者；不使用窗口级“最近执行工具”时间窗推断归属。
- 页面 preload 在调用原生 API 前通过现有同步 IPC 交付弹窗。受控页签的 IPC 回复保留到 `handleDialog`，以保持 alert 阻塞和 confirm 返回值语义；`getDialog` 只返回可序列化的弹窗描述。
- 手动浏览、未被 Agent 认领的页签继续使用既有带来源信息的对话框。编码套餐网页保持其专用 preload 与行为。
- 普通内置浏览器 guest 禁用 Chromium 默认对话框，作为 preload 未覆盖或 IPC 不可用时的边界保护；不能将错误堆栈重新回退成 PiCode 系统弹窗。

## 接口与事件顺序

```text
page alert/confirm
  → preload sync IPC
  → BrowserGuestManager: validate current guest + controlled tab
      → pendingDialogs[tabId] = descriptor + reply
      → getDialog (same existing browser/session scope)
      → handleDialog → delete pending → reply to page
  → unclaimed manual tab → existing source-labelled dialog controller
```

- 页签归属与既有 window/workspaceIdentity/session/browserGeneration 隔离保持不变；desktop-continuous 与 web-remote-replayable 仍通过同一 Host→Main 命令路径调用现有接口，无协议变化。
- 弹窗不依赖 CDP 是否 attached，命令间隙发生的弹窗仍可查询和处理。已有 preload 弹窗必须在等待 guest 导航恢复之前回复；挂起恢复或崩溃重绑中的首屏脚本也遵循这一顺序。回复前仍需验证所属 scope 与当前 guest 的有效性。

```text
恢复导航 → 首屏弹窗 → pending dialog
                         → getDialog → handleDialog（不等待恢复）→ 回复页面
恢复导航 ← 页面继续 ←──────────────────────────────────────────┘
```

- 关闭页签、guest 换代/销毁、结束所属 turn/session、释放控制权时，未处理的桥接弹窗只取消一次（confirm 返回 false），释放同步 IPC；旧 guest 的回复不得删除新 guest 的弹窗。
- 同一页签已有待处理弹窗时，不允许后来的 frame 覆盖该弹窗；后来的请求取消，原请求仍能被处理。
- 非法 payload 不进入 pending dialog。普通工具执行异常继续返回现有结构化错误，不增加全局错误框。

## 验收场景

1. Agent 创建的 `iab-tab:` 页签调用包含 TypeError/堆栈的 alert，无原生对话框；getDialog 返回原文，handleDialog 后页面继续。页签先以空白或恢复 bootstrap guest 完成登记，再导航到业务页面；新文档首屏脚本在 DOM ready 前调用 alert 也必须被捕获。
2. confirm 在处理前不返回；accept=true/false 分别精确返回 true/false；IPC 的回复回调不泄漏到 getDialog 的 wire 数据。
3. CDP 已 detach、连续工具调用之间以及同源 iframe 中产生的弹窗仍留在所属页签。
4. 未认领的手动页签继续显示来源对话框；认领后隔离，释放后恢复手动行为。
5. 其他 session 或过期 browser generation 无法查询/处理该弹窗。
6. pending dialog 期间关闭/换代/turn end/session close 不遗留阻塞，不对后来 guest 的弹窗执行陈旧回复；并发 frame 的第二个请求不覆盖第一个。
7. Electron 实例中执行上述 alert/confirm，拦截原生 dialog API 计数为零；主进程仍能响应并完成工具操作。
8. 崩溃重绑和挂起恢复的导航尚未完成时，首屏 alert/confirm 仍可通过 getDialog/handleDialog 处理，处理后恢复完成；其他 scope、过期 generation 或失效 guest 不能越过验证。

## 验证

- 单元回归：`pnpm exec vitest run packages/desktop/src/main/browserView/browserGuestManager.dialog.test.ts`。
- Electron 交互回归：`node packages/desktop/scripts/browser-dialog-isolation-probe.mjs`，使用真实 guest、preload IPC 与 BrowserGuestManager，覆盖重绑恢复中的首屏导航及未包装原生 API 的禁止弹框边界。临时 profile 与 bundle 使用独立目录，不访问截图中的游戏页面。
- 静态检查：根目录 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`；检查结果按当前工作区实际状态报告。
