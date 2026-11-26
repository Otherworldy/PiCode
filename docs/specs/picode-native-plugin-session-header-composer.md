# 会话页头与输入工具栏的原生插件扩展点

> **已替代（历史切片记录）**：旧 `nativePlugin/panel` 挂载路径已由统一 `nativePlugin/gui` 下的 `session.header`（`PluginSectionHost`）与 `session.composer.toolbar`（`PluginActionItems`）取代。最新开发指南见 [PiCode 原生插件开发指南](../picode-native-plugin-capabilities.md)。

本规范覆盖 OpenSpec `add-native-plugin-platform` 2.1 的页头／工具条切片：`session.header`（会话页头顶部的插件条）与 `session.composer.toolbar`（composer 工具条的插件入口）在共享 UI 中的挂载、呈现、动作投影与生命周期。共享 UI 只做投影与呈现，会话、授权、安装代次与执行实例仍由既有 Host 端口拥有；本切片不新增读取路径、不新增授权来源，也不扩大 `session.panel.view` 的语义。

## 挂载点

- 页头：`packages/ui/src/v4/SessionPane.tsx` 的 pane chrome（`ConversationHeader`，本身不占布局高度）之后、会话滚动容器之前，`NativePluginSessionHeaderItems` 作为一条独立插件条。没有贡献时整条不渲染（`empty:hidden`），pane 高度与既有区块不变。
- 输入工具栏：`packages/ui/src/v4/ConversationComposer.tsx` 的 `leadingActionsNode` 内、模式选择与后台任务入口之后，`NativePluginComposerToolbarItems` 作为工具条的插件入口组。入口位于 `data-composer-leading-content` 行内，与既有按钮同高；没有贡献时该组不渲染。
- 两处都只在会话视图（`sessionId` 非空、非草稿态）里挂载；目标由 `workspacePath`、`workspaceIdentity`、`remoteSessionId` 与活会话 ID 给出，与胶囊、侧栏面板共用同一份端口路由。

## 呈现与开合

- 每个扩展点贡献渲染一个紧凑入口（图标 + 可截断标题 + 无障碍名称给出插件来源），顺序按插件 ID、再按贡献 ID 稳定排序，与装配顺序和清单声明顺序无关。
- 入口是受控 Popover 的触发器：点击／键盘激活即打开该贡献的浮层，浮层内渲染 `NativePluginPanelContent`（与侧栏面板、胶囊正文同一个渲染器与同一份快照语义）。同一挂载点同时最多打开一个浮层；切换入口先关闭上一个，浮层内容的卸载即交还该实例的 runner 句柄。
- 浮层宽度取 `min(22rem, 100vw - 1.5rem)`、高度上限 60vh，内容区沿用 `NativePluginPanelContent` 的既有内部滚动。窄屏与配对手机走同一份共享实现：入口标题截断并限宽，浮层由既有 portal 承载，不改变输入行与页头的高度，也不引入第二套布局分支。
- 开合、焦点与选中属于各客户端：不跨端同步，也不写回宿主；换会话、换工作区、端口换代或 runtime 换代都卸载浮层并丢弃迟到的打开回执（既有 hook 语义）。

## 生命周期与所有者

```text
页头 / 输入工具栏（本端）── 选中贡献（客户端状态：openId）──┐
                                                     └─ 打开：一次有界快照（list 一次 + open 一次）
受信端口（既有会话面板入口）→ CLI 活会话作用域 → 已装配代次的贡献
入口列表 ← 有界列举（只取 host 回报为该 slot 的项）   浮层正文 ← 有界声明树 + 本次快照的 runner 授权子集
```

- 列举与打开复用 `useNativePluginPanelList` / `useNativePluginPanelSnapshot` 与 `requestNativePluginSessionPanel`：同一受信端口、同一附件与连接代次、同一安装代次、同一迟到结果丢弃与 runtime 换代规则。不新增缓存，也不把列举结果复用给另一个挂载点。
- 请求只在入口已挂载时发生：列举在挂载时一次，打开只在真实手势展开时一次；关闭浮层不发 `close` 之外的写入，不重试、不重放。
- 动作只来自本次快照的 runner 授权子集（`selectNativePluginPanelAllowedActions`）；静态贡献保留文案但全部禁用。`session.header` / `session.composer.toolbar` 不派生会话读取、会话输入或任何动作权限。

## 未装配边界（fail closed）

- 扩展点只认 Host 回报：`NativePluginSessionMountRef.slot` 来自列举回执，缺失或与本挂载点不符的项一律不投影；侧栏 `session.panel` 贡献不会被错挂进页头或工具条。
- 客户端还要求目录把该扩展点标为已装配（`getPluginUiSlot(slot).supported`）。目录关闭时，两处挂载点都不列举、不渲染，也不发请求。
- 草稿态（`sessionId === null`）、没有宿主服务上下文（静态渲染、Web 无宿主能力）不挂载。
- 远端连接与远端身份沿用既有作用域判定：端口对远端返回 `unsupported-scope`，hook 因此在本地作用域之外不发请求；界面不复制第二套 local/remote 规则。

## 协议选择器

- 共享协议（`packages/shared/src/picode-protocol/native-plugin-panel.ts`）的 `list`／`open` 白名单新增 `session.header` 与 `session.composer.toolbar`；缺省仍是 `session.panel`（旧调用方语义不变）。
- `invoke`／`close` 仍只认打开时签发的实例，没有 slot 字段，因此不能改投其它扩展点。
- 附件、工作区、活会话租约、安装代次与 `session.panel.view` / `session.panel.run` 的裁决不随选择器放宽；Host 用请求的 slot 取代固定 `session.panel` 并在回执逐项回报解析后的 slot。
- 清单校验不因这两个扩展点放宽：`bodyContributionId` 仍只允许出现在 `session.capsule.entry`；声明 `session.header` / `session.composer.toolbar` 的贡献必须是 `scope: "session"`、`renderer: "native"`，并且仍需 `session.panel.view` 才会被 Host 列举或打开。

## 可用性

两个扩展点已在公开目录标为可用（`supported: true`）。Windows Electron 和配对 Web 均用实际安装的无 MCP ZIP 验证了入口、浮层动作、撤权和重连。实测步骤见 [会话面板验收记录](../../openspec/changes/add-native-plugin-platform/session-panel-acceptance.md)。

## 验收

- `packages/ui/src/native-plugin-panel/domain/sessionSlot.test.ts`：只投影 Host 回报为该扩展点的贡献；无 `slot`、`session.panel` 或另一扩展点时不投影；确定性排序与去重；目录未宣告时 `isNativePluginSessionMountSupported` 为 false；测试构建内切换 `supported` 后仍只接受这两个扩展点。
- `packages/ui/src/native-plugin-panel/components/NativePluginSessionSlotEntryList.test.tsx`：每个贡献一个入口、标题可截断而来源可见、空列表不渲染、无障碍名称同时给出插件与标题、浮层关闭时不渲染正文、打开时只渲染被选中贡献的正文。
- `packages/ui/src/native-plugin-panel/components/NativePluginSessionSlotItems.test.tsx`：草稿态与无服务上下文都不挂载；目录未宣告时不列举、不发请求；两个挂载点分别以 `session.header` / `session.composer.toolbar` 列举；展开时按同一 slot 与贡献 ID 打开快照。
- `packages/shared/src/picode-protocol/native-plugin-panel.test.ts`：新扩展点进入 `list` / `open` 白名单；未发布扩展点仍被拒绝；`invoke` / `close` 不接受 slot；回执逐项回报 slot。
- `apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-panel.test.ts`：按 `session.header` / `session.composer.toolbar` 列举与打开，跨扩展点打开被拒，缺省仍裁决 `session.panel`，同一份 `session.panel.view` 撤销后两处都失效。
