import assert from "node:assert/strict";
import test from "node:test";
import { zcodeProtocolMethods } from "@picode/shared";
import { ZCodeProtocolAgentServer } from "./server.js";

test("stdio routes plugin management through strict handlers without starting a session", async () => {
  const server = new ZCodeProtocolAgentServer({
    createZCodeApp() {
      assert.fail("Plugin management must not create a legacy app");
    },
  });
  try {
    const methods = [
      zcodeProtocolMethods.pluginsList,
      zcodeProtocolMethods.pluginsOverview,
      zcodeProtocolMethods.pluginsOverviewWithSources,
      zcodeProtocolMethods.pluginsMarketplaceSetSourceEnabled,
      zcodeProtocolMethods.pluginsMarketplaceAdd,
      zcodeProtocolMethods.pluginsMarketplaceRemove,
      zcodeProtocolMethods.pluginsMarketplaceUpdate,
      zcodeProtocolMethods.pluginsInstall,
      zcodeProtocolMethods.pluginsInstallLocal,
      zcodeProtocolMethods.pluginsSetEnabled,
      zcodeProtocolMethods.pluginsDescribe,
      zcodeProtocolMethods.pluginsUpdate,
      zcodeProtocolMethods.pluginsUninstall,
      zcodeProtocolMethods.pluginsRestoreBuiltin,
      zcodeProtocolMethods.pluginsConfigure,
      zcodeProtocolMethods.pluginsResetConfig,
      zcodeProtocolMethods.pluginsValidate,
      zcodeProtocolMethods.pluginsReferenceCatalog,
      zcodeProtocolMethods.pluginsReferenceCatalogWithCategory,
      zcodeProtocolMethods.pluginsListUiSurfaces,
      zcodeProtocolMethods.pluginsCapabilities,
      zcodeProtocolMethods.pluginsGrantCapabilities,
      zcodeProtocolMethods.pluginsRevokeCapabilities,
    ];
    for (const [id, method] of methods.entries()) {
      const result = await server.handleMessage({ jsonrpc: "2.0", id, method, params: {} });
      assert.ok(result && "error" in result, method);
      assert.equal(result.error.code, -32602, method);
    }
  } finally {
    await server.shutdown();
    server.disposeProjections();
  }
});
