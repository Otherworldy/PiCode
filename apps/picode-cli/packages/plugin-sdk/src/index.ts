/**
 * PiCode 原生插件作者 SDK（`@picode/plugin-sdk`）。
 *
 * 唯一职责：发布清单贡献类型、原生 UI 契约目录、动作/能力/事件类型、Authoring API 与纯校验器。
 * 不依赖任何私有运行期包，可在 PiCode 工作区之外独立安装使用；
 * 宿主 `@picode/contracts` 从这里再导出同一份实现，避免作者与宿主口径分叉。
 */
export * from "./contributions/index.js";
export * from "./gui.js";
export * from "./manifest.js";
export * from "./native-ui/index.js";
export * from "./workspace/index.js";

export * from "./model-object.js";
export * from "./tool-interaction.js";
