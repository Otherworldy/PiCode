# 实施验证

## 1.1 兼容基线

- 基线：`604eddcc`，工作树含独立的 UI/E2E 修改；未还原这些文件。当前终端 Node v24.15.0（`mise.toml` 固定 v24.14.0，本机未找到 mise 命令）。
- `node scripts/check-workspace-freshness.mjs` 新鲜；`pnpm architecture:check --changed`：0 violations / 0 new。已读取 shared、picode-cli、native-plugin-gui、native-plugin-page 受控上下文。
- `pnpm exec tsx --test apps/picode-cli/packages/plugin-sdk/src/contributions/parse.test.ts apps/picode-cli/packages/pi-host/src/native-plugin-tool-process.test.ts`：41/41。包括旧版清单无需交互页和真实 JSONL 子进程。
- `pnpm exec vitest run packages/shared/src/picode-protocol/native-plugin-interaction-compat.test.ts packages/shared/src/picode-protocol/native-plugin-gui.test.ts`：8/8。覆盖标量表单空值、取消回执和版本化人工决定，不将这些路径改作图片回答。
- `pnpm typecheck` 退出 0；`pnpm lint` 退出 0（93 warnings，0 errors）。这不是新交互的端到端验收。

## 1.2 契约与 1.3 的不可用路径

- `toolInteraction` v1 的同包表面、互斥工具来源、字段/选项唯一性、按题收集、草稿和正式引用的隔离、只图回答、文字/显式有序结果均由同一 SDK 校验器判定。CLI contracts 再导出，shared 和 V4 共用其 schema；未向旧的问卷或普通确认协议加字段。
- 安装审查分列页面的回答和图片能力，目前两项均不可用。未把新贡献加入旧 kind 授权或宿主可执行工具；普通插件目录不枚举答题页，普通打开端口按 ID 直接打开也不签发实例。安装包测试在 desktop/mobile 两个已绑定附件上检查这三条路径，不是实体设备验收。
- 合并验证：7 个 Node 测试文件 **85/85**；5 个 Vitest 测试文件 **19/19**（含已有页面桥和旧问卷回归）。SDK/CLI contracts 构建、bootstrap 包类型检查、根 `pnpm typecheck`、架构检查（0 新违规）、`openspec validate add-call-scoped-plugin-interactions --strict` 均通过。根 `pnpm lint`：93 warnings、0 errors。另跑 SDK 包的默认 lint 脚本因根 ignore 排除了整个 CLI 而以“0 files”退出 1；对新增契约、测试与清单解析的 5 个 SDK 文件显式执行 `oxlint --no-ignore --deny-warnings`（独立空配置）通过。
- 此阶段尚无可写的活动调用/提交端口，不将能力目录、形状合法的引用或上述测试当作上传、模型图片送达、断线恢复或桌面/实体手机验收。

## 2.1 调用等待；5.3 默认问卷

- 同包已注册的工具未获/失去答题授权，仍可执行原有非交互功能。Pi Host 只在真实工具执行链上暴露 `getToolInteraction(ctx)`；独立回调或执行完毕后不能用保存的句柄。授权、安装与会话失效不会转投其他目标。专用原生入口尚未注册，普通 `ask/status` 保持原授权。
- 扩展原会话的待答投影；并发调用即使工具名与模型调用 ID 相同也不共用请求。普通确认、完全访问、别的工作区及错误字段不能代答。Host 的内存审阅凭据绑定冻结答案及当前挂载实例；测试注入受控呈现端口，用真实 Pi 会话、本地测试 provider 和同包扩展验证：不发问、拒绝、无呈现端点、接纳写入分支 JSONL、撤权后继续执行原工具。这里还不是生产页面提交或重连回执验收。
- 默认问卷题干、说明、单选预览和历史已保存的详情都使用受限 Markdown；标签和用户自由文本保持原值。Electron 渲染组件夹具覆盖 1024×740 与 375×640 两种视口、明暗主题、列表/宽表格/围栏代码、键盘和字面回执；未加载外部图片。窄屏夹具不是实体手机。
- 验证：定向 Node **95/95**，定向 Vitest **22/22**（使用 UI 的 alias 配置）。`pnpm --filter @picode/ui test:e2e:question-markdown`、Pi Host 构建、bootstrap 类型检查、根 `pnpm typecheck`、架构检查及 OpenSpec 严格校验通过。根 Lint 93 warnings、0 errors。

### 阶段性探测：模型传输的已知限制（接线前）

对当前安装的 `@earendil-works/pi-ai@1.7.0` 两条实际编码函数做离线核验；原始 `toolResult(callA)` 的内容是 `[字段 A, PNG, 字段 B, PNG]`。Responses 生成同一 `function_call_output(callA)`，但内容变成 `[A+B, 图, 图]`；Chat Completions 生成文本 `tool(callA)`，再将图片置于单独的 `user` 项。这不是用户新发的 Pi 消息，但线上编码不能据此宣称“原工具输出按序交付”。两者均未联系在线模型，未更改 SDK 或适配器。仅凭模型 `input` 含 `image` 不足以开放本能力。

## 最终验收（2026-12-09）

18/19 项勾选。唯一未完成的是 6.2 中的实体手机相册验收；该项的其他场景已通过。以下为最终构建结果，前文为分阶段记录。

| 运行环境 | 实测结果 |
| --- | --- |
| Windows Electron 桌面 | 通过。在第二个回答字段用系统剪贴板粘贴超过 64 KiB 的截图，切回文字字段后预览仍在。提交后核对实际 HTTP 请求：只有原工具调用的一个结果，字段标签在图片前，解码后的像素与原图一致。 |
| 配对 Web（窄屏浏览器，非实体手机） | 通过。使用文件选择器选择两张图、移除第一张，不填文字即提交。原工具结果只含保留的图片。夹具丢弃首次确认回执、重发相同命令，Host 依次返回 `accepted`、`duplicate`，没有第二次交付。 |
| 两端与重启 | 通过。两端抢答只接纳一个；手机视口断线后桌面先答，重新连接不带回未提交的草稿。取消被记录为取消；核对时撤权，原工具失败且不写已答卡。关闭新插件、重启 Host 后历史保持只读；删除夹具的一份历史资产只使该图显示不可用，不重新打开答题页或请求模型。未迁移的 `ask v2` 在关闭新插件前后均能完成。 |
| 实体手机 | **未执行。** 本机 `adb devices` 无设备，亦未取得独立手机浏览器的结果。补验时用手机配对此 Host，从系统相册选图，只图作答，核对桌面历史与同一工具调用的图片。不能用窄屏截图替代这一步。 |

- **调用与恢复**：专用入口在授权和安装复核前不启动；同包 Pi 工具可继续非交互工作，不能借答题授权绕过只读策略。生命周期测试在持久化边界分别停止：确认前不恢复待答，确认后、交付前只恢复“已答，交付未确认”。写回执失败不唤醒工具；接纳后丢图、撤权或路线失效不返回部分成功。保存本地草稿只保留文字与可重选的 File，不跨实例恢复票据或旧图片引用。
- **运行范围**：图片仅在经实测的内置 Pi AI 1.7.0 `anthropic-messages` 视觉路线开放；未改第三方 SDK。模型不支持或路线不明时仍可明确选择文字作答，不自动切换模型或补发新消息。
- **检查**：14 个定向 Node 测试文件 **118/118**，另跑 Pi Host 会话回归 **71/71**（含只读模式）。UI Vitest **19/19**、共享协议 Vitest **10/10**；真实 Electron 默认问卷 Markdown 回归通过。根 `pnpm typecheck`、Pi Host 类型检查、CLI 构建、Desktop 及配对 Web 生产构建均通过。`pnpm lint` 为 **93 warnings、0 errors**；`pnpm architecture:check --changed` 为 **0 violations**；本变更的 OpenSpec 严格校验通过。
- **复现与证据**：构建后运行 `pnpm exec tsx packages/desktop/scripts/native-plugin-context-e2e.mjs --field-evidence --diagnose`。这一轮输出在 `D:/tmp/ti-extended-e2e.log`；`D:/tmp/picode-context-e2e-HMw68P/` 中的 `desktop-review.png`、`paired-review.png`、`cold-review.png` 分别对应桌面核对、配对端核对与重启冷读。上述路径仅是本机临时取证，不是仓库依赖。

## 双端真实链路与分片隔离

- 打包安装独立的 field-evidence ZIP。构建后的 Windows Electron 中，工具先经普通执行许可，再打开调用级表面。第二个字段粘贴 >64 KiB 的真实剪贴板图；配对 Web 在窄屏通过浏览器文件选择器选两图、移除第一张，仅以第二张图作答。受控本地 Anthropic 兼容端点的**实际 HTTP 请求**各只有一个对应原工具调用的结果；检查题文位置和解码后的逐像素数据，不把文件名或图注当作证据。未调用付费模型。
- 同一夹具验证两端抢答、断线后桌面先答、未迁移的 ask v2、重启后只读图卡且模型请求计数未增加。第一轮证据：`D:/tmp/ti-e2e8.log`，截图在 `D:/tmp/picode-context-e2e-3pA52S`。桌面剪贴板已实测；配对 Web 是真实协议与浏览器、不是实体手机。无连接的 adb 设备；实体手机系统相册未验。
- Pi AI 1.7.0 内置 anthropic-messages 通过原工具图文排序与开关缩放像素测试，未给另外两条编码路线或自定义编码器开放图片。能力发现覆盖两端会话页面、旧 Host、错误版本、普通页面及错误作用域。安装并不替代运行时核验。
- 受管上传按实际调用合并计算未完成分片与已暂存图片的张数和字节数。两项 bootstrap 测试用受控时钟、真实分片和解码验证竞争端/字段隔离、撤图权、失败/取消和到期归还额度（`ti-quota-check.log`）。真实 SDK MessageChannel 和页面草稿等 11 项通过（`ti-bridge-new.log`）：两个页面不会串写，脚本确认无效，冻稿及释放后拒绝写入。
