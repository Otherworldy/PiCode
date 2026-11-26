/**
 * native-plugin-gui 模块清单（architecture-governance managed 模块）。
 * UI 层：统一原生插件 GUI 客户端宿主，层序 domain → app(store) → ui(components)。
 * 行为边界见本模块 CONTRACT.md。
 */
export const nativePluginGuiModule = {
  id: "native-plugin-gui",
  requires: ["ui", "services", "shared", "rpc", "native-plugin-ui", "native-plugin-page"],
  provides: ["native-plugin-gui-host"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
