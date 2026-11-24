/**
 * native-plugin-page 模块清单（architecture-governance managed 模块）。
 * UI 层：原生插件包内隔离页面的客户端宿主，层序 domain → ui。
 * 行为边界见本模块 CONTRACT.md。
 */
export const nativePluginPageModule = {
  id: "native-plugin-page",
  requires: ["ui"],
  provides: ["native-plugin-page-host"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
