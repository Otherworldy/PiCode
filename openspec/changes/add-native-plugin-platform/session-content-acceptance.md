# 原生插件会话内容读取验收

Windows Electron 通过产品安装入口安装并授权 v1.1.0 ZIP。使用工作区内带一张 PNG 和一次真实
`read` 调用的验收会话。配对 Web 在同一 Host 上使用产品生成的原始 LAN 地址和 iPhone 14 触屏配置。
两端各触发 4 个动作，分别得到 8 条成功回执，其中附件和工具元数据各有 1 条，预览、原始字节、工具参数与结果的长度均大于零。
桌面撤销预览授权后，手机重开面板显示预览禁用，原始字节读取仍成功。重新授权后预览恢复。
大文件上限、跨工作区和会话拒绝、旧引用、撤权竞态与私有字段过滤由领域及派发测试覆盖。

## 配对轮换

Windows Electron 和 iPhone 14 视口的配对 Web 使用产品生成的原始 LAN 地址。断开配对并生成新地址后，旧凭据请求工作区列表返回 HTTP 401。轮换期间 runner 回执总数不变。桌面可继续读取。手机用新地址重新配对并选择会话后恢复读取。两端各由一次显式点击产生一次新回执。

复现命令为 `node D:/tmp/picode-native-acceptance/verify-session-content.mjs run pair rotate`。结果为 `pairingRotated: true`、`staleRejected: true`、`desktopIndependent: true`、`actionsReplayed: 0`。

## 界面能看到什么

原生会话面板只在「在途」与「失败」时给反馈：成功读取不渲染载荷，点击后从「执行中」回到空闲。
所以界面能验证的是**能不能触发、有没有被拒绝、拒绝码是什么**；返回值的内容正确性（投影范围、
私有字段过滤、条数与长度）由派发层测试与夹具的脚本化回执取证，不要从界面「看不出问题」推断
内容正确。

## 准备

1. 构建夹具 ZIP：

   ```bash
   node openspec/changes/add-native-plugin-platform/fixtures/native-session-content/build.mjs
   ```

   默认产物 `D:/tmp/picode-native-acceptance/session-content/native-session-content-probe-1.1.0.zip`。

2. 用 Windows 隔离配置启动 Electron 开发实例，在插件设置里用
   `[data-testid="picode-plugin-install-local-file"]` 安装该 ZIP。
3. 安装审查对话框应只列出一个 `session` 作用域的原生贡献和九个可用能力。
4. 选择「安装并授权」，然后准备一条**同时带图片附件与一次工具调用**的会话，打开该会话并展开
   侧栏插件面板（贡献 `session-content`）。
5. 面板正文只有静态说明与四个按钮：读取附件元数据 / 预览附件分片 / 读取附件字节分片 /
   读取工具参数与结果。未点按钮前不应出现任何会话内容。

## 必测场景

| 场景              | 操作                                                                                                       | 预期观察                                                                                                                                                                             |
| ----------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Electron 四个动作 | 依次点击四个按钮                                                                                           | 每次点击短暂显示在途后回到空闲，且没有 `[data-testid="native-plugin-ui-error-code"]`。四个动作分别对应附件元数据、附件预览、附件字节与工具三段读取；界面不显示正文、ID、引用或字节。 |
| 配对 Web 同源读取 | 用产品生成的 LAN 配对地址连接同一桌面 Host，重复四个按钮                                                    | 两端动作各得到八条成功回执。                                                                                                |
| 大文件限制        | 让附件大于读取上限（图像／PDF 超 20 MiB，或普通字节超 30 MiB），先点「读取附件元数据」再点「预览附件分片」 | 元数据动作成功；分片动作失败并显示 `content_too_large`，不交付字节。                                                                                                                 |
| 越权读取          | 读取一次附件引用后回退会话（rewind），再用旧引用点「读取附件字节分片」                                     | 失败并显示 `content_reference_not_bound`；不返回字节，也不回落到别的分支。                                                                                                           |
| 只撤预览授权      | 在插件详情只撤销 `session.attachments.preview`                                                             | 「预览附件分片」不可触发，旁边出现 `[data-testid="native-plugin-ui-button-blocked"]`；元数据、字节与工具动作照常成功。                                                               |
| 撤权恢复          | 重新授予预览授权并重开面板                                                                                 | 预览按钮恢复可触发；撤权期间的旧面板读取已按拒绝结算，不重放旧结果。                                                                                                                 |
| 无关插件隔离      | 同一会话里另一个插件也声明内容读授权                                                                       | 两个面板各自只用自己的绑定；B 插件面板的成功／失败不受 A 插件授权变化影响。                                                                                                          |

## 界面之外要取的证据

- 私有字段过滤：在消息与工具调用的 `metadata.pluginPrivate` 写入本插件切片、另一个插件的切片
  与宿主诊断字段，用派发层测试断言结果只带本插件切片。界面不渲染内容，无法据此判定。
- 投影范围、条数与长度由派发测试与样包回执验证。Windows 隔离验收读取
  `D:/tmp/picode-native-acceptance/session-content-product.jsonl`，每次点击核对本次新增的状态、布尔、计数和长度。

## 自动化已覆盖

- 可复现 ZIP、真实安装审查与本地安装、摘要与逐文件比对：`pnpm exec tsx
openspec/changes/add-native-plugin-platform/fixtures/native-session-content/verify.mjs`。
- 真实 runner 子进程 + 脚本化 Host 帧：四个动作、六种内容读取、选择器边界、超限／拒绝／截断
  回执，以及「回执不含任何夹具内容」的断言。
- 派发层单测（六个能力各自独立、严格载荷、工作区核对、撤权与旧引用失效）已有覆盖，见
  [会话内容读取派发](../../../docs/specs/picode-native-plugin-content-read.md)；本夹具不重复这些
  单测，只把它们接到真实安装件的清单与线协议上。
- 内容领域、派发、Pi 内容源与 SDK 目录共 58 项通过。

  ```bash
  pnpm exec tsx --test --test-timeout 15000 apps/picode-cli/packages/bootstrap/src/picode-protocol-v4/{native-plugin-content-dispatch,plugin-session-content-source,plugin-session-content}.test.ts apps/picode-cli/packages/plugin-sdk/src/native-ui/{catalog,capabilities}.test.ts
  ```

## 验证边界

- 大文件及越权样例由 `plugin-session-content.test.ts`、`native-plugin-content-dispatch.test.ts` 和 `plugin-session-content-source.test.ts` 校验。产品样包回执使用正常大小的合成图片。
- 内容读动作使用活会话绑定。冷会话仍提供静态面板和按需历史读取。
