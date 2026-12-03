// 设置页插件管理薄服务实现——plugins/* 旧协议词的唯一 host 侧消费点。
// 插件安装/市场/启停的事实源在 zcode-cli 进程（读写 ~/.PiCode 插件目录并热更新
// 运行态），host 无副本，故实现保持 agent 协议往返；收敛价值在 UI 层不再直触
// IZCodeAgentService，词表消费面从 UI 散点收拢到本文件一处。
import { hasMethodNotFoundCode } from "@picode/shared";
import type { IZCodeAgentService } from "../picode-agent/picodeAgent.js";
import type { IPluginManagementService } from "./pluginManagement.js";

interface PluginManagementServiceDependencies {
  zcodeAgentService: Pick<
    IZCodeAgentService,
    | "listPlugins"
    | "getPluginReferenceCatalog"
    | "resolveSuggestedPluginReference"
    | "onDynamicPluginOperationProgress"
    | "getPluginsOverview"
    | "getPluginsOverviewWithSources"
    | "setMarketplaceSourceEnabled"
    | "addPluginMarketplace"
    | "removePluginMarketplace"
    | "updatePluginMarketplace"
    | "installPlugin"
    | "installLocalPlugin"
    | "cancelPluginOperation"
    | "uninstallPlugin"
    | "updatePlugin"
    | "restoreBuiltinPlugin"
    | "configurePlugin"
    | "resetPluginConfig"
    | "validatePlugin"
    | "describePlugin"
    | "setPluginEnabled"
    | "getPluginCapabilities"
    | "grantPluginCapabilities"
    | "revokePluginCapabilities"
  >;
}

export function createPluginManagementService(
  dependencies: PluginManagementServiceDependencies,
): IPluginManagementService {
  const agent = dependencies.zcodeAgentService;
  return {
    listPlugins: (params) => agent.listPlugins(params),
    getPluginReferenceCatalog: (params) => agent.getPluginReferenceCatalog(params),
    resolveSuggestedPluginReference: (params) => agent.resolveSuggestedPluginReference(params),
    onDynamicPluginOperationProgress: (operationId) =>
      agent.onDynamicPluginOperationProgress(operationId),
    getPluginsOverview: (params) => agent.getPluginsOverview(params),
    async getPluginsOverviewWithSources(params) {
      try {
        return await agent.getPluginsOverviewWithSources(params);
      } catch (error) {
        // 只有“方法不存在”才是能力差异：旧 CLI 没有新方法时按旧读方法返回“无来源状态”，
        // 超时、断线、校验失败必须原样上抛，不能被误当成不支持。
        if (!hasMethodNotFoundCode(error)) throw error;
        // 旧 agent：返回不带 marketplaceSources 的同一份 overview，界面据此隐藏开关。
        return await agent.getPluginsOverview(params);
      }
    },
    setMarketplaceSourceEnabled: (params) => agent.setMarketplaceSourceEnabled(params),
    addPluginMarketplace: (params) => agent.addPluginMarketplace(params),
    removePluginMarketplace: (params) => agent.removePluginMarketplace(params),
    updatePluginMarketplace: (params) => agent.updatePluginMarketplace(params),
    installPlugin: (params) => agent.installPlugin(params),
    installLocalPlugin: (params) => agent.installLocalPlugin(params),
    cancelPluginOperation: (params) => agent.cancelPluginOperation(params),
    uninstallPlugin: (params) => agent.uninstallPlugin(params),
    updatePlugin: (params) => agent.updatePlugin(params),
    restoreBuiltinPlugin: (params) => agent.restoreBuiltinPlugin(params),
    configurePlugin: (params) => agent.configurePlugin(params),
    resetPluginConfig: (params) => agent.resetPluginConfig(params),
    validatePlugin: (params) => agent.validatePlugin(params),
    describePlugin: (params) => agent.describePlugin(params),
    setPluginEnabled: (params) => agent.setPluginEnabled(params),
    getPluginCapabilities: (params) => agent.getPluginCapabilities(params),
    grantPluginCapabilities: (params) => agent.grantPluginCapabilities(params),
    revokePluginCapabilities: (params) => agent.revokePluginCapabilities(params),
  };
}
