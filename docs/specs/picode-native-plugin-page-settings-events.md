# PiCode 原生插件隔离页设置事件协议（4.2）

## 产品接线契约

隔离文档通过首个有效 `ready { hostSettingsEvents: true }` 转移一个浏览器 `MessagePort` 给宿主。宿主在既有来源窗口、不透明 origin、令牌和实例检查后接管该端口。设置事件和对应 ACK 在这对端口上交换，沿用下文的帧形状。窗口消息继续承载页面尺寸及关闭。缺少有效端口时设置交付不可用，已有展示行为继续生效。端口在页面关闭、卸载、通道换代或设置租约关闭时释放。

同一 iframe 加载后续文档时释放原设置端口与租约。同一实例的后续 `ready` 不重新协商，重新订阅需要从应用导航打开一个新实例。

```text
隔离文档 ready + port → Renderer 验证来源及实例 → Host 开启订阅
Host 已提交快照或增量 → CLI 独立读取绑定复核 → 分配序号并出站
                       → Host 附件路由 → Renderer 当前端口 → 文档
文档 ACK → Renderer 当前端口 → Host 附件路由 → CLI 在途序号复核
```

CLI 是授权和队列所有者。它只为当前应用级页面实例、声明 `app.settings.read` 与 `app.settings.changed` 且获授权的贡献签发读取绑定。一个页面实例只开启一次设置租约，防止旧 ACK 释放新租约的槽位。每次开启、offer、ACK 与出站均复核同一绑定和展示实例。在 CLI 同步复核并放行响应时完成披露决策。Host 与 Renderer 在本地关闭或连接换代后丢弃迟到的帧。已跨过授权出站点的帧可能在传输途中，不能追回。设置撤权终止设置租约，已展示值由插件文档管理。

首帧来自 Host 已初始化的当前已提交快照，`changed` 包含四个公开键。Host 先登记监听再读取当前快照，若已交付更高修订，则丢弃迟到的旧快照。未初始化时等待后续已初始化提交。CLI 队列保留一帧在途和一份最新待发快照。桌面和配对 Web 均绑定各自附件。配对重连按现有页面生命周期重开实例再读取当前快照，旧实例的端口、队列和 ACK 不恢复。

## 目的与边界

隔离页 `app.page` 使用与设置区块和 runner 相同的 `app.settings.changed` 公开载荷。

协议仍为 `picode-native-plugin-page` v1，与 MCP Apps / JSON-RPC 无关。通道继续复用已有的每实例
`(channel token, instanceId)` 元组，以及既有的关闭 → 来源窗口 → 不透明 origin → 协议版本 → 令牌 → 实例
校验顺序。设置事件只在协商得到的端口上传输。

## 状态所有权

| 状态 | 所有者 | 职责 |
| --- | --- | --- |
| 已提交修订、公开偏好快照 | Host 设置服务 | 只消费传入的公开载荷，不读取设置 |
| `app.settings.read` 绑定与撤销 | CLI 授权 | 签发独立读取绑定，出站前同步复核 |
| 通道状态、能力协商结果 | `createNativePluginPageChannel` | 首个有效 ready 固定协商结果；关闭后拒绝一切迟到帧 |
| 出站序号、在途 ACK 槽、最新完整快照 | CLI 交付队列 | 只接受在途序号的 ACK |
| 当前文档端口与已写入端口的序号 | Renderer | 将已放行的帧写入当前端口，转发与该帧匹配的回执 |

`prepareHostSettingsEvent` 只根据帧形状与协商状态构造信封。授权判定发生在 CLI 放行响应时。

## 能力协商

`ready` 增加可选字段 `hostSettingsEvents?: true`：

- 缺省 = 旧页面，未协商该能力；旧帧的 `ready|resize|close` 接受语义保持不变。
- 只有精确 `true` 启用；字段存在但不是 `true`（`false`、`1`、`"true"`、`null` 等）按 `malformed` 拒绝，
  不改变通道状态，之后合法的 ready 仍可协商。
- 首个被通道接受的 ready 固定协商结果；重复 ready 不能升级、也不能降级已固定的结果。
- 未协商时既不能构造出站事件，也不接受入站 ACK。

## 出站帧

```ts
{
  protocol: "picode-native-plugin-page",
  version: 1,
  channel: string,
  instanceId: string,
  type: "hostSettingsEvent",
  sequence: number,
  payload: PluginHostPreferencesEvent,
}
```

- `sequence` 必须是正安全整数（`1..Number.MAX_SAFE_INTEGER`）；零、负数、小数、超出安全整数、字符串或
  `NaN`/`Infinity` 都返回 `null`。
- `payload` 必须通过 `@picode/shared` 的 `pluginHostPreferencesEventSchema`：契约版本、非负安全整数 revision、
  非空且无重复的公开变更键、四个公开键的完整快照。拒绝原始 `AppSettings`、初始化标记、身份、附件或任意
  额外字段。
- 只有通道状态为 `ready` 且已协商 `hostSettingsEvents === true` 时才返回帧；`pending`、旧页面、`closed`
  一律返回 `null`。
- 返回 `null` 表示“不构造、不发送、无副作用”，不是授权结果，也不能被调用方当作可忽略的诊断继续发送。

## 入站 ACK

```ts
{
  protocol: "picode-native-plugin-page",
  version: 1,
  channel: string,
  instanceId: string,
  type: "hostSettingsEventAck",
  sequence: number,
}
```

- 只允许上述六个字段。任何额外字段（`payload`、`values`、`pluginId`、`scopeKey`、`installGeneration` 等）
  都按 `malformed` 拒绝；ACK 不能声明既有信封以外的任何身份。
- `sequence` 必须是正安全整数。
- 只在已协商时接受；未协商（包括旧页面和仍在 `pending` 的通道）按新增的 `not-negotiated` 拒绝。
  已关闭通道仍按既有优先级返回 `channel-closed`；伪造来源、真实 origin、错误令牌/实例/协议继续走既有拒绝码。
- Renderer 只转发与已写入端口的帧匹配的 ACK。CLI 再核对唯一在途序号，匹配时释放槽位并尝试交付最新快照。

## 校验顺序与失败语义

沿用既有顺序，新判定只插在实例校验之后：

```text
closed → sender（event.source）→ 不透明 origin "null" → protocol/version
       → channel token → instanceId → type
       → ACK 协商判定 → 类型载荷（ready 特性 / ACK 严格字段与序号）
```

| 情况 | 结果 |
| --- | --- |
| `ready` 带非精确 `true` 的 `hostSettingsEvents` | `malformed`，状态不变 |
| 未协商时的 ACK | `not-negotiated` |
| 协商后 ACK 带额外字段或非法序号 | `malformed` |
| 未协商时请求构造出站帧 | 返回 `null`，不改变状态 |
| 非法序号或载荷 | 返回 `null`，不改变状态 |
| 关闭后任何帧（含 ACK） | `channel-closed`，优先于其它判定 |

## 帧组件边界

`NativePluginPageFrame` 在 `ready` 协商后接管端口。端口桥先登记 Host 事件监听，再申请实例租约，卸载时
同步停止转发。清理安排在下一次任务，使 React Strict Mode 同步重跑 effect 时可以继续使用同一端口和租约。

## 验收

红→绿测试集中在 `domain/channel.test.ts`：

- 协商：缺省旧页面、精确 `true`、首个 ready 固定、重复 ready 不升级/降级、畸形新特性被拒。
- 出站校验：正安全整数、共享 schema 的完整快照、非法 revision/键/快照/额外字段、pending/closed。
- 旧 peer：不带新字段的 `ready|resize|close` 保持原语义；出站返回 `null`，ACK 被 `not-negotiated` 拒绝。
- ACK：正常回执、额外字段、错误序号、未协商、伪造来源、已关闭、跨实例、错误令牌/协议/真实 origin。
- ACK 被接受后通道仍为 `ready`，不会被误关。

独立浏览器回归覆盖端口协商、重复 ready、两次交付与回执、关闭与旧页面。Host 和 CLI 路由测试覆盖
跨附件拒绝、初始读取与同时提交的顺序、撤权与迟到帧丢弃。
