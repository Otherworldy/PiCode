# 配对手机终态页：复用启动失败布局，但不给会瞬间夺回连接的重试

## 背景

`packages/web/src/mobileRemoteReconnect.ts` 把断开后的不可恢复情况收敛成三种终态
（`MobileRemoteTerminalReason`）：`pairing-ended`、`superseded`、`retry-exhausted`。
控制器进入终态即 `stopped = true`：取消待执行的重试、不再上报、也不再探测配对，
**没有自动重试**。

`packages/web/src/mobileRemoteApp.tsx` 拿到终态后只有一个出口：渲染
`packages/web/src/webBootstrapErrorScreen.tsx`。而那个组件原本只服务「Web 启动失败」：

```tsx
export function WebBootstrapErrorScreen({ message }: { message: string }) { ... }
// 标题固定为「Web 启动失败」/「Web bootstrap failed」，永远带一个 reload 按钮
```

于是手机终态被呈现成「Web 启动失败 + 重试」，两个后果都是错的：

1. **文案错**。配对已结束（口令失效、桌面重新扫码）不是 Web 启动失败，用户照着标题
   重试，只会得到同一个页面。
2. **重试按钮有害**。`window.location.reload()` 会重新跑 `/mobile` 的 bootstrap，
   `POST /ws` 一次新连接；`superseded` 的设备被接管后本来已经停下，一旦重新加载就
   立刻连上去，桌面配对端随即用 `MOBILE_REMOTE_SUPERSEDED_CLOSE_CODE`（`4409`）
   把另一台正在用的设备顶掉——两台设备互相踢，正是终态要阻止的事。
   `pairing-ended` 同理：重新加载只会把失效配对重演一遍启动失败。

## 状态所有者

| 职责                                                           | 所有者                                                 |
| -------------------------------------------------------------- | ------------------------------------------------------ |
| 终态语义（`pairing-ended` / `superseded` / `retry-exhausted`） | `mobileRemoteReconnect.ts`，已有，不改                 |
| 终态文案                                                       | `mobileRemoteApp.tsx` 的 `terminalMessage`，已有，不改 |
| 终态标题 + 是否给重试                                          | `mobileRemoteApp.tsx` 渲染终态页时的两个 props         |
| 布局、「Web 启动失败」默认标题、重试动作                       | `webBootstrapErrorScreen.tsx`，唯一实现                |

重连控制器不认识 UI，`webBootstrapErrorScreen` 不认识终态原因。中间只传
`title` / `message` / `showRetry` 三个值，不新增状态机、不引入第二套错误页。

## 规则

1. **一个布局，标题可覆盖。** `WebBootstrapErrorScreen` 新增可选 `title`；不传时保持
   原有的本地化默认标题（「Web 启动失败」/「Web bootstrap failed」）。
2. **终态标题是「连接已断开」**（`Connection ended`），按 `navigator.language` 本地化，
   与同文件 `copy()` 及页面内其他文案一致。三种终态共用这一个标题，差异由正文表达。
3. **`showRetry` 只在 `retry-exhausted` 为真。** 有界重试预算耗尽后重新加载是唯一恢复
   手段，所以保留 reload 按钮；其余两种终态不渲染按钮。
4. **`pairing-ended` / `superseded` 不给任何自动重试入口。** 控制器已停，页面也不提供
   按钮：重新加载会立刻重建 socket 并触发 `4409` 接管，等于把终态重新变成互相顶替。
5. **通用 Web 启动失败保持原样。** `main.tsx` 的 `renderWebBootstrapError` 不传新 props，
   因此标题、正文、重试按钮行为与之前完全一致。
6. **不做 UI 改版。** 卡片、间距、字号、颜色、按钮样式沿用现有类名；只改标题来源和
   按钮的有无。

## 事件顺序

```text
socket close / connect 失败
  └─ mobileRemoteReconnect：终态判定（一次）→ stopped，取消重试
       └─ onTerminal(reason) → MobileRemoteApp.setTerminalReason
            └─ WebBootstrapErrorScreen
                 ├─ title =「连接已断开」（本地化）
                 ├─ message = terminalMessage(reason)
                 └─ showRetry = reason === "retry-exhausted"
                      ├─ true  → 按钮 → window.location.reload() → /mobile bootstrap 重跑一次
                      └─ false → 无按钮（唯一的恢复路径是用户在桌面重新配对并重新扫码）
```

## 验收场景

- `superseded` → 标题「连接已断开」/「Connection ended」，正文说明被另一台设备接管，
  **没有**重试按钮，重新加载不会由页面自己发起。
- `pairing-ended` → 同上，正文要求回到桌面重新扫码，**没有**重试按钮。
- `retry-exhausted` → 同上标题，正文提示确认桌面仍在运行，**有**重试按钮，点击
  `window.location.reload()`。
- 普通 Web 启动失败（`/api/server-info`、`POST /ws` 建立失败）→ 标题仍是
  「Web 启动失败」，仍带重试按钮。
- 中文 / 英文环境标题与按钮文案各自本地化。

回归用例（仓库根目录）：

```bash
(cd packages/web && ../../node_modules/.bin/vitest run src/webBootstrapErrorScreen.test.tsx)
(cd packages/web && ../../node_modules/.bin/vitest run src/mobileRemoteReconnect.test.ts)
pnpm typecheck && pnpm lint
```
