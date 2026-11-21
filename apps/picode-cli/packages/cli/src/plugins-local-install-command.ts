import { formatJson } from "@picode/core";
import type { GlobalOptions, RunContext } from "@picode/shared-types";
import {
  formatDiagnosticJson,
  formatDiagnosticLines,
  formatInstalledPluginJson,
  writeWarnings,
} from "./plugins-command-format.js";
import {
  baseOptions,
  hasErrors,
  resolveDep,
  type PluginsCommandDependencies,
} from "./plugins-command-shared.js";

/**
 * `picode plugins install-local <path>`：只读本机 ZIP/插件目录，
 * 不经市场目录、HTTP 或公网。
 */
export async function runInstallLocalCommand(
  ctx: RunContext,
  options: GlobalOptions,
  deps: PluginsCommandDependencies,
  path: string,
): Promise<number> {
  const result = await (await resolveDep(deps, "installLocalPlugin"))({
    ...baseOptions(deps),
    path,
  });
  const failed = hasErrors(result.diagnostics);
  if (options.json) {
    ctx.stdout.write(
      formatJson({
        path,
        ok: !failed,
        installed: result.installedPlugins.map(formatInstalledPluginJson),
        dependencyClosure: result.dependencyClosure,
        diagnostics: result.diagnostics.map(formatDiagnosticJson),
      }),
    );
    return failed ? 1 : 0;
  }
  if (failed) {
    ctx.stderr.write(
      `Failed to install plugin from ${path}\n${formatDiagnosticLines(result.diagnostics)}`,
    );
    return 1;
  }
  for (const plugin of result.installedPlugins) {
    const version = plugin.version ? ` (${plugin.version})` : "";
    ctx.stdout.write(
      `Installed plugin ${plugin.id}${version} [${plugin.enabled ? "enabled" : "disabled"}]\n`,
    );
  }
  writeWarnings(ctx, result.diagnostics);
  return 0;
}
