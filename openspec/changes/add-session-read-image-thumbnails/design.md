# Design

## Context

- `packages/ui/src/ToolCallBlocks/renderers/read.tsx` 的 `ReadToolCallBlock` 通过 `buildReadSummary` 生成文件名/路径；`ReadFileChip` 已有文件图标、文件名和点击按钮。读取行的 `canToggle=false`、`content=null`，所以应改摘要而非展开区。Explore/Agent 的折叠摘要也复用这个 chip。
- `packages/ui/src/v4/toolCallRowAdapter.ts` 把 V4 的 `success` 映射为 `completed`；失败、停止、审批中都有独立状态。以成功状态作门槛，不以「不在运行」代替成功。
- `PreviewPane.tsx` 对 `type: "file"` 使用 `inferImageMediaType`，排除走专门查看路径的 SVG，再调用工作区的 `fileService.readMediaPreview`。`packages/services/src/file/fileService.ts` 的实现是有上限的**整文件读取**：默认 4 MiB，返回 MIME 和裸 base64，不是服务端缩略图接口。`sshWorkspaceFileService.ts` 里的这一方法明确不支持。

## Goals / Non-Goals

- 图片来源、路径和点击目标必须一致；预览仅是 UI 派生数据。已有文件查看能力是上限，不为自动取图扩大访问权。
- 不持久化「当时读到的图」，不监听每张图的文件变化，不新增压缩服务或下载通道，不改变会话行结构、分组规则及现有侧栏行为。

## Decisions

### 1. 在具体读取行启用，共用一个点击目标

仅由真实 `ReadToolCallBlock` 给 `ReadFileChip` 提供缩略图。展开分组后使用同一渲染器；折叠的 Explore/Agent 组头只传原摘要，不因它复用 chip 就后台读取。直接在 chip 里无条件加载会同时影响这些组头和没有工作区服务的展示面。

同一个按钮在开启时只放小图；关闭时在文件名前复用原有 `FileDisplayIcon`。图标取自应用内置的文件类型素材，不读取工作区图片。图片的目录副标题和路径 title 与开关无关，均不渲染；非图片维持原样。不新增按钮或 Tab 停靠点。沿用 `onOpenCodeViewer({ type: "file", ... })`，点击图片不会冒泡触发组头。图像用空 alt，按钮保留完整文件名的可访问名称和可见焦点，不把完整路径作为悬停提示。未提供现有文件入口时不伪造新入口。

预览槽建议 56 × 40 CSS px、不收缩，图像 `object-fit: contain`。首次渲染即提供非零图位供可见性观察；加载前不闪现文字，失败时显示图片不可用图标。关闭时允许文件名截断，不恢复目录文字。不要改通用 `ToolLayout` 的行高，或套用 Markdown 图片的大卡片/灯箱样式。

### 2. 从同一文件目标派生小图和侧栏操作

在真实 Session 时间线注入一个可选的、稳定的图片读取能力，绑定 pane 所属 Workspace ServiceProvider 的 `fileService`。可通过 `ConversationRowRenderContext` 随普通行、分组及嵌套 `ToolCallBlock` 传入；呈现组件不从全局 active tab 再选 Host。没有注入的预览面保持旧行为，公开分享、无绑定的只读内容与审批预览不获得能力。不能仅凭有 `onOpenCodeViewer` 就推断有文件读取授权。

`buildReadSummary` 继续负责显示；对于具备可信调用路径的成功文件行，将文件源解析**一次**供两个入口共用。绝对路径保留所属 Host；相对路径用工具的有效 cwd，常规工作区读取使用该次读取所属工作目录。用现有路径工具处理 Windows 盘符、分隔符和已有的 URI 转义语义；历史行若不能确定基准，就保留原 chip，不在进程 cwd、当前草稿 worktree 或其他 Host 试探。不要从 title、自由文本里的链接或任意 URL 猜路径。复用并按需提取侧栏的**栅格图片**判定，不另建扩展名表。打开时携带同一解析路径及已有 `workspacePath / workspaceIdentity / workspaceRemoteSessionId` 文件源字段。

### 3. 可见才取图，作用域失效即丢弃

所有者及事件顺序：

```text
V4 Read(success) --> SessionPane (workspace / remote / session)
                          |
                          v
                  visible ReadFileChip --> owning Host: readMediaPreview(path)
                          ^                              |
                          +----- matching scope only <---+
                          |
                click or key --> existing file preview (same target)
```

- 成功、路径/格式、能力都满足后观察行在会话滚动区内是否相交；仅挂载或虚拟列表 overscan 不算可见。观察目标用有固定尺寸图位的按钮，不依赖文件名或图片先出现。进入视口才发 RPC；折叠、离屏且尚未发出的请求不启动。仅给 `<img>` 加 `loading=lazy` 无法延迟发起 RPC。
- 沿用媒体预览默认 4 MiB 限额，不请求更高上限。一个 pane 内最多同时取两张图；同目标的并发请求合并，已离屏的等待项丢弃。只在已挂载的行保留展示结果，在途合并表随请求结算移除；不建跨会话、跨翻页的成功结果缓存。
- 在途身份至少绑定 `workspaceIdentity?.trim() || workspacePath`、远端连接/服务实例、会话及解析路径；行的接收端另核对调用身份。切换目标、重连换服务或卸载即使旧响应失效，旧图不得在新作用域闪现。已发出的文件 RPC 不假设支持取消；释放观察和订阅，忽略迟到结果，不用延时猜测加载完成。
- 校验返回的图片 MIME，与 base64 组成合法 data URL；解码成功再展示。读取失败、超限、断连、unsupported 或解码失败均不展示坏图，以无文字的不可用图标保留原按钮；同一挂载/目标失败后不因重渲染循环重试。重新进入会话或连接恢复后可重新读取当前文件。

## Risks / Trade-offs

- **小图显示尺寸不等于传输尺寸** → 复用既有接口避免新增 Host/协议版本依赖；首版接受有大小上限的原图传输，以可见性、并发和单文件预算控制开销。若要让超限图片也有缩略图，应另提 Host 缩放能力，而非增大限额。
- **文件可能已改动、移动或删除** → 历史图表示本次预览时的文件，已挂载行不保证实时刷新；侧栏始终按原动作打开文件。小图和文件名都复用原有预览入口。
- **同路径不同来源、无预览能力的远端** → 保持显式工作区身份，远端等待或断开时不回退本地。Desktop 连续更新与配对 Web 重连回放分别验收；SSH 适配器不支持时验收无文字的不可用状态，而不是要求它出图。
- **图片加载导致虚拟行跳动** → 可见且具备资格时使用固定大小的槽，不在解码前后两次改变成功行尺寸；失败替换为不可用图标。验证滚动历史时不抢回底部、不改变分页或组的展开状态。

## Migration Plan

`showReadImageThumbnails` 使用应用设置服务持久化，缺项默认开启，无需迁移旧设置或升级文件 Host。常规设置写入 → 设置快照刷新 → 会话提供或收回自动取图能力；文件目标的解析与手动预览始终保留。首次设置快照尚未就绪时不发自动图片请求。回退时移除 UI 注入及行内图位，历史记录、工具结果和原文件预览入口不受影响。
