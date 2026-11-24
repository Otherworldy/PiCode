/** Report constants shared by the fixture verifier and its documentation. */

export const EXPECTED_UNAVAILABLE = ["app.client.read"];

export const MISSING_PRODUCT_SLICES = [
  "project.menu: not wired in the product; this ZIP only uses project.row.",
  "Session history user selection and incremental delivery remain outside this fixture's coverage.",
  "app.client.read product availability: the app.page mount exists, but the SDK catalog still reports available=false.",
  "app.page writes and host preference writes from the isolated page: not provided; shared preferences are written only through the settings.section action.",
  "OpenSpec 5.1 is not closed by packaging evidence; this harness does not run Electron or paired Web.",
];

export function selectorsFor(pluginId) {
  return {
    install: {
      localFile: '[data-testid="picode-plugin-install-local-file"]',
      reviewDialog: '[data-testid="picode-plugin-install-review-dialog"]',
      reviewGrant: '[data-testid="picode-plugin-install-review-install-grant"]',
      reviewUiCapability: '[data-testid="picode-plugin-install-review-ui-capability"]',
    },
    appPage: {
      launcher: '[data-testid="native-plugin-page-launcher"]',
      item: `[data-testid="native-plugin-page-item:${pluginId}/page"]`,
      view: '[data-testid="native-plugin-page-view"]',
      frame: '[data-testid="native-plugin-page-frame"]',
      close: '[data-testid="native-plugin-page-close"]',
    },
    sessionPanel: {
      launcher: `[data-side-pane-open-tab-item="native-plugin-panel:${pluginId}/session-panel"]`,
      pane: '[data-testid="native-plugin-panel-pane"]',
      content: '[data-testid="native-plugin-panel-content"]',
      nativeView: '[data-testid="native-plugin-ui-view"]',
    },
    capsule: {
      entry: '[data-testid="native-plugin-capsule-entry"]',
      entryItem: `[data-capsule-entry="native-plugin-capsule:${pluginId}/capsule-entry"]`,
      body: '[data-testid="native-plugin-capsule-body"]',
      // 正文用入口声明的正文贡献 ID 而不是入口自己的 ID（Host 举证后才回报）。
      bodyContribution: `[data-capsule-contribution="native-plugin-capsule:${pluginId}/capsule-body"]`,
      nativeView: '[data-testid="native-plugin-ui-view"]',
    },
    projectRow: {
      list: '[data-testid="project-catalog-members"]',
      section:
        '[data-testid="project-catalog-members"] [data-testid="native-plugin-workspace-section"]',
      nativeView: '[data-testid="native-plugin-ui-view"]',
    },
    settingsSection: {
      section: '[data-testid="native-plugin-settings-section"]',
      nativeView: '[data-testid="native-plugin-ui-view"]',
      form: '[data-testid="native-plugin-ui-form"]',
      hostPreferences: '[data-testid="native-plugin-settings-host-preferences"]',
    },
    userConfig: {
      panel: '[data-testid="plugin-store-config"]',
      regionInput: '[data-testid="plugin-store-config-input"][data-config-key="region"]',
      tokenInput: '[data-testid="plugin-store-config-input"][data-config-key="token"]',
      save: '[data-testid="plugin-store-config-save"]',
    },
  };
}
