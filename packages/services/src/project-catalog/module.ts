/** 依赖声明与 architecture-policy.yaml 保持一致；对外只暴露 index.ts / contract.ts / node.ts。 */
export const projectCatalogModule = {
  id: "project-catalog",
  requires: ["services", "shared", "rpc"],
  provides: ["project-catalog"],
  publicEntrypoints: ["index.ts", "contract.ts", "node.ts"],
} as const;
