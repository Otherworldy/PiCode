# 原生 runner 宿主设置事件帧

OpenSpec `add-native-plugin-platform` task 4.2 的 runner 传输契约。当前已有帧协议、运行时发送租约与实子进程测试；尚未接入产品设置所有者的事件来源，能力可用性不变。

既有 runner v1 协议（`apps/picode-cli/packages/plugin-sdk/src/native-ui/runner-wire.ts`）已经有 Host→runner 的 `call`/`cancel`/`subscribe`/`unsubscribe`/`hostReadResult`/`shutdown` 与 runner→Host 的 `ready`/`result`/`error`/`hostRead`/`event`。设置事件不复用这些帧：

- `event` 是 runner→Host 方向、`id` 是订阅帧 id、`payload` 语义由插件定义，方向与所有权都不对；
- 新开一对帧，Host 拿订阅 id 与序号，插件只回执，不改既有帧的字段集合。

## 握手：`ready` 追加可选字段

```text
runner → Host  ready {type:"ready", version:1, hostSettingsEvents?: true}
```

- 协议版本仍是 `1`：这是追加字段，不是新版本。既有帧的字段白名单与校验结论逐字节不变。
- 缺席 = 旧 peer。Host **不得**向没有通告 `hostSettingsEvents: true` 的 runner 发送 `hostSettingsEvent`。旧 runner 不认识该字段，因此旧宿主与旧 runner 的组合仍只跑旧帧。
- 只接受字面量 `true`。`false`、`1`、`"true"`、`null` 一律按协议错误拒绝：不支持就不写该字段，不用假值表达第二种语义。
- 通告只表示「该 runner 能解析这对帧」，不表示设置读取授权、不表示任何能力可用。

## Host → runner：`hostSettingsEvent`

```text
Host → runner  hostSettingsEvent {type, version:1, id, sequence, payload}
```

- **固定事件含义**：该帧只表示 `app.settings.changed`。不设 `event` 选择字段，也不用它承载其他宿主事件；将来需要别的宿主事件时另开帧类型，避免一个字段悄悄扩大成事件总线。
- `id` 是 **Host 订阅 id**（Host 生成，形如 `event:1`），与既有帧 id 同一字符集 `^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$`。runner 只能回填，不能自报或改写。
- `sequence` 是本租约内已发送帧的连续正安全整数，仅用于 ACK 配对。`payload.revision` 才是设置修订号，跳跃说明中间修订未交付；最新完整快照用于收敛，不重放或补写。
- `payload` 在**帧层完全不解释**：只要求字段存在且可 JSON 编码（`JSON.stringify` 不抛错、不返回 `undefined`）。因此 `undefined`、函数、`BigInt`、循环引用都被拒绝；`null` 与标量本身不构成帧层错误。
- 语义唯一来源是 `@picode/shared` 的 `pluginHostPreferencesEventSchema`，Host 发送前解析。作者侧帧解析器只校验信封；插件应在消费前按公开载荷契约校验，没有有效快照就不应用。
- 收到该帧不产生新权限：读取仍需 `app.settings.read` 有效，事件只是既有授权下的通知。

## runner → Host：`hostSettingsEventAck`

```text
runner → Host  hostSettingsEventAck {type, version:1, id, sequence}
```

- **精确配对**：`(id, sequence)` 必须与 Host 发出的那一帧完全相同。没有 payload，没有插件 id、作用域、附件、`applied` 之类的自报字段，也不表达「已应用」「已持久化」以外的任何声明。
- **精确字段集合**：`type`/`version`/`id`/`sequence` 之外出现任何键（含 `payload`）都按协议错误拒绝；每个必填字段用 `Object.hasOwn` 判定，原型链上的同名属性不算提供字段。
- `id` 与 `sequence` 的校验规则与 Host 方向一致（同一字符集、正安全整数）。
- 不匹配当前在途帧的 ACK 不释放队列槽位，不触发重投。

## 解析入口的边界

- 宿主方向的 `hostSettingsEvent` 并入既有 `parsePluginUiRunnerHostFrame`：插件代码用同一个入口就能拿到设置事件，不需要第二个解析器，也不需要先判断版本。
- runner 方向的 `hostSettingsEventAck` 由独立导出 `parsePluginUiRunnerHostSettingsEventAckFrame` 校验。`pi-host` 在进程分派处辨别新帧，先要求已握手，再交付给当前租约；其余帧仍由 `parsePluginUiRunnerChildFrame` 分派。

## 保持不变的既有语义

- 既有全部帧（`call`/`cancel`/`subscribe`/`unsubscribe`/`hostReadResult`/`shutdown`，`ready`/`result`/`error`/`hostRead`/`event`）的类型、字段白名单、校验结论与输出字节完全不变；`ready` 在不带新字段时输出与今天逐字段相同。
- 既有 `PLUGIN_UI_RUNNER_LIMITS` 不变；设置事件另有每 runner 一租约、每租约一在途及一最新待发快照的上限。
- 能力目录、清单贡献、授权集合、`@picode/shared` 的公开键与 schema 都不变：不因为帧存在就把 `app.settings.read`/`app.settings.write` 标成可用，也不新增能力 ID。

## 运行时范围

租约、撤权、背压与重连规则见 [插件事件交付边界](host-shared-preferences.md#插件事件交付边界42)。当前测试以注入的设置事件作为来源，尚未装配实际 Host 所有者与 Desktop、配对 Web 链路；不宣告为产品可用。

## 验收（本切片可执行）

- `ready` 不带字段时解析结果与今天逐字段相同；带 `hostSettingsEvents: true` 时保留该字段；`false`、`1`、`"true"`、`null` 都被拒绝。
- `hostSettingsEvent` 正例原样回填（含 `null`、标量与对象 payload）；缺 `payload`、payload 为 `undefined`/函数/`BigInt`/循环引用、`sequence` 为 `0`/`1.5`/非安全整数、`id` 越界、出现未知字段（`pluginId`、`applied`、`event`、`scope`）都被拒绝。
- `hostSettingsEventAck` 正例原样回填；缺字段、带 `payload`、带主体字段、`sequence` 非正整数、`version` 不是 `1`、`type` 不符都被拒绝。
- 既有 wire 测试（Host 方向与 runner 方向的既有帧）保持通过，期望输出不变。
