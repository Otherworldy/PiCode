# @picode/plugin-sdk

PiCode 原生插件作者 SDK：清单贡献类型、原生 UI 契约目录、动作/能力/事件类型与纯校验器。
与宿主 `@picode/contracts` 共用同一份实现（`contracts` 从这里再导出），不依赖任何私有运行期包，
可在 PiCode 工作区之外独立安装使用。

## 安装（本地包）

```bash
npm pack                 # 在 apps/picode-cli/packages/plugin-sdk 下构建并打包
npm install /path/to/picode-plugin-sdk-0.1.0.tgz
```

尚未发布到任何 registry；`private: true` 防止误发布。

## 清单声明

原生 UI 写在 `.picode-plugin/plugin.json` 的 `contributions.entries` 里，`kind: "ui"`、`version: 1`。
顶层 `ui.surfaces` 仍是 MCP Apps 的面板声明，两条链路独立解析。

```json
{
  "contributions": {
    "schemaVersion": 1,
    "entries": [
      {
        "id": "status",
        "kind": "ui",
        "version": 1,
        "slot": "session.capsule.body",
        "scope": "session",
        "renderer": "native",
        "view": {
          "type": "list",
          "items": [
            { "type": "status", "label": "Ready" },
            { "type": "button", "title": "Refresh", "action": "refresh" }
          ]
        },
        "actions": [
          { "id": "refresh", "title": "Refresh", "access": "read", "requires": ["session.read"] }
        ],
        "capabilities": ["session.read"],
        "subscriptions": ["session.status.changed"]
      }
    ]
  }
}
```

包内隔离页面把 `renderer` 换成 `"page"` 并给出 `page.entry`（插件根内、只用 `/` 的相对 `.html`）。
两种渲染器共用同一份 `slot`/`scope`/`actions`/`capabilities`/`subscriptions`；
需要显式降级时再加 `fallback: { renderer, view | page }`，降级项走同一套校验。

有自有动作或订阅处理的贡献可选填 `runner: "src/worker.mjs"`。这是包内入口声明，
不能作为命令、URL 或任意主机文件路径使用。对入口的解析通过并不代表宿主已经接入 runner。

会话状态胶囊的入口和正文是两条贡献（同一插件的贡献 ID 唯一）：入口用 `bodyContributionId`
显式指向同一声明里的 `session.capsule.body` 贡献，不能用入口自己的 ID 当正文目标。
该字段只允许出现在 `session.capsule.entry`；目标未声明、跨插件或不是正文扩展点时
整条入口贡献被丢弃并记一条 `plugin_contribution_invalid` 错误诊断。

```json
{ "id": "capsule-entry", "kind": "ui", "version": 1, "slot": "session.capsule.entry",
  "scope": "session", "renderer": "native", "bodyContributionId": "capsule-body",
  "capabilities": ["session.panel.view"], "view": { "type": "text", "text": "Open" } }
```

胶囊展开后自动显示的独立区块是另一个扩展点 `session.capsule.section`：一条贡献就是一个
与 Git、智能体等内置区块并列的区块，不需要用户先选中入口，也不参与 `bodyContributionId`
绑定。该扩展点已发布但宿主尚未宣告可用，目录里仍报告 `supported: false`。

## 校验

```ts
import { validatePluginManifestContributions } from "@picode/plugin-sdk";

const { contributions, issues } = validatePluginManifestContributions(manifest);
```

宿主 `picode plugins validate` 调用的就是同一个纯校验器。

## 版本与可用性

- `PLUGIN_UI_CONTRACT_VERSION` / `PLUGIN_UI_KIND_VERSION`：当前为 `1`。
- `PLUGIN_UI_CATALOG`：机器可读目录，逐项区分 `contractVersion`（契约已定义）与
  `supported`（宿主已实现并挂载）。`supported: true` 只给真实装配的 ID（如 workspace 读与待办完成、
  `projects.read`、`projects.changed`、`session.list`、`session.panel.view` / `session.panel.run` 等）；未接入的 ID
  与全部组件位置仍为 `false`，不把「已导出的常量」说成「已可用」。
- 清单版本高于宿主时只接受通过同一套校验的显式 `fallback`；没有可用降级项时宿主返回
  `unsupported` 诊断，不猜一个界面。
- 已发布 ID 的不兼容语义换新 ID 追加，不改旧 ID 的含义。

## 非目标

领域 DTO、授权流程、安装审查界面与运行时执行端口仍由宿主实现；
本 SDK 只通过目录如实报告哪些 ID 已装配，不把未挂载的 ID 说成可用，也不包含任何文件/网络 IO。