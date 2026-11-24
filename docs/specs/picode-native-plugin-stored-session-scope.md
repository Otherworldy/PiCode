# PiCode 原生插件存储会话只读作用域

## 产品边界

- 会话面板展示（`session.panel.view`）对「本 Host 没有活会话」的已存会话也能裁决：只交付声明式静态快照，不签发执行句柄、不读会话正文、不启动 Agent、扩展、runner 或 MCP。
- 会话历史（`session.read`）的冷读不由本文件的静态快照承担：它走 Host 侧直读入口，授权按请求内作用域取得（见 [冷会话历史直读](picode-native-plugin-cold-session-history.md)）。面板仍只交付静态快照，不签发执行句柄。冷读的 DTO、分页与游标语义仍归 `picode-protocol-v4/plugin-session-history.ts`。
- 归属解析只有一个入口：`apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-stored-session.ts`。面板不另写工作区归一化，也不接受帧自报的作用域。

```text
Host 派生帧 {workspaceKey, sessionId}（attachmentId / connectionGeneration 由端口 facade 注入）
  → 规范工作区核对（与附件登记逐字比对，payload 里的 workspaceKey 只是选择器）
  → 本 Host 是否已有该会话 owner 租约
      ├─ 有 → 活会话路径（既有：可签发 runner 实例）
      └─ 无 → 存储会话只读作用域解析
                ├─ 会话元数据：getSession → workspaceID?.trim() || path?.trim() || directory?.trim()
                ├─ Pi JSONL：readScopedSessionHistory({sessionId, identity: workspaceKey}) 的限定目录 + header cwd
                ├─ 两事实一致 → 一次请求内的只读作用域 → 仅静态快照（无实例句柄）
                └─ 任一不一致 → plugin_capability_detached（不透露会话是否存在）
```

## 两个事实

- **会话元数据**：`SessionStorePort.getSession(sessionId)` 必须存在，且 `id` 与请求一致。工作区 key 用与 `listSessions` 工作区过滤相同的表达式（identity → `path` 遗留镜像 → `directory` 会话 cwd），必须与被授权工作区逐字相等；拿不到 key 时 fail closed，不猜测。
- **Pi JSONL**：`HostSessionRegistry.readScopedSessionHistory({sessionId, identity: workspaceKey})` 只走工作区限定目录（legacy `pi-host-sessions/<身份编码>` 与 Pi 原生 `sessions/<折叠路径>`），原生目录名撞名时由 header `cwd` 决定归属；`found` 之外一律按该工作区没有这个会话处理，不回落全库查找。
- 两个事实**同时**成立才解析成功。只满足其一的请求不会借用另一个事实或另一台 Host 的授权；比较是严格相等，不做大小写、分隔符或 `realpath` 归一，避免把不同工作区认成同一个。
- 远端身份（`remote:`，含旧版写进目录名或 `path` 的记录）不读本地 JSONL，直接按不支持结束。
- `sessionId` 只接受受限形状（与限定读口同一表达式），路径形态或超长 ID 不进入定位器。

## 只读保证

```text
未接存储会话解析（默认） → 无活会话即 plugin_capability_detached（既有行为）
接了存储会话解析
  → await waitForAssembly()（只等已入队装配，不触发新装配）
  → 读元数据 + Pi JSONL（都是只读；不建会话记录、不恢复 Agent）
  → withStoredSessionReadScope：仅当作用域上还没有 owner 租约时取得一份请求内租约
  → 只在同步区间内签发临时绑定并复核（不把执行权交回事件循环）
  → finally 归还绑定与租约
```

- 请求内租约只在「没有活会话」时才有资格取得：存在 owner 租约时直接返回失败，调用方走活会话路径，因此不会顶替活会话（`acquireLease` 会前进代次，使对方已签发的绑定失效）。
- 取得租约之后到归还之间没有 `await`：真实会话在这期间登记会前进代次，本次绑定随之失效；归还是按 `leaseId` 精确匹配的 no-op，不会清掉新持有者。
- 只读路径没有实例注册表：声明 `runner` 的贡献照旧展示声明快照，但没有实例句柄，`invoke`/`close` 按未知实例拒绝。
- 请求结束后该会话仍不是活会话（`readLease` 为空），不会留下可复用的授权、订阅或事件水位。
- 接线位置：`ZCodeProtocolAgentServer` 把 `resolveNativePluginStoredSessionScope` 作为第四个参数传给 `createProtocolNativePluginPanel`（只读 `sessionStore.getSession` 与 `piHost.readScopedSessionHistory`）；没有 `sessionStore` 或 `piHost` 的装配仍按 `plugin_capability_detached` 结束。客户端 `packages/ui/src/native-plugin-panel` 无需改动即可渲染无实例句柄的快照（动作全部禁用），冷会话入口出现时机仍由 `sessionId` 是否选中决定。

## 错误与回执

- 解析失败、作用域不支持、附件在读取期间换代、装配期间出现了活会话租约：统一 `plugin_capability_detached`，不返回视图，也不确认会话是否存在。
- 授权本身仍按既有 `plugin_capability_*` 裁决（未授予、撤权、旧安装代次、旧连接代次），解析成功不跳过一次权威复核：静态快照仍逐贡献签发临时绑定并复核后归还。

## 成本与限制

- 每次冷会话的展示请求都按限定读口读一次转录以证明归属（与历史分页同一条路径，上限 16 MiB，不单独读侧栏 1 MiB 头部）。本期不缓存解析结果：缓存会变成第二份会话状态，也会把已删除/改写的转录当成仍然存在。
- 解析与快照都在面板请求的同步区间外完成，因此只对没有活会话的会话付费：活会话路径仍是原来的租约 + 装配代次校验。

## 未接通

冷读只交付静态快照；以下仍未闭合：

1. **冷会话的 runner 实例**：需要一份跨请求的存储会话 owner（`NativePluginRuntimeAuthority` 在无租约时登记，按附件/会话引用计数，最后一个实例关闭、附件 detach 或 Host dispose 时归还）。当前选型是「Host 不得为未打开的会话长期持有 owner 租约」，因此不为冷会话签发实例。冷读本身已由 Host 直读入口按请求内授权覆盖（见 [冷会话历史直读](picode-native-plugin-cold-session-history.md)），剩余接线在该文档「未接通」。
2. **冷读的产品验收**：静态快照已有产品入口，但尚未记录 Electron 与配对 Web 的实机结果（见[会话历史验收](session-history-acceptance.md)），因此任务 3.3 仍不据此勾选。

## 验收

- 真实 Pi JSONL（legacy 身份目录、原生折叠目录、撞名目录、worktree cwd）验证解析：只有两个事实一致的会话被解析。
- 元数据缺失、工作区 key 不一致、会话只在别的工作区命名空间、远端身份、路径形态 ID 全部拒绝，且不读取正文。
- 真实 `HostSessionRegistry` 下解析一次：`createSession` 一次都没调用，注册表里不会多出会话（证明没有启动 Agent）。
- 面板侧：冷会话只得到静态快照且没有 `runner` 字段，`invoke`/`close` 一律 detached，请求结束后作用域上没有残留租约；活会话路径与撤权、旧代次、旧连接代次行为不变。
