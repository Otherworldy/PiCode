# 原生插件兼容回归

| 场景 | 结果 |
| --- | --- |
| 外部 `picode-ask-me` v0.2.0 ZIP | 真实安装并授权。Pi 会话注册直接 Host 工具，等待结构化回答，投影问卷，支持取消。测试断言未连接插件 MCP 服务 |
| 同时声明原生能力和普通 MCP | 原生 `ask` 与 `status` 保持直接注册，普通 MCP 工具独立装配 |
| 原生 `status` | 两种传输配置均验证状态投影、替换与释放 |
| 旧配置与客户端 | 原生页面服务仅在支持的连接装配，协议回归覆盖可选字段、无页面 API 的旧客户端和附件换代 |
| 无 MCP 原生 UI | 真实双渲染器 ZIP 通过安装预检、runner 回执与 Electron、配对 Web 场景 |

## 复验

```bash
PICODE_ASK_ME_PLUGIN_ZIP=/path/to/picode-ask-me-0.2.0.zip pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-host-api.test.ts
pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-{tools,runtime-runner}.test.ts apps/picode-cli/packages/adapters/src/plugins/contributions.test.ts apps/picode-cli/packages/bootstrap/src/plugins-local-install.test.ts
pnpm exec tsx --test apps/picode-cli/packages/pi-host/src/native-plugin-capabilities.integration.test.ts apps/picode-cli/packages/pi-host/src/native-plugin-ui-runner{,-wire}.test.ts
pnpm exec vitest run --exclude '**/.worktrees/**' packages/client/src/remoteServiceAccess.nativePluginPages.test.ts packages/web/src/mobileRemoteReconnect.test.ts packages/desktop/test/windowHostAttachmentRegistry.test.ts packages/desktop/src/host/nativePluginPageRoutes.test.ts packages/desktop/src/main/mobileRemoteNativePluginPages.test.ts packages/shared/src/picode-protocol/native-plugin-{panel,page}.test.ts
pnpm --dir packages/ui exec vitest run src/native-plugin-ui src/native-plugin-panel src/native-plugin-page src/native-plugin-sections src/settings/pluginConfigPatch.test.ts
```

外部 `ask` ZIP 用例 1 项通过。安装、原生工具与 runtime 装配 43 项通过。Pi Host 69 项、附件／协议与重连 44 项、共享 UI 199 项通过。

产品证据见 [双渲染器 ZIP 验收](dual-renderer-zip-acceptance.md)。开发入口与旧 MCP Apps 的支持范围见 [原生插件能力](../../../docs/picode-native-plugin-capabilities.md) 和 [UI Plugin 指南](../../../UI_PLUGIN.md)。
