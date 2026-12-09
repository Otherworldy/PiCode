# Design

## Context

| 当前源码（相对仓库根） | 决定边界的事实 |
| --- | --- |
| `apps/picode-cli/packages/pi-host/src/native-plugin-tool-{host,process}.ts`、`session-factory.ts` | Host 按绑定的 kind 验权；`ask` 校验 1–4 题、每题 2–4 项。子进程只解析 `result.text`，注册给 Pi 的工具也只返回一个文本块。不能只在 UI 加上传按钮。 |
| `apps/picode-cli/packages/plugin-sdk/src/{gui,page/protocol}.ts`、`pi-host/src/plugin-gui-hub.ts` | 同包工具与隔离页已有通信；`requestInteraction` 返回标量表单值，`connectPage().call` 是普通插件方法，不证明当前调用，也不是用户确认。GUI 参数上限为 65,536 字节。 |
| `packages/ui/src/v4/V4InteractionDialogs.tsx`、`apps/picode-cli/packages/bootstrap/src/picode-protocol-v4/commands/handlers/interaction-background.ts` | 现有问卷分支先返回 `ElicitationDialog`，不是通用 `session.interaction` 的替换槽；旧命令按选项/文字猜测确认或回答。只图答案若走这个分支会丢语义。 |
| `packages/ui/src/v4/composer/attachmentUpload.ts`、`bootstrap/src/picode-protocol-v4/attachment-upload-registry.ts`、`packages/services/src/picode-agent/nativePluginFileReferencesContract.ts` | 聊天已有分片和资产存储，但桌面聊天 ref 也可能是绝对路径；普通选文件引用绑定连接代次，而非工具/字段。`session.attachments.*` 读会话已有内容。三者都不是答案图片的授权。 |
| `pi-host/src/{jsonl-history,projector,image-ingestion}.ts`、`packages/ui/src/lib/askUserQuestion.ts` | 现有插件问卷按调用记录已发布题目；答案卡仍有从英文结果解析的兼容分支。Pi 已对实际工具图片执行媒体规范化，无需新增模型客户端。 |

表中 `pi-host/`、`bootstrap/` 简写位于 `apps/picode-cli/packages/`。现有 `plugin.decisions` 保存工作区内可跨重启的选项决定，不负责恢复活工具，不参与本设计。

## Goals / Non-Goals

- **目标**：页只依赖公开的字段与图文契约；Host 能证明“哪个用户操作，把哪些图文交给哪次工具”，并能在插件换名、卸载或手机重连后正确展示答案。
- **非目标**：不做 `ask v3`、通用页面 DSL、全局表单/草稿数据库、新 Agent 或工具加载器。不向第三方提供任意会话的待答枚举、剪贴板读取、文件字节或独立模型调用。无真实前台调用的后台 runner、目录扫描与当前不支持交互的子代理/SSH 路由不借用主会话。

## Decisions

### 1. 一份显式声明，复用两条既有执行入口

以下名称是**拟新增契约**。引入 `toolInteraction` 贡献 v1，绑定一个同包 `scope:session`、`slot:session.interaction`、`renderer:page` 的贡献 ID。清单接受互斥的两种来源：

| 来源 | 如何取得真实调用 |
| --- | --- |
| `entry + tool`（原生） | 沿用现有安装摘要、授权、工具注册与一次性 JSONL 子进程；新入口可发一次交互请求并取得字段答案，不要求同时声明 `ask` 或另写 Pi 扩展。旧 `ask/status` 不接收新帧。 |
| `registeredTool`（同包 Pi 工具） | 名称只选择**本包已实际注册**的定义，按安装/装配代和执行回调验证；在原 `execute` 期间由 SDK 暴露调用级句柄，不重复注册工具。目录扫描、工作区 runner、同名工具和已结束回调拿不到活句柄。 |

交互授权只管答题。未授权或已撤权时，独立注册的同包 Pi 工具仍按原权限执行非交互功能；只在它实际请求页面时拒绝。独立原生 `entry + tool` 没有另一份执行授权，未授权不能注册或启动。撤权使待答不可再提交；图片仍需单独授权。

授予独立的交互能力，不继承 `ask`、计划模式或“只读工具”豁免。声明图片的页面另查 `session.toolInteraction.images`；答题页用 `page.queryApi` 查询 `session.toolInteraction.respond` 和所需图片能力，不把发现当授权。授权、安装、会话租约及页面实例在打开、接纳、异步读图后和最终交付前分别复核。拒绝跨包表面引用、混填入口、未装配或同名来源碰撞。无活动调用时普通 `openSurface` 不产生待答。**不选**按工具名猜类型、增加问卷专用字段或让每个插件自建会话内回调表。

### 2. 字段契约不描述布局；页面只准备草稿

发问时冻结 `{version, title, fields, viewData?}`。字段只含稳定 `id`、展示标签、允许的 `choice/text/image`、可选选项 ID/标签、是否多选/必答。只图/只文字不需要选项；选项不复用标签作为 ID。插件在有界 `viewData` 里传展示所需的业务数据，自行渲染表格、步骤等，不发送 HTML 给宿主执行。Host 不为每个插件保存或解释组件树。v1 初始预算为每调用最多 32 字段、每字段最多 32 个选项，ID 为 1–64 个安全字符；文字、集合和展示数据共用有界 UTF-8 预算（64 KiB，不含实际图片）。这些是资源上限，不是 UI 模板。

示例：字段 `approach` 接受选项及文字，`evidence` 只接受图。插件收到的是用户**已确认**的结果，而非页面的草稿：

```json
{"status":"submitted","answers":[
  {"fieldId":"approach","selected":["patch"],"text":"先改这一处"},
  {"fieldId":"evidence","images":[{"ref":"<opaque-image-ref>","mime":"image/png","displayName":"报错截图"}]}
]}
```

在 `connectPage()` 上增加仅当前待答实例可用的 `interaction` 分组：读取声明、按字段更新有界草稿、定位宿主图片输入、请求展示提交摘要；**不提供无手势的 settle 或读图片字节方法**。工具侧的 `request` 返回上述答案或明确取消，结果构造器支持文字或有序块。可选字段无值时省略；所有字段可选时允许明确提交空数组。宿主外框展示实际字段标签、值和缩略图，真实点击或等价键盘操作才确认/取消；确认针对冻结的草稿修订，防止页在用户看到摘要后换掉值。该页只挂载在被引用的调用位置，普通槽位不再同时把它枚举一遍。

### 3. 原会话拥有一个待答，一次结算

```text
native entry / same-package tool.execute
  -> owning Pi Host: bind actual call, publish pending
     -> Desktop continuous / paired Web replayable: mount own page instance
        -> field draft + host image control -> review frozen revision
        -> trusted confirm/cancel -> owning Pi Host: validate + settle once
             |-> immutable answer summary -> active-branch history
             +-> original waiting tool -> validate result -> Pi model adapter
```

| 数据 | 唯一所有者 / 期限 |
| --- | --- |
| 活动请求、等待与结算 | 该会话的 Pi Host；复用 `ExtensionUiHost` 的等待/投影，新增有类型的待答分支。按 Host 派生的工作区键（`workspaceIdentity?.trim() \|\| workspacePath`）、会话、实际工具调用、插件安装与租约代次校验。页面只持不可移用的绑定；不能自报 session/工具调用。 |
| 页内草稿、当前字段及焦点 | 当前客户端的该请求实例；局部草稿不是已提交答案，不广播给其他端，不写会话日志。关闭页面不等于取消；待答仍在可再次打开。 |
| 接纳与交付证据 | 在原调用的会话分支记录带版本的 Host 条目，按交互/调用关联。持久的是已确认字段、展示标签、历史资产标识及结算/交付状态；不是提交凭证或第二份任务队列。V4 和侧栏只投影。 |

提交沿 V4 `resolveInteraction` 的**严格类型化分支**进入同一 owner；遇到新待答时，在旧 `questionnaireContent`/普通确认逻辑之前分派并独占处理。普通 GUI 的同名 `resolveInteraction`、旧的 `content` 字典和 `session.input` 不能结算新待答。受信宿主确认控件通过已认证端口取得一次性确认凭据，绑定展示过的草稿修订、交互、页面实例与连接代次；凭据不进 iframe，不接受调用方传入的 `trusted:true`。CLI 先核验访问权并按交互、提交键和内容摘要查询是否已结算；只有首次写入才消费确认凭据并复核冻结修订。对此调用串行决定：同键同内容读取已有回执（不需再确认），同键改内容冲突，其他端晚到只得已处理状态。重连只查原键，不换新键重投。承诺“已提交”前记录可恢复证据；若在已接纳与工具收尾之间崩溃，冷读显示已答、未证实交付，不重启子进程或补发模型请求。这里的“已交付”只记录可证明的环节（例如已写回对应的 Pi 工具结果），不把 provider 接受请求当成模型理解了图片；后续请求失败沿用原会话状态。

桌面连续流推送状态；配对 Web 重连用新附件/实例重新鉴权，读同一活动请求或终态，不重放提交。单端断开不结束仍存活的工具。显式取消、停止、撤权、安装换代或会话关闭使原等待失效；旧端迟到无效。若初次打开已经确定没有可用路由则返回不可用，不留下空白待答。Main/relay 只转发，不保存答案。

### 4. 图片经媒体通道，引用分三段

1. **暂存**：插件指定当前字段 ID；宿主在该回答区域提供可获得焦点的图片输入。桌面 `paste`/选图在宿主控件上发生，手机 picker 取手机本机文件。不从 iframe 冒泡推测可信粘贴，也不读系统剪贴板。宿主复用聊天的文件处理与分片事务，不复用 composer 草稿或发送命令；桌面本地路径只能在受信适配器内部处理。
2. **提交**：只由 Host 将当前附件/连接代次、页面实例、交互、字段和草稿修订证明过的 `draftRef` 提升为本次工具可用的 `imageRef`。普通上传成功只证明收到字节，**不能**直接兑换任意 V4 artifact URI 或 `platform.select-file` 引用。Host 检查实际签名、可解码尺寸和配额；首期 PNG/JPEG/WebP，最多 8 张/调用，单张不高于 V4 `attachmentMaxBytes`，整次不高于 `attachmentUploadMaxStagedBytes`，解码限制另按像素数在读全图前裁决。后端失败时保留可修正草稿。
3. **历史**：接纳后按会话媒体保留策略关联资产；显示时走正常历史授权读取缩略图，不复活工具用的 `imageRef`。移除、取消、连接丢失、失败上传回收暂存或按既有 TTL 清理；重连不能沿用旧上传句柄，同端尚有原文件可由用户重新确认恢复，无原文件则提示重选。不能从另一端带回私有草稿。普通 GUI 帧、插件 JSONL、待答快照和诊断日志不携带原图/base64/本地路径；不另存一份 Pi 已按原有策略保存的模型媒体。

### 5. 返回真实图片，而不是把引用写进提示词

扩展新工具结果适配器（**不**更改旧插件的 wire 版本）：`{type:"result",text}` 在新交互有已提交图片时，由 Host 按字段顺序加上真实标签和图片；`{type:"result",content:[{type:"text",text}, {type:"imageRef",fieldId,ref}, ...]}` 则显式控制顺序，两种形状互斥。显式形状须恰好覆盖已确认图片，逐项验证字段与所属调用；不合法整次失败，不自动补图。支持仅含图片的结果。解析时保留字段上下文（模型图片块本身无字段 ID，必要时插入已确认的字段标签），调用原 Pi 工具结果管线并沿用现有图片规范化；不另造用户输入、模型调用或 provider 转换器。

首版严格保序，不改第三方 Pi SDK。只在当前实际编码路线经验证保留原工具调用关联与各字段图文次序时允许图片；模型标了视觉、GUI 能传图，或者请求里出现了图片，都不足以作为证明。已核验的 Pi AI 1.7.0 OpenAI Responses 会归并全部文字，Chat Completions 把图片转到独立用户项，两者本期仅文字可用。其他路线未经验证同样不开。这里指供应商的工具结果归属：例如带原 `tool_use_id` 的原生 `tool_result` 容器不是独立的用户提问。

接纳前和交付前检查实际模型图片输入能力。接纳前不支持或未知：不消费提交，允许用户取消或显式改作符合字段规则的文字答复。接纳后不可用：保留答案事实并标记本工具交付失败，不谎报已读。验收在真实 Pi 消息编码后捕获**受控 provider 的请求**，不仅检查插件返回值或聊天预览。

### 6. 历史与默认问卷各走合适的只读展示

新卡片直接从 Host 的版本化摘要展示，即使插件返回任意语言或已卸载也不执行插件代码。旧问卷的英文兜底只用于原兼容路径，不作为新记录的解析器。默认问卷仅在长文字展示层使用聊天中已有的安全 Markdown 子集；短标签/用户自由输入仍为纯文本。禁止原始 HTML、远程图片主动加载与本地资源打开；不把渲染后的字符串用作旧问卷的回执键。若旧历史没有预览或图片，不补造。桌面键盘操作、窄屏长表格/代码、缩略图移除及明暗主题使用现有设计令牌和本地化文案。

## Risks / Trade-offs

- **插件页假冒“已提交”** → 外层宿主确认展示具体字段和图片；脚本只能更新草稿，不能提交、打开他端文件选择器或改变冻结的内容。
- **显示等待与实际工具脱节** → 以真实调用 ID/安装代次绑定，不走按名字映射或 GUI 的全局当前实例；竞争/重连/撤权都由同一 owner 处理。
- **断开后继续用临时票据，或上传成功但回执丢失** → 连接级上传与会话级已提交记录分开；恢复先查回执，同一键不重投。媒体提升失败不先宣告接纳；资产已创建但无持久答案的孤儿交回既有回收机制。
- **图片因规范化变糊，或看似成功实未送达** → 用含小字、不同内容的图对照实际请求；关闭缩放验证原始一致，开启缩放验证像素内容仍可辨识，而不要求有损重编码哈希不变。
- **兼容层被误用为授权** → 旧 Host 不认识新贡献时允许明确报不支持，不承诺混合包在所有旧版都可安装；已有 v2 包原样可用。只读工具策略、普通 GUI 表单、人工决定及工具权限沿原契约，均不因提交业务答案而放宽。

## Migration Plan

先落契约和不可用探测，再接通同一 owner、受控媒体与两个工具适配器；实际处理器、授权、双端路由和模型适配完整后才报告可用。用中性的评审取证插件示例验证，不发布或改写 Ask Me。默认问卷排版可独立上线/回退。停用新能力时拒绝新调用、结清或中断在途调用、保留已提交的历史只读摘要与资产；不删除历史，也不把新格式降级成 v2 重问。

### 实施细节：上传和确认的所有者

桌面与配对 Web 必须计算同一种 SHA-256；普通局域网 HTTP 不一定有 WebCrypto，因此缺少 `crypto.subtle` 时复用当前依赖树已有的 SHA-256 实现，不省略校验、不向插件暴露字节。请求开始时预留整张图的张数和字节，至移除、过期、失败或接纳才释放；已上传与未完成分片共用一次调用的预算。重开页面不恢复旧引用；宿主提示重新选图。截图解码校验不依赖宽高比，不改变模型收到的原图。

上传键由 Host 绑定到活动页面实例和字段后才可使用；复用分片校验器与会话附件写入/读取，不接受外部传入的资产地址。只接受单帧 PNG、JPEG、WebP；解码前最长边 8192、至多 1600 万像素，同时存在的上传和已暂存图计入单调用预算。暂存与模型交付均复核活动授权。确认票据永不发给 iframe；客户端重试沿用用户已审阅的提交键而不重放一次新的用户动作。历史只保存只读资产标识，不复活答题能力。
