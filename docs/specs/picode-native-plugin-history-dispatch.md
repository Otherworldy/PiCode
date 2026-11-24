# PiCode 原生插件历史授权交付

## 产品边界

- 本期只交付 OpenSpec `add-native-plugin-platform` 3.3「Session history and search」的**交付适配器**：`apps/picode-cli/packages/bootstrap/src/picode-protocol-v4/native-plugin-history-dispatch.ts`。历史可见性、正文截断、分页/搜索与游标语义仍归 `plugin-session-history.ts`，本层不复制一份 DTO、不新增历史读取路径。
- 会话面板可通过 `hostRead` 读取当前绑定会话；生产 Host 只在会话存储可用时接入处理器。没有 owner 租约的已存会话由 Host 侧直读入口按请求内授权读取（见 [冷会话历史直读](picode-native-plugin-cold-session-history.md)），本文件只描述活会话绑定路径。用户选区已单独接入为 `session.selection.read`（见 [会话用户选区读取](picode-native-plugin-session-selection.md)）；增量、存储分段读口与插件侧触发仍属后续任务，不声明 3.3 已完成。
- 适配器不启动任何进程或运行时。会话归属取自 `SessionStorePort.getSession`；正文来自活投影、Pi 限定 JSONL 读口或 `SessionStorePort.messages`，不读内部事件或附件存储。
- 设计依据见 `openspec/changes/add-native-plugin-platform/design.md` 第 2、10 节与同目录 `specs/native-plugin-projects-sessions/spec.md`。

## 身份与授权

```text
Host 装配（真实连接 + 真实会话 + 授权库存）
  → NativePluginAuthority：附件 → owner 租约 → issueBinding（能力 session.read / 作用域 session）
  → 本适配器：绑定 = 唯一身份来源；载荷只描述查询
  → verifyBinding（读取前）→ getSession → 工作区核对 → 历史投影
  → deliver（读取后、交付前再复核）→ 结果交给 Host 通道
```

- 入参是已经签发的 `NativePluginBinding`。适配器从绑定推导插件、会话与工作区：目标会话是 `scope.sessionId`，工作区是 `scope.workspaceKey`。
- 载荷里没有会话、路径、工作区、插件或附件 ID，也没有可选的覆盖入口。`session.read` 请求只允许三种严格形状（`strictObject`）：`{kind:"overview"}`、`{kind:"page",limit?,cursor?}`、`{kind:"search",query,limit?,cursor?}`；多出任何字段（包括试图指定 `sessionId`、`workspacePath`、`pluginId`、`attachmentId`）都按无效请求拒绝。
- 绑定目标必须是公开目录里当前契约的 `session.read`（`family:"capability"`：同 ID、同 `contractVersion`），作用域必须是 `session` 且带非空 `sessionId` 与非空 `workspaceKey`。目录不认识该 ID、旧契约版本、legacy kind 绑定、工作区级/资源级作用域一律拒绝。
- 授权复核复用既有 `NativePluginAuthority.verifyBinding` 与 `deliver`（由调用方注入，不新建第二份授权状态）：读取前复核一次，`deliver` 在读取前后各复核一次。撤权、重装、安装副本换代、附件换代与租约轮换都会让本次读取失败，已读内容不交付。

## 工作区核对

- 会话侧先拒绝标注远端身份的记录（包括旧版将身份写入 `directory` 的记录），再使用 `workspaceID?.trim() || path || directory`。有身份时按身份隔离，否则 `path` 是工作区路径的遗留镜像，`directory` 是会话 cwd。
- 比较是严格相等，不做大小写、分隔符或 `realpath` 归一：Host 的 `workspaceKey` 就是 `workspaceIdentity?.trim() || workspacePath`，另建一份归一化 key 会与该语义分叉，把不同工作区认成同一个。字符串不一致即视为越界，不拼接、不前缀匹配、不按目录包含关系放宽。
- 本机原生插件附件在 `isUnsupportedNativePluginScope` 已拒绝远端 `workspaceIdentity` 与 `remoteSessionId`，因此绑定工作区 key 必然是本地路径或本机身份；远端会话的 key 是远端身份，按同一规则比较必然不等，按越界拒绝。
- 会话没有可用工作区 key（三个字段都为空）时无法证明归属，fail closed，返回可区分的 `history_workspace_unverifiable`，而不是放行或猜测。这是本层唯一「无法核对」的分支；其余不一致都是 `history_workspace_mismatch`。
- 工作区核对在 `plugin-session-history` 的 `authorizeSession` seam 上执行，因此发生在读取正文之前；活跃投影行与持久冷读走同一次核对。

## 内容源

内容源按「谁是会话转录的所有者」选择，插件不能指定来源：

1. `active`：调用方（V4 投影 owner）为该会话持有当前投影行时使用，不读持久消息；由 `activeRows(sessionId)` 提供，返回 `undefined` 时继续往下选。
2. `jsonl`：Pi 宿主写的原生 JSONL（见下节）。
3. `durable`：缺省回落，只经权威持久读口取数，行为与既有冷路径一致。

- 选择顺序是 `active` → `jsonl` → `durable`；`plugin-session-history.ts` 统一完成投影、截断、分页/搜索与游标校验。
- 游标仍由 `plugin-session-history` 绑定查询、内容源、分支代次与会话 ID；跨会话或跨内容源的游标按 `history_cursor_query_mismatch` 拒绝，适配器不重写游标。

## Pi JSONL 冷历史

```text
dispatch（绑定 = 唯一身份来源）
  → HostSessionRegistry.readScopedSessionHistory({sessionId, identity})   pi-host：只按身份目录定位 + 读出原文
  → plugin-session-history.ts：事件重放 → 行过滤 → 分页/搜索/游标
```

- **所有者**：`HostSessionRegistry.readScopedSessionHistory` 是 JSONL 定位与读取入口。它复用 `findScopedSubagentParent` 的两个限定目录（legacy `pi-host-sessions/<身份编码>`、Pi 原生 `sessions/<折叠路径>`），不回落全库 `find`，不创建运行时，也不恢复 Agent。分页与游标语义归 `plugin-session-history.ts`。
- **命名空间归属**：legacy 目录名是身份的 base64url 编码，注入精确，目录命中即身份命中；Pi 原生目录名把路径折叠成 `--a-b--`（`/`、`\`、`:` 都换成 `-`），不同路径会撞名，所以必须再核对 header `cwd`：`resolve` 后比较（Windows 小写）一致才算该工作区的会话，不一致按「该工作区没有此会话」fail closed，不返回任何条目，也不泄漏文件存在。
- **身份不互相顶替**：命中结果里的 `identity` 仍是限定查找的工作区 key；header `cwd` 单独作为 `workspacePath` 返回。worktree 会话的 cwd 不会把会话改挂到另一个工作区身份上（legacy 目录能证明身份时按此提供服务；原生目录无法证明 worktree 归属时按上一条拒绝，见「限制」）。
- **远端**：`remote:` 身份（含旧版把远端身份写进目录名的记录）不读本地 JSONL；`readScopedSessionHistory` 直接返回 `missing`，调用方也不会以远端 key 触发定位。
- **读失败不是空历史**：必须有与绑定会话 ID 一致的 `type:"session"` 头。合法但 ID 不同的候选不是目标转录，继续定位；匹配文件读不出、不是普通文件、经过工作区目录或文件链接、头不合法或超过 16 MiB 时拒绝，不交付部分内容。空转录（只有合法 header）是合法空页。
- **旧行保留**：一次性读全份 JSONL 再投影，不用侧栏 `listDir` 的 1MB 头部上限；页面只切「已发布集合」，所以老历史能靠翻页取到。仍没有存储层分段读口，每页都会整份解析一次（见「限制」）。
- **不发布合成内容**：重放时按事件记账，把 `role:"custom"` 消息（扩展 `pi.sendMessage`、后台子代理结算等注入正文）生成的行排除在发布集合外；`userInput` 只发布 `origin:"realUser"`，`assistantText` 排除子代理结算行，工具/思考/时间线/压缩行本来就不是条目。没有稳定 entry id 的行（`entityId` 仍是 `row:N`）也不发布，否则游标锚点无法跨读取复现。
- **游标与锚点**：JSONL 内容源的游标 `src` 是独立的 `jsonl`。条目 `messageId` 和用于前缀指纹的稳定身份都是 JSONL entry id（`entityId`），不用本地投影的行序号。游标只编码页尾位置与包含该条目的前缀指纹，原始 ID 长度不会影响续页。与 `active`/`durable` 游标互不拼接（跨源一律 `history_cursor_query_mismatch`）。
- **分支**：Pi 负责导航和落盘。无摘要、无其他落盘记录的叶节点切换会在原 JSONL 中追加不参与模型上下文的 `picode-branch-selection` 记录，不另建状态。取消、未改变叶节点的导航不写；写失败恢复原叶节点，不发布切换成功。重开与冷读都沿最后落盘叶节点的 `parentId` 链读取，切回根节点返回空转录。分支切换使 JSONL 的分支代次变化，即使旧页前缀仍存在，也拒绝旧游标；普通追加不改代次。锚点消失或前缀指纹变化同样要求重新查询。
- **与 SQLite 的关系**：Pi 文件是 Pi 转录的权威来源，不比较创建时间来猜测会话来源。SQLite 有明确的导入消息标记或 `session.revert` 持久裁切事实时，冷读只使用 `durable`，不读 Pi 文件；普通反馈记录不改变 Pi 内容源。不拼接两个来源。目标 Pi 文件不存在时回落到 `durable`。
- **限制**：原生目录下 worktree cwd 的会话无法在不调用 git 的前提证明归属，因此不发 JSONL 冷历史（仍可经会话加载时的 `active` 行读取）；长会话每页仍整份解析。Pi 分支代次从原转录的叶节点跳转派生，不写另一份计数。
- 面板只读通道仅向通过工作区核对且仍获授权的 runner 返回游标恢复信息（不含内部错误文案）；其余领域失败使用有界通道失败状态。进程内面板最多并发执行两次历史读取。动作结束时取消后续读操作，已开始的存储读取原地完成，不交付迟到结果。

## 错误

- 适配器自有错误码：`history_request_invalid`（载荷不合严格形状）、`history_capability_invalid`（绑定目标不是当前 `session.read` 契约）、`history_scope_invalid`（不是带会话与工作区的 session 作用域）、`history_workspace_mismatch`、`history_workspace_unverifiable`。
- JSONL 冷历史错误码：`history_jsonl_unreadable`（文件存在但读不出或无法证明归属），不降级为空页。远端或越界工作区不产生这个错误，统一按 `history_session_not_found` / `history_workspace_mismatch` 结束。
- 授权错误保留 `NativePluginAuthority` 的结构化 `code`（如 `plugin_authority_revoked`、`plugin_authority_attachment`、`plugin_authority_scope`），历史错误保留 `PluginSessionHistoryError` 的 `code` 与 `recovery`；适配器不包装、不降级、不改写文案，只在自有门禁失败时抛自己的错误。
- 会话不存在返回 `history_session_not_found`；越界工作区不透露会话是否存在之外的内容，也不返回任何条目。

## 验收场景

- **授权范围隔离**：同一插件用另一会话的绑定读取目标会话，或以工作区级作用域读取会话历史，均按 `history_capability_invalid` / `history_scope_invalid` 拒绝，且不读任何会话正文。
- **工作区绑定**：绑定工作区与会话权威目录不一致时按 `history_workspace_mismatch` 拒绝，`messages` 不被调用；会话缺工作区 key 时按 `history_workspace_unverifiable` 拒绝。
- **读取中撤权**：读取前复核通过、撤权发生在异步读取期间时，`deliver` 的交付前复核失败，本次调用不交付历史，不返回旧授权下的页。
- **严格输入**：携带 `sessionId`/`workspacePath`/`pluginId`/`attachmentId` 或缺失 `query` 的载荷全部按 `history_request_invalid` 拒绝，且不触发授权复核与会话读取。
- **冷会话不启动运行时**：无挂载页面的已授权会话可分页、可搜索，读取只调用 `getSession` 与 `messages`；会话已加载时提供投影行则不读持久消息。
- **JSONL 冷历史范围**：绑定工作区只能读到该工作区目录命名空间内的 Pi 会话；另一个工作区的同名文件、或目录名折叠撞名但 header `cwd` 不属于该工作区时，不读取该 Pi 转录的条目。
- **JSONL 老历史与分支**：长 JSONL 的分页能取到最早的条目；rewind 后旧分支页不再发布，用改写前签发的游标续页按 `history_cursor_history_changed` 拒绝并给出重新查询方式。
- **JSONL 读失败**：文件在但不可读时不返回空页，读取方拿到 `unavailable` 失败回执；不会把 Pi 读失败当成本来就没有历史。
- **JSONL 不进锁存**：从 Pi 读出的页仍能拿到授权后的完整历史，不要求会话被加载；已加载会话仍以 V4 投影行为准（活会话不会回退到 JSONL 旧页）。
