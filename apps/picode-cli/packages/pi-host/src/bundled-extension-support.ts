export type PackagePiExtensionJitiFactory = (
  id: string,
  options?: {
    moduleCache?: boolean;
    alias?: Record<string, string>;
    virtualModules?: Record<string, unknown>;
    tryNative?: boolean;
  },
) => { import(path: string, opts?: { default?: boolean }): Promise<unknown> };

export interface BundledPiExtensionSupport {
  createJiti: PackagePiExtensionJitiFactory;
  virtualModules: Record<string, unknown>;
}

/**
 * 未打包运行期返回 undefined，由 `package-pi-extensions.ts` 按磁盘 `node_modules` 解析。
 * CLI 单文件 CJS 打包（`apps/picode-cli/packages/cli/scripts/build.mjs`）会在打包阶段替换本模块，
 * 直接注入随包内置的 `jiti/static` 与 `VIRTUAL_MODULES`，避免在 CJS bundle 中依赖 `import.meta`。
 */
export async function loadBundledExtensionSupport(): Promise<
  BundledPiExtensionSupport | undefined
> {
  return undefined;
}
