import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ZCODE_NATIVE_PLUGIN_HOST_COMMAND } from "@picode/contracts/plugins";
import type { RunContext } from "@picode/shared-types";

export function isNativePluginHostInvocation(argv: readonly string[]): boolean {
  return argv[0] === ZCODE_NATIVE_PLUGIN_HOST_COMMAND;
}

/** 只加载入口；协议和进程回收由启动本进程的 Host 负责，不复用 CUA 的 MCP 启动器。 */
export async function runNativePluginHostCommand(ctx: RunContext, argv: string[]): Promise<number> {
  const originalArgv = process.argv;
  try {
    const [rawEntry] = argv;
    if (!rawEntry || argv.length !== 1) {
      throw new Error(`Usage: ${ZCODE_NATIVE_PLUGIN_HOST_COMMAND} <entry>`);
    }
    const entryPath = resolve(rawEntry);
    if (!entryPath.toLowerCase().endsWith(".mjs") || !(await stat(entryPath)).isFile()) {
      throw new Error("Native plugin entry must be an .mjs file");
    }
    // 开发态入口可在直接执行时自启；导入时不能触发该分支，避免重复消费 stdin。
    process.argv = [process.execPath, ZCODE_NATIVE_PLUGIN_HOST_COMMAND];
    const entry = (await import(pathToFileURL(entryPath).href)) as { main?: unknown };
    if (typeof entry.main !== "function")
      throw new Error("Native plugin entry does not export main()");
    process.argv = [process.execPath, entryPath];
    await entry.main();
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // 停止调用时父进程可能已经关闭管道，不让迟到的 EPIPE 覆盖退出原因。
    const ignoreClosedPipe = () => undefined;
    ctx.stdout.once("error", ignoreClosedPipe);
    try {
      ctx.stdout.write(
        `${JSON.stringify({ type: "error", message: message.slice(0, 400) })}\n`,
        (writeError) => {
          if (!writeError) ctx.stdout.off("error", ignoreClosedPipe);
        },
      );
    } catch {
      ctx.stdout.off("error", ignoreClosedPipe);
    }
    return 1;
  } finally {
    process.argv = originalArgv;
  }
}
