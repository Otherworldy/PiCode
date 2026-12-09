# 桌面 SSH 聊天附件的读取端与文件归属

## Context

动机见 [proposal.md](proposal.md)。以下是源码证据，不是用户机器上的 SSH 实测结果：

| 环节 | 当前行为与断点 |
| --- | --- |
| 桌面 Host | `packages/desktop/src/host/index.ts` 的 SSH 分支直接进入 `createSshLocalConnectionHandle`：复用本机 Agent，替换文件等服务，却继承了本地附件服务；WSL/Docker 走另一个分支并注册远端暂存服务。 |
| 本机文件选择 | `createChatComposerPathAttachment` 只有路径，大小初值为 0；拖入的文件通常也能取得路径。无路径截图走 `attachmentPut`；通用无路径文件的序列化不保证保留二进制原文。 |
| 聊天框 | `useComposerAttachments` 见到远端身份即等候连接并调用 `stage`，收到 `staged:false` 即失败。`createLocalPromptAttachmentTransferService` 恰好只返回本机路径和 `staged:false`。这个拒绝对真正的远端 Agent 是正确的。 |
| 实际消费 | `pi-host/src/prompt-images.ts` 用本机文件系统读图；文本最多读 64 KiB，非文本只提供路径。这意味着简单放开检查只能修好部分文件；把所有引用都替换成远端路径又会让本机图片读取失败。 |

## Goals / Non-Goals

一个附件只做一次读取端选择，发送、排队消费和预览使用同一份已准备的内容。**「按需」在附件准备时确定**：依现有模型输入规则需要完整文件路径即暂存，不等模型发出工具调用后才拦截或重写命令。

不建第二套消息队列，不恢复远端 PiCode Server，不增加「同步到项目」按钮。SSH 文件树拖拽或 `@` 引用本来就在远端，不当作桌面上传。图片支持和压缩、其他客户端的权限均不在此变更内。

## Decisions

### 1. 连接决定能否准备附件；会话决定怎样消费

由窗口 Host 的真实连接及端口装配决定路由。在 SSH 连接的桌面端口上装配专用的 `IPromptAttachmentTransferService` 适配器：绑定 registry 中的目标、连接代次、`workspaceIdentity`、`remoteSessionId`，经当前连接的 Agent 服务委托给拥有 `sessionId` 的本机 CLI。不要仅给所有共享此服务集合的端口注册一个可读桌面路径的公共方法。CLI 验证本会话的 SSH 执行上下文；Renderer 提供的 identity 或路径不能决定连接、权限或主机。

扩展现有 stage 回执，新增显式的「已准备的 SSH 会话引用」分支；仅当前匹配的桌面 SSH 路由可接纳它。老式远端结果仍然必须 `staged:true`。没有就绪连接或会话时保留草稿等待；不认识的能力/结果明确失败，不将 `staged:false` 改名报成功。**不选**在 UI 解析 `remote:ssh:` 并直接标记 ready：这既不证明归属，也解决不了远端工具的路径。

### 2. 两种来源汇入同一准备策略

- **带磁盘路径**：沿用原生选择/外部拖放的 Host 传输入口，由受信桌面路由打开文件，取实际大小，不信任 Renderer 上报的 0。路径只在本机使用；不在 Renderer 整文件读 base64，不借此赋予配对端或插件传任意桌面路径的能力。
- **只有字节**：保留 V4 的 begin/chunk/commit、总量及校验和限制。该桌面 SSH 路由上的无路径截图，以及确实有完整 `File` 的无路径文件，在 commit 得到完整字节后进入同一准备策略；不要把普通二进制走旧的仅文本序列化，也不拿截断的预览去上传。无完整来源或超出现有输入限制直接报错。
- **分类只在消费端维护一份**：从 Pi Host 已有的文本识别和 64 KiB 边界抽出共享判断给准备与 prompt 构造使用，不在 UI 或平台服务另写 MIME 名单。图片经既有图像管线；可完整内联的文本只发文件名与正文。较长文本保留现有长度的预览，并用远端路径提示如何读全文；ZIP 等其他支持的文件只给文件名和远端位置，不把字节当文本。不将桌面绝对路径写入给模型的工具指引。

### 3. 一个对外引用，两个不同用途的位置

沿用 `AttachmentRef { ref, fileName, mime, bytes }` 的协议结构，不用 `previewRef` 夹带工具路径。SSH 新流程的 `ref` 是**会话签发的不透明标识**，不是任一端可以直接打开的路径。拥有会话的 CLI 在私有附件目录记录该标识到「本机受管内容、可选远端工具位置、目标身份、实际大小与准备状态」的映射；需要保留的本机内容按同一操作固定，进队后不依赖用户原文件仍在原位。Host 传输适配器只转发进度/取消，不再建第二份资产索引。旧附件引用保持可读，不迁移或扫描历史消息。

在现有 `mapAttachmentRefsToTurnAttachments` 的 hosted 路径加入会话解析：图片和文本预览读本机受管内容；远端工具路径只用于模型的文件说明，**绝不交给本机 `readFile`**。即时发送、首条输入、排队提升及撤回/编辑复用这一解析边界。canonical intent、历史行和附件预览保留原 `ref`（不被 `promptAttachmentRefs` 换成磁盘路径）；先经既有会话/行归属校验再读本机副本。未签发、已过期或跨会话引用不能被通用 URI/路径分支兜底。**不选**同时把两个绝对路径放进公共消息：旧客户端不能分辨语义，也会扩大路径泄露范围。

### 4. 只为工具文件执行 SSH 写入

使用本会话已验证的 `SshRemoteSpec`；复用 `packages/shared/src/node/sshRemoteCommands.ts` 的 `spawnScp` 传二进制、`runSsh` 做目录和提交操作，继承既有别名、代理和认证。不能使用只收 UTF-8 字符串的 `writeSshFileContent`，也不能照搬仅适配 POSIX 的远端清理脚本。

在远端用户私有、项目外的 PiCode 临时根下，以不含路径内容的工作区/会话命名空间和随机操作 ID 分目录。文件名仅作受限显示名；校验根目录和所有权，防止路径穿越、链接替换和同名覆盖。按已探测的 POSIX/Windows 平台建立用户私有权限。由本机受管源复制到同目录临时名；子进程成功且字节数核对后原子改名，才发布远端绝对路径。错误、取消或连接换代不发布半成品。没有真实字节进度时只报告阶段，不伪造百分比。不要把字节、原路径或凭据写进诊断日志。

### 5. 接纳而不是 UI 回执移交所有权

```text
Desktop composer --> scoped Host --> owning local CLI: prepare(operation)
                                      |-- image / small text: local content
                                      +-- tool file: SCP partial --> verify --> rename
Desktop composer <-- ready(ref) -----+
Desktop composer --> existing send / CommandInbox --> accept once, pin ref
                                                     +--> Pi prompt / SSH tool
Desktop composer <-- ACK or query existing command --+
```

草稿按 `workspaceIdentity?.trim() || workspacePath` 与 composer scope 隔离；操作另绑定会话、可信连接代次与 operationId。同一操作重试去重；冻结本次提交的附件集合。拒绝迟到回执，并在原 owner 上清理，不能拿新连接去删旧目标的文件。CLI 在原命令的接纳边界固定引用；UI 的 adopt/cleanup 是幂等通知，不是判定「是否已发送」的事实源。丢 ACK 用既有命令查询，不补发。

STDIO 调度不能让慢 SCP 占住普通命令队列：SSH 私有准备/释放和已预留的 SSH 字节提交按操作并发，仍在会话所有者内核验端口、预留票据和并发上限。普通消息的接纳、其他 V4 上传及工作区变更保持原有顺序。

移除/取消清理未接纳资产；断连遗留物在同一受管根下限时回收（未接纳孤儿沿用 24 小时回收窗口）。已接纳的映射随会话保存，排队或运行中不得按文件年龄误删；会话删除并释放引用后回收。重连先证明同一工作区和会话，过期的引用明确不可用，不能回退到同名路径。清理不得触及用户原文件、项目文件或另一会话。

## Risks / Trade-offs

- **原件在准备中变化、远端满盘或没有可用的 scp** → 用同一份本机快照作预览及传输源；在准备阶段报可重试/移除的错误，不把缺失路径当作成功。快照增加本机临时空间，但避免模型预览与远端原件不一致。
- **UI、Host 和 CLI 分别升级** → 通过已有握手机制宣告版本化的 SSH 附件准备能力，按真实连接核验；新端对旧端显式不支持。无新能力的路径保持原规则，不影响无附件消息。私有命令及回执在共享协议定义严格运行时校验。
- **大附件、同名目录、不同远端系统** → 大文件不挤进普通消息帧；用带空格/中文的名字、二进制校验、同路径双连接及 POSIX/Windows 脚本边界验证。真实 SSH 与替身结果分开记录。

## Migration Plan

无用户配置或历史数据迁移。先使 Host/CLI 可识别并验证新引用，再由能协商到该能力的桌面端发起，其他路由不启用。回退时先停止签发新引用；保留已发引用的只读解析与在途队列消费，待引用释放后再移除写入和清理逻辑。
