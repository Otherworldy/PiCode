# Design: 通用会话模式插件平台与 `picode-plan`（任务 1 / M1）

## Context

- 现有统一原生插件平台已提供：单包 `piExtensions` + `pi.gui` 隔离句柄 + 30 个 GUI 挂载点 + 严苛 CSP 的 `renderer: "page"`（`default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; frame-src 'none'`）。
- 现行问题：
  1. `kind: "mode"` 与 `kind: "toolPolicy"` 在 `plugin-sdk` 中仅有静态原型，尚未进入宿主裁决、`listContributions` 投影或 Composer 模式下拉菜单；
  2. `NativePluginCapabilityHost` 的 `toolPolicy` 只能安装即全局生效，不能按模式动态启停，且 `NESTED_TOOL_ENTRIES` 遗漏 `picode_subagent`；
  3. Plan 模式在主仓遗留多处 Plannotator 特判，且无法在配对手机 Web 端审阅批注；
  4. 新任务草稿（`sessionId == null`）时会话尚未创建、Pi Extension 尚未启动，模式预选必须由宿主在 `createSession` 时原子生效。

## Goals / Non-Goals

### Goals
- 用 **4 个最小通用宿主原语** 撑起 Plan（M1）、UI 设计（M2）、Goal（M3）及任意第三方模式插件；
- 宿主始终是模式激活态、互斥仲裁、工具门禁与审查挂起的唯一权威；
- `picode-plan` 复用 Apache-2.0 `@plannotator/ui` 的 `Viewer` + `AnnotationToolstrip` 打包进 `renderer: "page"`，在严苛 CSP 下桌面与配对手机双端可用；
- 主仓清除内置 Plan 开关与 Plannotator Plan 特判，且**禁止宿主代码引用 `picode-plan` 的插件 ID、工具名或表面 ID**；
- 任务 1 完成后，暂留的内置 UI 设计与 Goal 模式保持正常互斥且零回归，历史旧会话只读打开不崩溃。

### Non-Goals
- 本变更不引入不可信 HTML 沙箱预览帧，不迁移 `ui-design-mode.ts`（留待任务 2 / M2）；
- 本变更不迁移或删除 `goal-controller.ts` 与 SQLite `session_target`（留待任务 3 / M3）；
- 不向插件暴露 `HostQueue` 内部调度、SQLite 事务钩子、raw Pi 事件总线或放宽 `renderer: "page"` 的 CSP。

## Decisions & Architecture

### 1. 状态所有者与时序

```text
[Plugin Manifest: kind="mode" + kind="toolPolicy(whenMode)" + piExtensions + kind="ui"]
        │
        ▼ (install / enable / listContributions)
┌─────────────────────────────────────────────────────────────────────────┐
│ PiCode Host (SessionRegistry + NativePluginRuntimeAuthority)            │
│  - 唯一模式事实源: activePluginMode: { pluginId, modeId } | null          │
│  - 唯一互斥裁判: exclusive 插件模式 <-> 其他 exclusive 模式 / ui-design / Goal │
│  - 唯一安全门禁: NativePluginCapabilityHost (按 activePluginMode 动态生效)  │
│  - 唯一挂起裁判: ConversationProjector.activeReviewHolds                 │
└───────────┬───────────────────────────────┬─────────────────────────────┘
            │ V4 snapshot.config            │ pi.gui 隔离会话句柄
            │ .activePluginMode             │ - getActiveMode()
            │ + setPluginSessionMode        │ - onModeChange()
            │ + createSession.config        │ - requestModeChange()
            │   .activePluginMode           │ - beginReviewHold() / settleReviewHold()
            ▼                               ▼
  Desktop (continuous)             Pi AgentSession (同包 piExtension)
  Mobile Web (replayable)           - before_agent_start 注入约束
  Composer 动态模式菜单               - plan_submit / plan_progress 工具
  + renderer:"page" (@plannotator)  - gui.onCall("approve"|"requestChanges"|"dismiss")
```

**关键时序（新建会话预选 Plan 模式 → 提交计划 → 审查批准 → 自动实施）**：
1. 用户在新任务草稿页（`sessionId == null`）打开模式菜单：UI 从 `PluginGuiDirectoryStore.modes` 读取已启用模式列表，勾选 `picode-plan / plan`，仅写本地草稿 `draftConfig.activePluginMode = { pluginId, modeId }`。
2. 用户发送首条消息：UI 发 `createSession({ config: { ..., activePluginMode } })`。
3. Bootstrap 在 `applyRequestedSessionConfig` 中校验目标模式属于已启用插件且无冲突后，调用 `hosted.setPluginSessionMode(activePluginMode)`——**在首条用户消息入队执行之前**完成以下原子动作：
   - 更新 `hosted` 的 `activePluginMode`；
   - 同步刷新 `NativePluginCapabilityHost` 的活跃模式（立即启用 `whenMode: "plan"` 的只读 + `denyShell` + 禁止嵌套/子代理策略）；
   - 通过 `PluginGuiHub` 通知该会话内对应插件的 `pi.gui` `onModeChange(true, "plan")`；
   - 发出 V4 `config.activePluginMode` 增量同步给桌面与配对手机。
4. 首轮运行：插件 `before_agent_start` 检测到激活态，注入计划约束提示词；若模型尝试写文件、跑 shell 或调 `codemode`/`picode_subagent`，宿主 `permission-gate` + `NativePluginCapabilityHost` 直接拦截。
5. 模型调用 `plan_submit({ title, markdown, steps })`：
   - 插件保存计划到 `pi.appendEntry("picode-plan", ...)`；
   - 发布 `gui.publishState("plan-review", ...)` 与 `gui.publishState("plan-progress", ...)`；
   - 调用 `gui.beginReviewHold("plan-review", { modeId: "plan" })`（`projector` 保持当前 `turnHeader` 为 `running`）并调用 `gui.openSurface("plan-review")`。
6. 客户端（桌面右侧边栏 Tab 或手机全屏 Sheet）挂载 `plan-review` 隔离页面，通过 `guiBridge` 接收状态，在 `@plannotator/ui` `Viewer` 中渲染 Markdown 并支持划词/块级批注。
7. 用户点击：
   - **批准（Approve）**：页面通过 `guiCall("approve", { notes? })` → 插件结算 `settleReviewHold("plan-review")` → 调用 `await gui.requestModeChange(null)` 退出计划模式（宿主关闭只读 `toolPolicy` 并广播 `activePluginMode: null`）→ 插件调用 `pi.sendUserMessage(...)` 触发下一轮自动实施。
   - **提交修改意见（Request Changes）**：页面通过 `guiCall("requestChanges", { feedbackMarkdown, annotations })` → 插件结算 `settleReviewHold("plan-review")` → 保持计划模式激活 → 调用 `pi.sendUserMessage(...)` 触发修订计划。
   - **关闭审查（Dismiss）**：页面通过 `guiCall("dismiss", {})` → 仅调用 `settleReviewHold("plan-review")`，保持计划模式，不误判批准。
   - **点击全局 Stop / 退出计划模式 / 卸载插件**：宿主自动结算对应 `activeReviewHolds`，绝不留下永久卡住的 `running` 轮。

### 2. 协议与类型契约

#### 2.1 Plugin SDK (`kind: "mode"` & `kind: "toolPolicy"`)
- `PluginModeContribution`（`kind: "mode"`, `version: 1`）：
  ```ts
  export interface PluginModeContribution extends PluginContributionBase {
    kind: "mode";
    modeId: string;
    title: string;
    titleI18n?: Record<string, string>;
    description?: string;
    descriptionI18n?: Record<string, string>;
    icon?: string;
    exclusive: boolean;
    exclusiveGroup?: string; // 默认 exclusive=true 时为 "session-mode"
    slashCommand?: string;   // 可选快捷斜杠词（如 "plan"）
    promptSection?: string;  // 可选静态提示词段（现改为可选，允许由 piExtension 动态注入）
  }
  ```
  - 将 `"mode"` 加入 `PLUGIN_CONTRIBUTION_HOST_READY`。
- `PluginToolPolicyContribution`（`kind: "toolPolicy"`, `version: 1`）：
  ```ts
  export interface PluginToolPolicyContribution extends PluginContributionBase {
    kind: "toolPolicy";
    whenMode?: string;              // 仅当本插件的 modeId 激活时生效；省略则会话级常驻
    readOnly?: boolean;             // true 时仅放行只读内置工具 + tools 白名单工具，拒绝 write/edit/shell/跨服 MCP/嵌套入口
    tools: readonly string[];       // readOnly=false 时为受路径约束的写工具名单；readOnly=true 时为额外放行的本插件工具名（如 plan_submit）
    pathPatterns: readonly string[];
    denyShell: boolean;
  }
  ```
  - 校验规则：至少声明 `readOnly === true`、`denyShell === true` 或非空 `pathPatterns` 之一，确保策略严格“只收紧不放宽”。

#### 2.2 `nativePlugin/gui` 扩展 (`packages/shared/src/picode-protocol/native-plugin-gui.ts`)
- `listContributions` 响应 `status: "contributions"` 新增可选字段：
  ```ts
  modes?: ZCodeNativePluginModeDescriptor[];
  // 每项包含: pluginId, contributionId, modeId, title, titleI18n?, description?, descriptionI18n?, icon?, exclusive, exclusiveGroup?, slashCommand?
  ```
- 前端 `PluginGuiDirectoryStore` 同步存储并暴露 `modes: readonly PluginGuiModeDescriptor[]`（与 `contributions`、`toolLabels` 同一次查询返回，零额外请求）。

#### 2.3 V4 会话协议 (`packages/shared/src/picode-protocol-v4/`)
- `session-config.ts`：`sessionConfigStateSchema` 新增可选字段：
  ```ts
  activePluginMode: z.object({
    pluginId: z.string().min(1).max(256),
    modeId: z.string().min(1).max(64),
  }).nullable().optional(),
  ```
- `command.ts`：
  - 新增命令 `setPluginSessionMode`：`z.object({ mode: z.object({ pluginId: z.string().min(1).max(256), modeId: z.string().min(1).max(64) }).nullable() })`，加入 `COMMANDS_REQUIRING_BASE_REVISION`（CAS 保护）。
  - `createSession.config` 新增可选 `activePluginMode`。

#### 2.4 `PluginGuiSessionHandle` (`apps/picode-cli/packages/plugin-sdk/src/gui.ts`)
新增 5 个隔离到当前 `{ pluginId, workspaceKey, sessionId }` 的方法：
- `getActiveMode(): { pluginId: string; modeId: string } | null`
- `onModeChange(listener: (active: boolean, modeId: string | null) => void): () => void`（仅当 `pluginId` 为当前插件时 `active === true`，其他插件模式切换为 `false`，保护插件隔离）
- `requestModeChange(modeId: string | null): Promise<boolean>`（插件只能请求激活自身声明的 `modeId` 或传 `null` 仅当当前激活模式属于自己时退出，禁止插件关闭其他插件的模式）
- `beginReviewHold(holdId: string, options?: { modeId?: string }): void`
- `settleReviewHold(holdId: string): void`

### 3. 安全边界与子代理防逃逸
- `NativePluginCapabilityHost` 新增：
  - `setActiveMode(mode: { pluginId: string; modeId: string } | null)`：按 `whenMode` 实时过滤生效策略；
  - `readOnly` 判定：维护内置只读工具集合 `READ_ONLY_BUILTIN_TOOLS = new Set(["read", "ls", "find", "grep", "glob", "list_dir", "search_files", "web_fetch", "one_search", "source_check", "get_search_content"])`，非只读内置工具（如 `write`/`edit`/`bash`/`powershell`）和不在 `policy.tools` 白名单内的工具一律拒绝；
  - `NESTED_TOOL_ENTRIES` 补入 `"picode_subagent"`、`"subagent"`、`"agent"`；并在子代理创建（`host-capabilities.ts`）时若父会话有活跃 `NativePluginCapabilityHost`，同样透传 `wrapPermissionCheck`，形成双重防线。
- `@plannotator/ui` CSP 边界：
  - `picode-plan/ui/` 使用 Vite 打包为单目录静态资源（`index.html`、`assets/app.js`、`assets/app.css`），`index.html` 零内联脚本、零内联样式；
  - `AnnotationToolstrip` 强制传 `showHelpLink={false}`，`Viewer` 关闭 `htmlEmbeds` 并禁用 `/api/doc/exists` 网络路径探测；
  - 实施阶段第一时间用真实 `assertNativePluginPageCsp` + 浏览器实测确认无任何 CSP 违规（若 KaTeX/Mermaid 路径触发内联样式限制则禁用对应扩展渲染，确保严守 `style-src 'self'`，绝不放宽宿主 CSP）。

### 4. 主仓清理边界（M1 精准范围）
- **本任务（M1）清理**：
  - `V4ComposerModeControls.tsx`、`V4ComposerToolbar.tsx`、`ConversationComposer.tsx`、`SessionPane.tsx`、`composerDraftStore.ts`、`useDraftConfigControl.ts`、`newTaskDraft.ts`、`slashCommands.ts`：移除内置 Plan 开关、`plannotatorPlanAvailable`/`plannotatorPlanActive`/`ensurePlannotatorPlan`/`planEnabled` 草稿与 `/plannotator-plan-mode` 命令转换；改接通用 `activePluginMode` + 插件模式列表（支持通过插件声明的 `slashCommand: "plan"` 输入 `/plan [任务]` 激活对应插件模式）。
  - `ExtensionChrome.tsx`、`conversationStatusPanelModel.ts`：移除 `plannotator` / `plannotator-progress` 硬编码过滤。
  - `PlanDetailSidePane.tsx` 及引用：移除历史侧栏专用 Plan 面板（旧会话只读打开不崩溃）。
  - `projector.ts`：移除 `openPlanReviewTurnId` 对 `plannotator_submit_plan` 工具名的硬编码检测，改为通用 `activeReviewHolds`（M1 暂保留 `holdDesignReview` 给未迁出的 `ui-design`，M2 删除）。
  - `command-bridge.ts`：移除 `/plannotator-plan-mode` 字符串正则与 notice 抑制；保留通用互斥检查（任何激活的 `exclusive` 插件模式与未完成 Goal 互斥）。
  - `pi-plugins.ts` & `recommended-pi-plugins.ts`：移除 `isPlannotatorPiExtension` 硬编码识别及推荐位中的 `@plannotator/pi-extension`。
- **明确留待 M2 清理（不在 M1 误删）**：
  - `ui-design-mode.ts`、`plannotator-agent-tool.ts`、`plannotator-browser-redirect.ts`、`plannotatorGlimpseClose.ts`、`usePlannotatorGlimpseClose.ts`、`isAnnotationReviewNotice`/`isAnnotationReviewDone`——M2 迁移 `picode-ui-design` 时一并彻底清除。

## Risks / Trade-offs

- **风险 1**：`@plannotator/ui` 的 `Viewer` 在严苛 `style-src 'self'` 下若某内部路径输出 HTML `style=` 属性可能受影响。
  - **缓解**：M1 实施 `picode-plan` 前先做独立 Vite 构建 + 严苛 CSP 浏览器冒烟（Task 4.1）；若某可选子特性（如 Mermaid/KaTeX 内联样式）触碰 CSP，则配置禁用或使用受控静态样式替代，绝不放宽宿主 CSP。
- **风险 2**：插件在 busy turn 中间切换模式可能引发竞态。
  - **缓解**：所有模式切换（前端点击与插件 `requestModeChange`）统一进入宿主 `setPluginSessionMode` 串行边界（且带 V4 `baseRevision` CAS）；`toolPolicy` 即时生效且对下一工具调用原子可见。
- **风险 3**：旧会话里可能存在历史 `planEnabled` / `ExitPlanMode` / `EnterPlanMode` 数据。
  - **缓解**：V4 schema 保留可选兼容解析不抛错，UI 移除专用 `PlanDetailSidePane` 后旧工具行自然走通用 fallback 渲染，保证打开旧会话不崩溃。
