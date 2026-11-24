/** 依赖声明与 architecture-policy.yaml 保持一致；对外只暴露 index.ts / contract.ts。 */
export const pluginSessionMetadataModule = {
  id: "plugin-session-metadata",
  requires: ["services", "shared"],
  provides: ["plugin-session-metadata"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
