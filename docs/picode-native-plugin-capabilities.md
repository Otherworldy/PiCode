# PiCode 原生插件能力（作者说明）

PiCode 插件可以只写清单和 MCP 服务，就接入宿主的问卷、状态、后台工作、模型目录、会话模式与工具限制。不需要 Pi `ExtensionAPI`，也不需要宿主进程内加载代码。

行为契约、状态所有者与失败语义见 [`docs/specs/picode-native-plugin-capabilities.md`](specs/picode-native-plugin-capabilities.md)。

## 清单

在插件包根目录的 `.picode-plugin/plugin.json` 中添加 `contributions`。仅当这个文件不存在时，PiCode 才读取兼容路径 `.zcode-plugin/plugin.json`。两份同时存在时，只使用 `.picode-plugin/plugin.json`，不合并字段。主清单无效时，宿主报告错误。

```json
{
  "name": "my-plugin",
  "version": "1.0.0",
  "mcpServers": { "app": { "command": "node", "args": ["server.mjs"] } },
  "contributions": {
    "schemaVersion": 1,
    "entries": [
      { "id": "ask", "kind": "ask", "version": 1, "server": "app" },
      { "id": "status", "kind": "status", "version": 1, "server": "app" },
      { "id": "jobs", "kind": "backgroundWork", "version": 1, "server": "app" },
      {
        "id": "models",
        "kind": "modelCatalog",
        "version": 1,
        "providerName": "acme",
        "server": "app"
      },
      {
        "id": "guard",
        "kind": "toolPolicy",
        "version": 1,
        "tools": ["write", "edit"],
        "pathPatterns": ["designs/*.html"],
        "denyShell": true
      },
      {
        "id": "mode",
        "kind": "mode",
        "version": 1,
        "modeId": "design",
        "title": "Design",
        "exclusive": true,
        "promptSection": "只产出 designs/ 下的自包含 HTML。"
      },
      { "id": "signals", "kind": "turnSignal", "version": 1, "maxContinuations": 1 },
      {
        "id": "checklist",
        "kind": "command",
        "version": 1,
        "title": "清单",
        "prompt": "按清单逐条确认。"
      }
    ]
  }
}
```

| `kind`               | 宿主版本 | 说明                                                          |
| -------------------- | -------- | ------------------------------------------------------------- |
| `command` / `prompt` | 1        | 命令与提示模板。宿主尚未兑现：状态显示为不支持。              |
| `skill`              | 1        | 相对插件根目录的技能根；授权且摘要一致时加入会话技能路径。    |
| `ask`                | 1        | 原生问卷/确认，走宿主的待答交互，可跨端继续。                 |
| `status`             | 1        | 命名空间内的状态与有限进度。                                  |
| `mode`               | 1        | 会话模式；宿主尚未兑现（状态为不支持）。                      |
| `toolPolicy`         | 1        | 只收紧：工具名单 + 规范路径白名单 + 禁 Shell。                |
| `turnSignal`         | 1        | 续跑预算，`maxContinuations` 0–3。                            |
| `backgroundWork`     | 1        | 后台工作项；`stop` 走同一连接。列表/日志/唤醒尚未接宿主投影。 |
| `review`             | 1        | 审查交接。宿主端口尚未接线，状态为不支持。                    |
| `modelCatalog`       | 1        | 模型目录候选。宿主目录写入端口尚未接线，状态为不支持。        |

校验失败逐条降级：`schemaVersion` 不认识整体拒绝；`version` 高于宿主时按 `required` 记 error 或 warning 并跳过；`id` 重复、`server` 未在 `mcpServers` 声明都会丢弃该条，其它条目照常生效。

## 授权

- 设置页安装时会先列出包及其依赖请求的宿主能力。用户可选择「安装并授权」或「仅安装」，也可在已安装插件的详情随时撤销授权。
- 可申请授权的来源包括宿主校验过 SHA-256 的发布 ZIP、官方内置插件，以及通过「从本地安装」导入的 ZIP 或目录快照。摘要用于核对内容完整性。
- 授权绑定安装树摘要。升级、降级、重装或目录被改后状态变 `stale_digest`，需要重新确认。
- 撤销在会话内立即生效：新请求得到 `plugin_capability_revoked`（`error.data.code` 同值），已提出的待答项随之下线；连接重连后仍回答 revoked，不退化成 `Method not found`。
- 授权不是沙箱：MCP 服务仍以你的用户身份运行。

## 同一条连接上的扩展方法

宿主复用 Pi 已经建立的那条 MCP 连接，不另起服务。方法前缀固定 `picode/`：

- 宿主 → 插件：`picode/handshake`、`picode/modelCatalog/refresh`、`picode/backgroundWork/stop`。
- 插件 → 宿主（请求）：`picode/ask`、`picode/review/open`、`picode/continue`、`picode/backgroundWork/upsert`、`picode/backgroundWork/remove`。
- 插件 → 宿主（通知）：`picode/status`、`picode/progress`、`picode/backgroundWork/changed`、`picode/result`。

`handshake` 里带宿主推导的 `pluginId`、`sessionId`、`workspaceIdentity`、`epoch` 与已授予能力。插件传回的 id 不作为身份凭据。其它 MCP 方法（工具、资源、订阅、OAuth）行为不变。

`handshake` 应答必须包含 `version: 1` 和字符串数组 `capabilities`；缺字段、格式错误或版本不等于 1 时不启用动态能力。宿主只启用双方都支持的能力交集；宿主主动请求模型目录刷新或后台工作停止也必须通过本代握手协商，否则不发出请求。未授予的能力回答 `plugin_capability_not_granted`。

限制：状态 64 条、进度 32 条、事件每秒 20 条、后台工作 64 个；超限丢弃，不无界投影。

连接名是 `plugin_<name>_<server>_<哈希>`：Pi 的 `registerMcpServer` 只接受 `[A-Za-z0-9_-]`，带冒号的旧格式在 SDK 注册层直接被拒。连接名不含来源，所以同名插件只有一个能拿到这条连接，而且归属（`pluginId`）随连接固定，跨重连保留；后续装配与它不一致时不装配。

## 样包

`apps/picode-cli/packages/pi-host/test/fixtures/native-capabilities/` 是可运行样本：清单 + stdio MCP 服务，覆盖问答、状态、模型目录、后台工作停止与工具门禁。集成测试用真实子进程与 Pi 自己的 MCP 客户端验证同一条连接，不启动第二个服务。

## 现状

- 已验收（单测/样包）：清单校验、安装树摘要、授权与撤销、能力路由、工具门禁、问答/状态/进度接线、Pi 会话的页面读写与工具调用通道。
- 未验证：真实发布件在 Desktop 的端到端、跨端问答、审查交接与模型目录写入、非 Windows 平台。
