// 安装写入与安装视图捕获必须共用同一条串行链，实现随视图一起放在 adapters，
// 这里只保留既有导入路径，避免两处各持一份 chains 状态。
export { withPluginStorageLock } from "@picode/adapters/plugins";