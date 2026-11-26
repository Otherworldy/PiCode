import type { ZCodePlanStep } from "@picode/shared";

export interface ComposerTodoModel {
  steps: ZCodePlanStep[];
  completedCount: number;
  activeTitle: string;
  /** 头部状态点跟随的那一步；抽屉头用图形而不只是标题来表达“在跑”。 */
  activeStatus: ZCodePlanStep["status"];
}

/** 通用扩展待办抽屉已由原生插件 `session.capsule.section` / `session.composer.above` 承担。 */
export function buildComposerTodo(
  _enabled: boolean,
  _widgets: ReadonlyArray<{ key: string; lines: readonly string[] }> | null | undefined,
): ComposerTodoModel | null {
  return null;
}
