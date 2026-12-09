// PiCode Protocol v4 —— 数据模型草稿。
//
// 本包纪律：只放 schema 类型 + 纯函数
// （coalesce/conflation/apply），运行时（通道层缓冲、订阅注册表、调度）一律不进本包。
// 与旧 packages/shared/src/picode-protocol 并存。
export * from "./core.js";
export * from "../background-bash-output.js";
export * from "./rows.js";
export * from "./subagentSettlement.js";
export * from "./toolDisplay.js";
export * from "./snapshot.js";
export * from "./attachment-ref.js";
export * from "./ssh-chat-attachment.js";
export * from "./attachment-faults.js";
export * from "./delta.js";
export * from "./coalesce.js";
export * from "./profiles.js";
export * from "./apply.js";
export * from "./transport.js";
export * from "./wire.js";
export * from "./wire-codec.js";
export * from "./wire-reassembly.js";
export * from "./wire-assembler.js";
export * from "./wire-fault.js";
export * from "./sessions-index.js";
export * from "./session-run-phase.js";
export * from "./workspace-config.js";
export * from "./command.js";
export * from "./shared-context-ref.js";
export * from "./shared-context-import.js";
export * from "./input-intent.js";
export * from "./plugin-context-submission.js";
export * from "./forward-prompt.js";
export * from "../picode-protocol/native-plugin-execution.js";
export * from "../picode-protocol/native-plugin-tool-interaction.js";
export * from "./submission.js";
export * from "./fork.js";
export * from "./controller.js";
export * from "./workspace-hook-review.js";
export * from "./cuaPermission.js";
export * from "./turn-usage.js";
export * from "./turnLifecycle.js";
export * from "../picode-protocol/native-plugin-page.js";
export {
  zcodeNativePluginDirectoryChangedParamsSchema,
  zcodeNativePluginDirectoryChangedResultSchema,
} from "../picode-protocol/native-plugin-gui.js";

export {
  executionOutputPreviewSchema,
  type ExecutionOutputPreview,
} from "../execution-output-preview.js";

export { bashOutputDisplaySchema } from "../bash-output-display.js";
export { modelSelectionSchema, type ModelSelection } from "../model-selection.js";
export { activePluginModeSchema, type ActivePluginModeRef } from "./session-config.js";
