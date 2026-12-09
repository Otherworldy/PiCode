# 验收证据

只记录实际运行过的组合；测试包内的本地模型不访问公网，也不使用用户凭据。

| 任务 | 已运行的验收 | 观察结果 |
| --- | --- | --- |
| 1.1–1.3、1.6 | SDK 的 `gui-parity.test.ts`、页面桥 `guiBridgeSdk.test.ts`、Host 的 `native-plugin-page-discovery.test.ts` 和桌面 `workspace-plugin-no-session-e2e.mjs` | JSON 和作者 helper 通过同一清单校验；编译后的浏览器 SDK 与未迁移的手写页面都在同一桌面 Host 打开。查询不触发读写动作，不会因目录中有名字就返回可用。 |
| 1.4–1.5 | `native-plugin-session-{observation,status}.test.ts`、历史发布器、UI 挂载观察回归 | 已安装的 ZIP 侧栏收到 Pi 会话提交序号并重读，配对重连续读或要求重查；冷会话不唤醒 runner。状态事件不充当执行回执；卸载和撤权不交付迟到的数据。 |
| 2.1–2.3、3.1 | `package-tool-visibility.test.ts`、`package-branch-state.test.ts`、`native-plugin-branch-plan.test.ts`、`native-plugin-context-references.test.ts` | 两个包分别限制自己的工具；真实插件批准后只保留进度工具，切回无计划的分支后清掉面板。工作区和会话提供者单独协商，搜索、预览不创建 Session。 |
| 3.2 | `pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-context-{receipts,references}.test.ts apps/picode-cli/packages/pi-host/src/plugin-context-projection.test.ts`；UI 的 `pluginContextDraft.test.ts`；共享协议的 `plugin-context-submission.test.ts` | 附件换代、同名会话重开、不同命令、内容改变均不能兑现原预览；重复命令只接纳一次。忙时队列消费各自冻结的输入，模型请求含对应引用一次，Pi JSONL 的用户消息正文不含注入块。接纳失败保留草稿；迟到成功不覆盖其后编辑。 |
| 3.3 | 构建当前 CLI、Desktop 和 Web 后执行 `node packages/desktop/scripts/native-plugin-context-e2e.mjs`（可用 `--diagnose` 保留隔离目录）。插件即 SDK 分发的 `examples/context-tickets`。 | Windows 上，真实 Desktop 和窄屏 Web 经配对 cookie、WebSocket 和同一个窗口 Host，各自在首发草稿搜索、选择、移除、再选、切项目、回到原项目并发送。两次模型请求各见本端正文及一份确认的 v2 票据内容，不含另一端正文或搜索词。仅测试网络监听使用回环，未使用实体手机或修改防火墙。 |
| 4.1 | `pnpm exec vitest run packages/shared/src/picode-protocol/native-plugin-execution.test.ts packages/shared/src/picode-protocol/native-plugin-gui.test.ts packages/shared/src/picode-protocol-v4/plugin-context-submission.test.ts` | 10 项通过。仅协议边界：拒绝自报身份、裸 ID、未知字段和版本、越权、过期键、超限等待及普通 V4 输入伪造执行归属。这不是 4.2–4.6 的运行时验收。 |
| 4.2–4.5 | `pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-{session-executions,execution-runtime,execution-evidence,handoff-offers}.test.ts apps/picode-cli/packages/adapters/src/storage/session-store/repositories/plugin-receipts.test.ts` | 11 项实测。实际 Session 所有者、SQLite 与 CommandInbox：被试用户输入和排队的评审各一次模型调用，取消的另一条不入模型；4 个持久化/派发故障边界无重发。跨安装、跨客户端、过期及游标错配不泄露结果，冷重开不隐式创建会话。 |
| 4.6 | `node scripts/build-desktop-agent-cli.mjs`、`pnpm --dir packages/desktop build:no-runtime-assets`、`pnpm exec tsx packages/desktop/scripts/native-plugin-context-e2e.mjs --public-apis --diagnose` | Windows 真实 ZIP 安装；Desktop 提交，认证的窄屏 Web 断线再开，停止 Electron 并以原 profile 重启，窗口 Host PID 改变。对原键查询返回同一执行 px_d8ead13c-c91a-4435-b479-b97c985717e9 和同一结果引用，状态 succeeded，模型收到该评审 1 次。网络回环，不代表实体手机测试。 |
| 5.1–5.2 | `pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-decisions.test.ts apps/picode-cli/packages/adapters/src/storage/session-store/repositories/plugin-decisions.test.ts` | SQLite 双连接并发、关闭重开、替代/撤回、同选重放、异选冲突均通过。不同附件、未展示的版本/选项、撤权再授权、已卸载页不能用旧凭据答复。 |
| 5.3 | `pnpm exec tsx packages/desktop/scripts/native-plugin-context-e2e.mjs --public-apis --diagnose` | 同一评审 ZIP：桌面发起 v3→v4，配对 Web 的旧 v3 按钮返回已替代；两端对 v4 同时给出不同选择，获得同一回执。重启 Host 后仍读回这份 v4 回执；模型只收到原来独立提交的评审一次。 |
| 7.1、7.3 / 8.2 | `native-plugin-complete-object.test.ts`、`native-plugin-model-complete.test.ts`、`gitPluginHead.test.ts` / `gitPluginPatch.test.ts`、SDK Git 契约和 `native-plugin-context-e2e.mjs --public-apis --diagnose` | 同一 ZIP 在真实桌面与配对 Web 上协商 v2；本地模型产生对象，旧 revision 竞争后重读同一值；非法输出只调用模型一次。旧文本、KV 与 Git 投影仍通过。HEAD 区分普通分支、游离、空库及非库，不接受自选 ref。 |

## 发布验收：同一 ZIP、两个客户端

Windows 桌面和 415 像素宽的配对 Web 使用同一个窗口 Host。先构建 CLI、桌面和 Web，再用下面的命令从 SDK 示例生成并安装 ZIP。后半段的撤权及关停检查复用这次安装的记录和授权，而非另造一个模拟插件。

```sh
node scripts/build-desktop-agent-cli.mjs
pnpm --dir packages/desktop build:no-runtime-assets
pnpm --dir packages/web build
pnpm exec tsx packages/desktop/scripts/native-plugin-context-e2e.mjs --public-apis --diagnose
```

| 任务 | 验证入口 | 判据及结果 |
| --- | --- | --- |
| 6.1–6.3：导航与命令 | `native-plugin-resource-offers.test.ts`、`native-plugin-command-namespace.test.ts`、`pluginBindings.test.ts`、`PluginPaletteCommands.test.ts`、双端 E2E | 窄屏 Web 在命令面板选择动作，经宿主确认，看到 fixture 提交对应的修改以及文件第 2–3 行，未改变桌面视图。桌面在快捷键设置主动绑定后，定位并高亮原消息，也可定位冻结的会话；另一端没有打开该页。缺手势、过期、未知附件和相同内容的替换文件不兑现旧引用。来源相同的升级保留命令 ID，其他来源不继承。冲突、保留键、IME、已删除或已替换的目录项都走现有规则。旧提示不是默认绑定，旧菜单调用不携带新版视图字段。 |
| 7.2：私有存储 | `storage-revisions.test.ts` 和双端 E2E | 桌面按原 revision 写入后，另一端用旧 revision 得到 conflict，重读才得到新值；冲突不产生成功通知。锁内覆盖并发、ABA、撤权与删档重建。真实 Host 进程换代后仍读到之前保存的 revision。 |
| 8.1：手动运行 | `pluginAutomationRun.test.ts` 和双端 E2E 中的 SQLite 只读核对 | 宿主确认后对原键 lookup 得到同一 runRef；`tasks-index.sqlite` 内对应自动化只有一条运行和一条动作回执。并发同键仅认领一次；同键异目标冲突，域外或忙碌不接纳，删除历史后不重复运行，超出 24 小时只报待核实。接纳不是任务完成。 |
| 8.3：授权范围内的文件变化 | `pluginPrefixChanges.test.ts`、`native-plugin-prefix-changes.test.ts`、既有 `native-plugin-workspace-changes.test.ts` 和双端 E2E | 包只观察 `docs`。新增可见文件和目录外文件时，只交付前者的相对路径。跨边界移动只交付可见一端，链接不跟随；洪泛、旧水位和监听中断返回 reset。在快照读取期间中断的用例曾错误返回完整批次，修复后仅返回 reset；撤权时在途路径被丢弃并释放租约。旧 `workspace.changed` 仍无路径。 |
| 8.4–8.5：工作区激活与作者示例 | `native-plugin-{activation,workspace-activation}.test.ts`、`review-run/index.mjs` 和双端 E2E | 未开面板即得到一次授权目录索引，读到检查点 `indexedDocs:1`；刷新和配对重连不增加次数，冷重启增加一次。异常退出同代不重试，停用取消旧尝试，再启用的新代次仅一次；2 个运行、16 个排队，溢出不在普通刷新时重试。未声明的包不为激活启动。手动自动化、精确 HEAD、前缀变化和索引均由同一 ZIP 运行；中英文指南分别记录调用、失效和恢复方法。 |

### 实测记录（9.2）

以下 ID 和哈希均来自本地夹具，不是固定期望值；重新生成 ZIP 或 fixture 提交通常会改变哈希。

- 示例 ZIP SHA-256：`1d5157ee771d3b52725da20c24368d97ef079be0face08e29ea2d41367494857`。页面返回的 HEAD 与 fixture 用 Git 独立读取的提交 `1d02600651d9ac83e72de30058a0b81d696fb862` 完全一致。
- Desktop continuous 提交，Web replayable 重连，再重启 Electron 和窗口 Host。执行 `px_115b45b0-e2a8-4243-b327-ff304e7bfb29` 始终返回同一执行与结果，终态 `succeeded`；该评审模型请求 **1 次**。两端竞争作答与重启得到同一 v4 决定回执 `116a487a-6a2f-474b-9e1b-8fdfa0f4661a`。
- 手动自动化的 `runRef` 是 `automation-b317961a-fb30-44f4-895f-eb47046784eb:manual:95535630-eef5-490e-a26e-035ee9e1d15d`。查回执不派发。重启前后 Host PID 不同；关闭最后一个 Electron 后两个 PID 均已退出。
- 同一安装记录用于比较“目录可见”“当前路由能做什么”和“实际交付”。CLI 的真实附件入口拒绝 SSH 身份（`unsupported-scope`）；用 SSH 目标查询本地实例为 `unsupported_route`，不能兑现本地引用。未知附件同样不可用。未配对 Web 对工作区发现端点实际收到 HTTP 401。这不是 SSH 正向连接或实体手机测试。
- 在 Host 能力判定端口只关停 `navigation.open`（不修改包），原实例查询变为 `unsupported_host`，旧引用失效，新引用不能签发；恢复端口、持久撤销导航授权并重开页面后为 `not_granted`。这组检查没有额外模型调用。

### 兼容性记录（9.1）

| 客户端 / 页面 | Host | 实测与边界 |
| --- | --- | --- |
| 新 SDK | 本次构建 | Windows 桌面和配对 Web 的实际 ZIP、授予/撤销、断线与冷重启，见上。发布目录不是其他平台的可用性承诺。 |
| 未迁移的手写页面、旧请求形状 | 本次构建 | 在同一桌面 Host 上打开原手写页面及新 SDK 页面；文本补全、无条件 KV 和既有 Git 投影的回归通过。不把旧授权升级为新写权限。 |
| 新 SDK / 新只读查询 | 旧页面桥 / 已安装的旧 CLI | 页面桥 fixture 不宣告查询时 SDK 返回 `unsupported_host`，没有代发业务动作。向实际旧 `app-server --stdio` 发一帧 `nativePlugin/pageQueryApi` 得 `-32601 Method not found`；同一未打开实例向新 CLI 查询得 `stale_binding`。这是旧 CLI 的协议实测，不是用旧 Host 成功运行新版评审的声明。 |
| 未迁移页面 | 旧 Host | 未用旧桌面发行版重跑旧页面的界面全流程，不宣告它支持本次新增 API。 |

可复核的两个 CLI 文件 SHA-256：旧版 `80245692b82dfbb63740682af46120406117097be2cec0b75f334878bb3f75e4`；验收构建 `6a1e44392bac44abe4f521610c11a4dbec52e5f3953f099603ed9dc715757ba6`。两次 stdio 探针均使用独立临时 profile，仅查询能力，不复制新库给旧写入器。Linux、macOS、实体手机以及真实 SSH 后端的正向执行没有在这次 Windows 验收中验证。

### 最终门禁（9.1）

| 范围 | 实际结果 |
| --- | --- |
| SDK、CLI 原生插件、Pi Host、适配器和存储（`pnpm exec tsx --test --test-concurrency=5`） | 83 个测试文件、67 个套件，**668 通过，0 失败，0 跳过**。包含来源相同的市场升级保留命令 ID、未登记的同名来源不能继承，以及旧发布插件的安装和调用。 |
| UI：快捷键、原生插件 GUI、隔离页面、草稿引用 | `pnpm --dir packages/ui exec vitest run src/shortcuts src/native-plugin-gui src/native-plugin-page src/v4/composer/pluginContextDraft.test.ts`：37 个文件，188/188 通过。 |
| 领域服务：文件观察、自动化、附件；Git 读取 | 三组服务测试 28/28 通过；`pnpm exec tsx --test packages/services/test/gitPlugin{Head,Patch}.test.ts`：2/2 通过。桌面和 Web 的实际交付另由上方 E2E 验证。 |
| 类型、Lint、架构和规格 | 根 `pnpm typecheck` 与 CLI 的 SDK、contracts、adapters、pi-host、bootstrap 五包类型检查均通过。`pnpm lint`：0 错误、93 条警告。`pnpm architecture:check --changed`：基线 0、新增 0。`git diff --check` 及 `openspec validate expand-native-plugin-public-apis --strict` 通过。 |

外部发布包由本地文件提供：`PICODE_PROCESS_010_ZIP` 指向 process 0.1.0（SHA-256 `d7591f1114b7ed93f36b67fbe395a92f850a5f3e1c62657aadb6e65376dbd510`）；`PICODE_ASK_ME_PLUGIN_ZIP` 和 `PICODE_ASK_ME_PLUGIN_VERSION=0.3.0` 指定问卷包（SHA-256 `eae9aee21dd2ac678262302f38425f955f2e0feb3fe14ea491686b93d1623bcf`）。两包未经修改，均未因缺少夹具而跳过。实测环境为 Windows、Node 24.15.0、pnpm 10.33.2；仓库锁定的 Node 为 24.14.0，本次未在该版本重跑。
