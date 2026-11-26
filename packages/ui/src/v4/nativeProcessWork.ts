import type { BackgroundWorkSummary } from "@picode/shared/picode-protocol-v4";

/**
 * 宿主把原生插件上报的运行中进程投影成 backgroundWorks 行（`kind: "bash"`），
 * workId 前缀是唯一稳定的身份标记。这里只在本包内做识别，不新增共享常量，
 * 避免 renderer 与宿主为同一字符串各引一份类型依赖。
 */
export const NATIVE_PROCESS_WORK_ID_PREFIX = "native-process:";

/** 进程行没有可打开的终端输出，也没有停止入口：宿主固定 `cancellable: false`。 */
export function isNativeProcessWork(work: Pick<BackgroundWorkSummary, "workId">): boolean {
  return work.workId.startsWith(NATIVE_PROCESS_WORK_ID_PREFIX);
}

/**
 * 宿主按行数上限分页投影进程，把截断前的运行总数与已列行数之差放在首行。
 * 单行携带的额外进程数；缺席即该行没有溢出。
 */
export function getNativeProcessWorkAdditionalCount(
  work: Pick<BackgroundWorkSummary, "additionalProcessCount">,
): number {
  return Math.max(0, work.additionalProcessCount ?? 0);
}

/**
 * 进程区的完整运行数。计数文案必须用它而不是行数：展开列表仍然只有宿主给的行。
 */
export function getNativeProcessWorkCount(
  works: readonly Pick<BackgroundWorkSummary, "additionalProcessCount">[],
): number {
  return works.reduce((count, work) => count + 1 + getNativeProcessWorkAdditionalCount(work), 0);
}
