# Proposal

## Why

Windows 版 PiCode 的内置网页可以在加载时触发整个桌面窗口全屏，导致地址栏等应用控件无法点击。网页全屏应留在浏览器页签内。

## What Changes

- 拒绝普通内置浏览器网页发起的原生 HTML 全屏请求，应用全屏由 PiCode 的桌面窗口命令控制。
- 让前台页签中受支持的网页全屏请求在该页签的网页视口内呈现，地址栏、标签栏和对话区保持可操作。
- 提供退出全屏的浏览器工具栏入口和 `Esc` 路径。页签失去前台状态、跨文档导航或 guest 更换时结束全屏。

## Capabilities

### New Capabilities

- `embedded-browser-fullscreen` 定义桌面普通内置浏览器的全屏边界、页内呈现和退出行为。

### Modified Capabilities

## Impact

范围为桌面普通内置浏览器的手动页签和 Agent 控制页签。改动涉及 Electron 浏览器权限、固定 guest preload、页签生命周期和浏览器工具栏。插件页面和 Coding Plan 网页各自使用所属 guest 的策略。
