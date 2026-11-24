/**
 * 贡献类型与校验器的唯一实现已经移到公开作者 SDK `@picode/plugin-sdk`：
 * 宿主与外部作者共用同一份类型、目录和纯校验器，避免两份口径漂移。
 * 这里只保留既有导入路径（`@picode/contracts`）的再导出。
 */
export * from "@picode/plugin-sdk";
