// OpenSpec `add-native-plugin-platform` 3.4「Live session updates and attachments」的隔离投影适配器入口。
//
// 范围（本适配器只做这一段，不做任何公开装配）：
// - 只经权威持久读口取数（`SessionStorePort.getSession` + `messages`），因此活会话与
//   「会话未加载」的冷历史共用同一投影；不 resume Agent、不建 runtime record、
//   不读取物理路径、不启动插件进程。
// - 可见范围与 3.3 历史一致：只投影 `realUserInput` / `visibleAssistant`，活跃分支由
//   会话自身 rewind 事实决定，复用 `selectActiveConversationBranch`。
// - 附件元数据、预览、字节及工具参数/结果各自是独立的授权 seam；附件与工具引用是
//   本模块签发的不透明绑定引用，读取时重新从投影证明来源，插件不能提供路径、mime 或上限。
// - 读取前、投影后交付前、异步读取完成后都复核授权，读取期间撤权不会交付字节。
// - `metadata.pluginPrivate[pluginId]` 只放行读取插件自己的切片；宿主诊断、provider
//   上下文与其他插件的私有字段不会进入 DTO。
//
// 本模块没有任何 capability catalog / availability 声明：3.4 的实现尚未接入公开目录，
// `supported` 继续保持 false。授权判定属于 Host 的 native-plugin authority 绑定，
// 由调用方注入独立的 `authorize` seam。
//
// 文件划分：引用编解码在 `plugin-session-content-refs`，共享视图与授权复核在
// `plugin-session-content-shared`，附件与工具投影分别在同目录的 attachments/tools。
export {
  PluginSessionContentError,
  type PluginSessionContentAuthorizationRequest,
  type PluginSessionContentAuthorize,
  type PluginSessionContentErrorCode,
  type PluginSessionContentOptions,
  type PluginSessionContentTarget,
} from "./plugin-session-content-shared.js";

export {
  PLUGIN_SESSION_CONTENT_MAX_ATTACHMENTS_PER_MESSAGE,
  listPluginSessionMessageAttachments,
  readPluginSessionAttachmentBytes,
  readPluginSessionAttachmentPreview,
  type PluginSessionAttachmentChunk,
  type PluginSessionAttachmentContentPort,
  type PluginSessionAttachmentKind,
  type PluginSessionAttachmentMetadata,
  type PluginSessionAttachmentOwner,
  type PluginSessionAttachmentReadInput,
  type PluginSessionMessageAttachments,
  type PluginSessionMessageContentInput,
} from "./plugin-session-attachments.js";

export {
  PLUGIN_SESSION_CONTENT_MAX_TOOL_CALLS_PER_MESSAGE,
  PLUGIN_SESSION_CONTENT_MAX_TOOL_INPUT_CHARS,
  PLUGIN_SESSION_CONTENT_MAX_TOOL_RESULT_CHARS,
  listPluginSessionMessageToolCalls,
  findPluginSessionToolCallProof,
  readPluginSessionToolInput,
  readPluginSessionToolResult,
  type PluginSessionMessageToolCalls,
  type PluginSessionToolCallProof,
  type PluginSessionToolCallMetadata,
  type PluginSessionToolCallStatus,
  type PluginSessionToolInput,
  type PluginSessionToolReadInput,
  type PluginSessionToolResult,
} from "./plugin-session-tools.js";
