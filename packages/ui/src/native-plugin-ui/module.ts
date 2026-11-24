/**
 * native-plugin-ui 模块清单（architecture-governance managed 模块）。
 * UI 层：插件声明的宿主组件渲染器，层序 domain → components。
 * 行为边界见本模块 CONTRACT.md。
 */
export const nativePluginUiModule = {
  id: "native-plugin-ui",
  requires: ["ui"],
  provides: ["native-plugin-ui-view"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
