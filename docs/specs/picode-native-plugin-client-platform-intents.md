# 原生插件受控平台意图：文件选择执行（客户端半段）

## 目的

OpenSpec `add-native-plugin-platform` 4.6 要求「接入受控资源打开、复制及文件选择，验证桌面选择与手机本地文件
转交的独立语义、取消及未配对请求」。上一轮切片交付了共享契约
（`packages/shared/src/plugin-scoped-platform-intents.ts`）与客户端执行端口中的复制文本、打开外链、打开工作区文件
三条；本条把**单文件选择**接到真实平台端口，补齐客户端执行半段。

本条只交付**客户端适配层**：选中项怎么取得、怎么复核边界、怎么交接给 Host，以及取消与失败怎么结算。受管引用的
**签发与登记**在 Host 侧，不在本条：适配层只调用注入的交接端口拿回一个不可变引用，插件永远看不到路径。

实现文件：

| 文件                                                               | 职责                                                             |
| ------------------------------------------------------------------ | ---------------------------------------------------------------- |
| `packages/ui/src/plugin-host-services/scopedPlatformIntent.ts`     | 选择端口契约、`selection` 目标形状、可用性投影、本地结果类型     |
| `packages/ui/src/plugin-host-services/pluginScopedPlatformPort.ts` | `select-file` 执行分支：手势 → 选择 → 边界复核 → 交接 → 本地回执 |

## 三条边界

1. **插件帧里没有路径，也没有多选。** `select-file` 请求只有意图 ID；选择结果以
   `{referenceId, source, displayName}` 交付。`referenceId` 仍是 Host 签发的 base64url 不透明串，`displayName`
   不含路径分隔符与控制字符（由共享 schema 复核），所以手机本地文件不会被当成桌面工作区路径。
2. **本模块不读文件、不弹浏览器选择框、不接受插件给的路径。** 桌面选择直接复用现有
   `IPlatformService.selectFile()`；客户端设备（配对手机）的选择由 bridge 注入，模块只校验形状与来源。交接端口
   是唯一接触选中项本体的地方。
3. **引用只由 Host 交接端口产生。** 适配层用共享 schema 复核返回的引用，并核对 `source` 与 Host 解析出的选择
   来源一致；不一致按失败结算，不把不合格引用投影成选中成功。

## 选择来源与设备

来源由共享设备表决定，适配层不另立映射：

| clientKind | 共享设备表       | 目标 `source`   | 选择端口                                                     | 引用 `source`                                 |
| ---------- | ---------------- | --------------- | ------------------------------------------------------------ | --------------------------------------------- |
| `desktop`  | `workspace-host` | `workspace`     | `IPlatformService.selectFile()`（绝对路径，取消返回 `null`） | `workspace`                                   |
| `mobile`   | `client-device`  | `client-device` | 注入的本机单文件选择（取消返回 `null`）                      | `client-device`                               |
| `web`      | `client-device`  | —               | 不调用                                                       | 不支持（`client-file-selection-unsupported`） |

- 桌面选择的绝对路径必须仍然落在**绑定工作区**内（词法与既有 `open-workspace-file` 同一套 `isWorkspaceFilePathInside`
  复核，不触盘、不解析符号链接）。工作区根由 bridge 从已认证附件注入，插件帧里没有可以覆盖它的字段。
- 桌面选择与手机选择是两条路径：桌面产生工作区路径，手机产生本机句柄；两者共用同一个交接端口，但引用来源不同，
  因此「桌面选择」与「手机转交」的验收不能合并。

## 执行顺序

```text
run(select-file, target)
  ├─ 目录行缺失/不可用 → unavailable（不消耗手势）
  ├─ target.kind ≠ selection 或 source 与设备表不配对 → rejected（不消耗手势）
  ├─ 端口缺失（选择框 / 工作区边界 / 交接）→ unavailable（不消耗手势）
  ├─ consumeUserGesture()（一次性；false 或抛错 → gesture-missing）
  ├─ 打开选择框
  │    ├─ 取消（null）→ cancelled(selection)
  │    └─ 选中
  │         ├─ 桌面：路径逃出绑定工作区 → rejected(target-file-outside-workspace)
  │         └─ 手机：保留展示名与句柄，原样交给交接端口
  └─ 交接端口
       ├─ handed-over → 复核引用（共享 schema + source 配对）→ selected
       ├─ cancelled → cancelled(handover)
       └─ 抛错或引用不合格 → failed(file-handover-failed)
```

- 手势在打开选择框之前消费一次：形状与端口校验失败都不消耗手势，因此插件不能靠先发无效请求「攒」手势。
- `cancelled` 不是失败，也不产生引用：`selection` 阶段是选择框被关掉，`handover` 阶段是已选中但授权转交没完成。
  桌面在交接前已经拿到工作区路径，正常只出现 `selection`；`handover` 阶段的取消由交接端口自己报，适配层如实投影。
- 选择框抛错按 `failed(file-selection-failed)` 结算，不返回 `cancelled`：用户没有取消，平台确实失败了。

## 结果与稳定码

| 情形                   | 本地结果                                        | 共享帧（由 bridge 映射，本条不实现） |
| ---------------------- | ----------------------------------------------- | ------------------------------------ |
| 选中并交接成功         | `selected` + 受管引用                           | `selected` + `reference`             |
| 关掉选择框             | `cancelled` / `selection`                       | `cancelled` + `stage: "selection"`   |
| 已选中、交接未完成     | `cancelled` / `handover`                        | `cancelled` + `stage: "handover"`    |
| 选到绑定工作区外       | `rejected` / `target-file-outside-workspace`    | `rejected` + `target-kind-mismatch`  |
| 目标来源与设备表不配对 | `rejected` / `target-selection-source-mismatch` | `rejected` + `target-kind-mismatch`  |
| 选择框抛错             | `failed` / `file-selection-failed`              | `failed` + `file-selection-failed`   |
| 交接抛错或引用不合格   | `failed` / `file-handover-failed`               | `failed` + `file-handover-failed`    |
| 没有真实手势           | `rejected` / `gesture-missing`                  | `rejected` + `gesture-missing`       |

`detail` 与 `target-*` 是客户端本地诊断，映射进共享帧前必须丢弃（共享帧没有对应字段）。

## 不属于这条切面（剩余接线）

- **引用签发与登记**：桌面工作区路径怎么换成一个可再次打开/读取的受管引用、手机字节怎么暂存到宿主，以及引用的
  作用域、代次与过期，都在 Host 侧；已由[受管文件引用签发](picode-native-plugin-host-file-references.md)
  交付所有者，本条只有交接端口类型与校验。
- **bridge 接线**：桌面 continuous 与配对手机 replayable 各构造一个端口，注入 `clientKind`、`platform`、`clipboard`、
  `fileSelection` 与一次性 `consumeUserGesture`；未配对请求仍在 bridge 早退为 `client-not-paired`，不进本模块。
- **手机选择框**：现有浏览器 `<input type="file">` 在 composer 内部，没有可复用的单文件选择器；bridge 需要提供等价
  端口（`multiple=false`），模块本身不引入 DOM 选择器。
- **桌面选择框的工作区范围**：`IPlatformService.selectFile()` 不接受默认目录或根参数，因此只能事后复核。把工作区根
  传给原生对话框（`defaultPath` / 目录限定）属于后续平台改动，本条不修改主进程对话框。
- **公开目录可用性**：能力目录里该 ID 的 `available` 仍由既有接线维护；本条只产出客户端可用性行。

## 验收

```bash
npx vitest run packages/ui/src/plugin-host-services
npx tsc -b packages/ui
npx oxlint packages/ui/src/plugin-host-services
```

覆盖项：

- 可用性：桌面需要选择框、工作区边界与交接三项齐备；手机需要选择端口与交接；缺任一项即
  `file-selection-unavailable`；Web 恒为 `client-file-selection-unsupported`；`select-file` 的目标种类是 `selection`。
- 执行：桌面选中工作区内文件 → `selected`，交接端口只收到 `{source:"workspace", path}`；手机选中 → 交接收到
  `{source:"client-device", displayName, handle}`，引用来源为 `client-device`。
- 取消：选择框返回 `null` → `cancelled(selection)` 且交接不被调用；交接返回 `cancelled` → `cancelled(handover)`。
- 失败：选择框抛错 → `file-selection-failed`；交接抛错、引用不合格（伪造成非 base64url 的 referenceId、含分隔符的
  展示名、来源与目标不一致）→ `file-handover-failed`。
- 手势：成功与取消各消耗一次；目标/来源不配对、端口缺失、目录不可用都不消耗，也不打开选择框。
- 不泄露路径：`selected` 结果序列化后不含工作区绝对路径。
