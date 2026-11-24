export const nativePluginPanelModule = {
  id: "native-plugin-panel",
  requires: ["ui", "native-plugin-ui", "shared"],
  provides: ["native-plugin-session-panel"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
