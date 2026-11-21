# PiCode 原生插件能力

PiCode 原生插件通过 **PiCode Host API** 使用宿主能力，不依赖 Pi SDK 或 MCP。`mcpServers` 可以和原生能力出现在同一个插件里，但只声明普通 MCP 工具、资源或 MCP Apps。宿主不会通过 MCP 调用、握手或回退到原生能力。

## 清单

在 `.picode-plugin/plugin.json` 中声明 `contributions`：

```json
{
  "name": "example-status",
  "version": "1.0.0",
  "contributions": {
    "schemaVersion": 1,
    "entries": [
      {
        "id": "report-progress",
        "kind": "status",
        "version": 2,
        "entry": "src/status.mjs",
        "tool": {
          "name": "report_progress",
          "description": "Report progress on the current operation",
          "inputSchema": { "type": "object", "properties": {} }
        }
      }
    ]
  }
}
```

- `ask` v2 和 `status` v2 共用同一套可执行贡献契约。工具名称、描述和参数由清单声明；入口为插件根内的相对 `.mjs`，不得写 `server`。
- `skill` 和 `toolPolicy` 是声明式能力，由 Host 加载或求值，不需要运行插件代码。
- 旧 `ask`/`status` v1 和 `backgroundWork` v1 不再通过 MCP 执行。迁移时应把原生调用移到 `.mjs` Host API 入口；普通 MCP 声明可以保留。未实现的 `backgroundWork`、`turnSignal`、`review` 等不提供占位能力。

## 执行协议

工具调用通过独立子进程的 stdin/stdout 交换一行一个 JSON 对象。入口导出 `main()`，并在本次调用结束后才完成；普通 Node 直接启动入口时，应执行同一个 `main()`。stdout 只能写协议帧，诊断写 stderr。

| 方向 | 消息 |
| --- | --- |
| Host → 插件 | `{ "type": "invoke", "version": 1, "args": {} }` |
| `ask` → Host | `{ "type": "ask", "questions": [...] }`，每次调用最多一次 |
| Host → `ask` | `{ "type": "answer", "result": { "answers": ... } }`，取消时 `result` 为 `{ "cancelled": true }` |
| `status` → Host | `{ "type": "status", "key": "step", "text": "Checking" }` |
| `status` → Host | `{ "type": "progress", "id": "items", "label": "Checking", "current": 1, "total": 3 }` |
| 插件 → Host | `{ "type": "result", "text": "Done" }` 或 `{ "type": "error", "message": "Failed" }` |

问卷等待用户期间不受工具阶段超时限制。状态和进度按调用隔离，由 Host 限流并在调用结束、撤销或会话结束时清理。插件只能发送其贡献 `kind` 对应的能力帧。

## 安装与授权

安装、启用和授权分别操作。在插件详情中审阅并授权原生能力，再重载会话。能力绑定到经核验的安装摘要，内容变化需要重新确认；权限被撤销后旧调用不能继续。授权不是 OS 沙箱。只有实现原生工具适配的 Agent 才能提供对应工具，不支持时不回退 MCP。

实现与验收规则见 [Host API 规范](specs/picode-native-plugin-host-api.md)。
