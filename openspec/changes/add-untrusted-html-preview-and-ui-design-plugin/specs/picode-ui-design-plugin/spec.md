## ADDED Requirements

### Requirement: 独立原生插件工程与严格 HTML 白名单动态策略
`picode-ui-design` SHALL 作为独立插件工程位于 `D:\Study\Code\Github\PiCode_Plugins\picode-ui-design`，声明 `kind: "mode"`（`modeId: "ui-design"`、`slashCommand: "ui-design"`、中英双语）与 `kind: "toolPolicy"`（`whenMode: "ui-design"`、`readOnly: true`、`denyShell: true`、`tools: ["write", "edit", "ui_design_submit"]`、`pathPatterns` 仅匹配工作区 `designs/` 下的 `.html`/`.htm`）。

#### Scenario: UI 设计模式激活时仅允许读写 `designs/` HTML 并阻断逃逸入口
- **WHEN** 会话处于 `picode-ui-design` 的 `ui-design` 模式
- **THEN** 只读工具、`designs/` 下 `.html`/`.htm` 的 `write`/`edit` 与带 `designs/` HTML 路径的 `ui_design_submit` 被放行；产品源码写操作、Shell 工具以及 `codemode` / `node_repl` / `picode_subagent` 均被宿主动态 `toolPolicy` 阻断

#### Scenario: 退出模式后立即恢复全部正常写权限
- **WHEN** 用户在审阅页批准设计或手动退出 `ui-design` 模式
- **THEN** 动态 `toolPolicy` 立即卸载，下一工具调用可正常修改工作区产品代码

### Requirement: 同包 Pi 扩展承接提示约束、自动续写与非阻塞审阅闭环
`picode-ui-design` 的 `extensions/ui-design.ts` SHALL 完整承接自包含 HTML 系统提示、隐藏轮次提醒、至多 1 次自动续写（`NUDGE_LIMIT = 1`）、`ui_design_submit` 工具与 `pi.appendEntry` 分支持久化，并通过 `pi.gui` 提供并发幂等的审阅动作。

#### Scenario: 未写 HTML 或未提交审阅时最多自动续写一次
- **WHEN** `ui-design` 模式激活期间模型正常结束一轮回复且无工具调用，本轮未产出 `designs/` HTML 或写完后未调用 `ui_design_submit`
- **THEN** 扩展追加不进时间线的 `custom_message`（`customType: "picode-ui-design", display: false`）自动续写一次；单次用户输入最多续写 1 次，退出模式后旧隐藏消息自动失效

#### Scenario: 提交原型挂起审阅并双端幂等收口
- **WHEN** 模型调用 `ui_design_submit({ path, title? })`
- **THEN** 扩展校验路径在工作区 `designs/` 内、读取 HTML、持久化修订、推送 GUI 状态、调用 `beginReviewHold` 并打开 `ui-design-review` 表面；用户触发 `requestChanges` 将结构化批注发回模型并保持 UI 设计模式，触发 `approve` 同步提交终态、结算挂起并调用 `requestModeChange(null)` 自动退出 UI 设计模式（重复/并发点击仅执行一次），触发 `dismiss` 仅结算挂起

### Requirement: 基于 `@plannotator/ui` HtmlViewer 的双端严格 CSP 审阅页
`picode-ui-design` 的审阅页 `ui/` SHALL 打包 Apache-2.0 `@plannotator/ui` 的 `HtmlViewer` 与 `AnnotationToolstrip`（`exportAnnotations`），通过宿主通用 `untrusted-html-preview` 能力渲染不可信 HTML 原型，满足零内联脚本/样式与无外网请求的严格 CSP 校验。

#### Scenario: 桌面端与手机 Web 端完成 HTML 预览、批注与反馈导出
- **WHEN** 审阅页在桌面侧栏 Tab 或手机全屏 Sheet 打开并加载包含内联样式与脚本的自包含 HTML 原型
- **THEN** 页面在严格插件页 CSP（`frame-src <previewOrigin>`、无 `'unsafe-inline'`）与严格离线预览 CSP 下 0 违规运行，支持元素/文本批注、视口切换与结构化反馈发送，并打包为可安装 `dist/picode-ui-design-0.1.0.zip`
