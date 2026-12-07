import {
  NATIVE_PLUGIN_TASK_SERVICE_LIMITS,
  PLUGIN_AUTOMATION_DISPATCH_STATUSES,
  PLUGIN_AUTOMATION_LIFECYCLE_STATUSES,
  PLUGIN_AUTOMATION_RUN_DISPATCH_STATUSES,
  PLUGIN_AUTOMATION_RUN_OUTCOMES,
  PLUGIN_AUTOMATION_TRIGGERS,
  resolveWorkspaceKey,
} from "@picode/shared";
import type {
  ZCodeAutomation,
  ZCodeAutomationDispatchStatus,
  ZCodeAutomationLifecycleStatus,
  ZCodeAutomationRun,
  ZCodeAutomationRunDispatchStatus,
  ZCodeAutomationRunOutcome,
  ZCodeAutomationTrigger,
} from "@picode/shared";

/**
 * 原生插件自动化领域投影（OpenSpec `add-native-plugin-platform` 4.4）。
 *
 * 一条只读能力 `workspace.automations.read`：读本工作区的定时任务定义与运行台账。
 * 定义写入、启停、立即运行、重跑与删除都不在本变更范围内，端口里也没有这些方法。
 *
 * - 载荷里没有工作区字段。作用域由宿主按当前附件的用户选区绑定。
 * - 投影不含提示词、模型选择、路径、错误原文、目标会话与运行会话引用。
 */

export const PLUGIN_AUTOMATIONS_READ_CAPABILITY = "workspace.automations.read";
export const PLUGIN_AUTOMATIONS_CONTRACT_VERSION = 1;

export const PLUGIN_AUTOMATIONS_PROJECTION_LIMITS = {
  /** 一次列表交付的定义条数上限，与领域层 AUTOMATION_CREATE_LIMIT 同值。 */
  maxAutomations: 20,
  /** 一次读取交付的运行记录上限。 */
  maxRuns: 20,
  /** 标题字符上限。 */
  maxTitleChars: 200,
  /** 兼容展示用的 cron 表达式字符上限。 */
  maxCronChars: 100,
  /** 运行 id 字符上限（`automationId:scheduledAt` / `automationId:manual:uuid`）。 */
  maxRunIdChars: 200,
} as const;

export interface PluginAutomationSummary {
  automationId: string;
  title: string;
  cronExpr: string;
  enabled: boolean;
  lifecycleStatus: ZCodeAutomationLifecycleStatus;
  dispatchStatus: ZCodeAutomationDispatchStatus;
  runCount: number;
  /** 有限次任务的上限；无限循环为 null。 */
  maxRuns: number | null;
  nextRunAt: number | null;
  lastRunAt: number | null;
  updatedAt: number;
}

export interface PluginAutomationRunSummary {
  /** 运行 id，不含会话引用。 */
  runId: string;
  automationId: string;
  trigger: ZCodeAutomationTrigger;
  dispatchStatus: ZCodeAutomationRunDispatchStatus;
  /** 尚未产出结果时为 null。 */
  outcome: ZCodeAutomationRunOutcome | null;
  attempts: number;
  /** manual 触发没有理论调度时刻。 */
  scheduledAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface PluginAutomationListView {
  kind: "list";
  items: PluginAutomationSummary[];
  /** 本工作区内的完整条数，不受上限影响。 */
  total: number;
  truncated: boolean;
}

export interface PluginAutomationRunsView {
  kind: "runs";
  items: PluginAutomationRunSummary[];
  /** 该自动化在本工作区的完整运行记录数，不受上限影响。 */
  total: number;
  truncated: boolean;
}

export type PluginAutomationProjectionView =
  | PluginAutomationListView
  | PluginAutomationRunsView;

export type PluginAutomationProjectionErrorCode =
  | "invalid_request"
  | "out_of_scope"
  | "unavailable";

export interface PluginAutomationProjectionFailure {
  code: PluginAutomationProjectionErrorCode;
  /** 稳定文案：不含路径、身份、会话引用或端口错误原文。 */
  message: string;
}

export type PluginAutomationProjectionResult =
  | { ok: true; view: PluginAutomationProjectionView }
  | { ok: false; error: PluginAutomationProjectionFailure };

export type ParsedPluginAutomationRequest =
  | { view: "list" }
  | { view: "runs"; automationId: string };

export interface PluginAutomationProjectionScope {
  workspacePath: string;
  workspaceIdentity?: string;
}

/** 只为投影需要的两个读取方法；写入口不在端口里。 */
export interface PluginAutomationProjectionPort {
  list(scope: PluginAutomationProjectionScope): Promise<ZCodeAutomation[]>;
  listRuns(
    automationId: string,
    scope: PluginAutomationProjectionScope,
  ): Promise<ZCodeAutomationRun[]>;
}

export interface PluginAutomationProjectionCall extends PluginAutomationProjectionScope {
  input: unknown;
  /** 能力 + 版本 + 作用域复核；抛错即撤销，调用方按既有结算规则丢弃结果。 */
  authorize(): void;
}

export type PluginAutomationProjection = (
  call: PluginAutomationProjectionCall,
) => Promise<PluginAutomationProjectionResult>;

const REQUEST_FIELDS: Record<ParsedPluginAutomationRequest["view"], readonly string[]> = {
  list: ["view"],
  runs: ["view", "automationId"],
};

const LIFECYCLE_STATUSES = new Set(PLUGIN_AUTOMATION_LIFECYCLE_STATUSES);
const DISPATCH_STATUSES = new Set(PLUGIN_AUTOMATION_DISPATCH_STATUSES);
const RUN_DISPATCH_STATUSES = new Set(PLUGIN_AUTOMATION_RUN_DISPATCH_STATUSES);
const RUN_OUTCOMES = new Set(PLUGIN_AUTOMATION_RUN_OUTCOMES);
const TRIGGERS = new Set(PLUGIN_AUTOMATION_TRIGGERS);

function failure(
  code: PluginAutomationProjectionErrorCode,
  message: string,
): PluginAutomationProjectionFailure {
  return { code, message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 字段白名单；工作区、调度与执行字段因此到不了领域服务。 */
export function parsePluginAutomationRequest(raw: unknown): ParsedPluginAutomationRequest | null {
  if (!isRecord(raw)) return null;
  const view = raw.view;
  if (typeof view !== "string" || !Object.hasOwn(REQUEST_FIELDS, view)) return null;
  const allowed = REQUEST_FIELDS[view as ParsedPluginAutomationRequest["view"]];
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) return null;
  }
  if (view === "list") return { view: "list" };
  const { automationId } = raw;
  // id 只用于查台账。拒绝路径、ref、命令及含连续点的值。
  if (
    typeof automationId !== "string" ||
    automationId.length > NATIVE_PLUGIN_TASK_SERVICE_LIMITS.maxTaskIdChars ||
    automationId.trim() !== automationId ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(automationId) ||
    automationId.includes("..")
  ) {
    return null;
  }
  return { view: "runs", automationId };
}

function isCounter(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function optionalTimestamp(value: unknown): number | null | undefined {
  if (value === undefined || value === null) return null;
  return isCounter(value) ? value : undefined;
}

function boundText(value: unknown, maxChars: number): string | null {
  return typeof value === "string" ? value.slice(0, maxChars) : null;
}

/** 只取运行状态事实；返回 null 表示这一行不自洽，整次读取按不可用结算。 */
function projectAutomation(row: ZCodeAutomation): PluginAutomationSummary | null {
  const title = boundText(row.title, PLUGIN_AUTOMATIONS_PROJECTION_LIMITS.maxTitleChars);
  const cronExpr = boundText(row.cronExpr, PLUGIN_AUTOMATIONS_PROJECTION_LIMITS.maxCronChars);
  if (title === null || cronExpr === null) return null;
  if (typeof row.enabled !== "boolean") return null;
  if (!LIFECYCLE_STATUSES.has(row.lifecycleStatus)) return null;
  if (!DISPATCH_STATUSES.has(row.dispatchStatus)) return null;
  if (!isCounter(row.runCount) || !isCounter(row.updatedAt)) return null;
  const maxRuns = optionalTimestamp(row.maxRuns);
  const nextRunAt = optionalTimestamp(row.nextRunAt);
  const lastRunAt = optionalTimestamp(row.lastRunAt);
  if (maxRuns === undefined || nextRunAt === undefined || lastRunAt === undefined) return null;
  return {
    automationId: row.automationId,
    title,
    cronExpr,
    enabled: row.enabled,
    lifecycleStatus: row.lifecycleStatus,
    dispatchStatus: row.dispatchStatus,
    runCount: row.runCount,
    maxRuns,
    nextRunAt,
    lastRunAt,
    updatedAt: row.updatedAt,
  };
}

function projectRun(row: ZCodeAutomationRun): PluginAutomationRunSummary | null {
  const runId = boundText(row.runId, PLUGIN_AUTOMATIONS_PROJECTION_LIMITS.maxRunIdChars);
  if (runId === null || runId.length === 0) return null;
  if (!TRIGGERS.has(row.trigger)) return null;
  if (!RUN_DISPATCH_STATUSES.has(row.dispatchStatus)) return null;
  if (row.outcome !== undefined && !RUN_OUTCOMES.has(row.outcome)) return null;
  if (!isCounter(row.attempts) || !isCounter(row.createdAt) || !isCounter(row.updatedAt)) {
    return null;
  }
  const scheduledAt = optionalTimestamp(row.scheduledAt);
  if (scheduledAt === undefined) return null;
  return {
    runId,
    automationId: row.automationId,
    trigger: row.trigger,
    dispatchStatus: row.dispatchStatus,
    outcome: row.outcome ?? null,
    attempts: row.attempts,
    scheduledAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function createPluginAutomationProjection(
  port: PluginAutomationProjectionPort,
): PluginAutomationProjection {
  return async (call) => {
    const request = parsePluginAutomationRequest(call.input);
    if (!request) {
      return { ok: false, error: failure("invalid_request", "automation request is not allowed") };
    }
    const scope: PluginAutomationProjectionScope = {
      workspacePath: call.workspacePath,
      workspaceIdentity: call.workspaceIdentity,
    };
    const workspaceKey = resolveWorkspaceKey(scope);
    call.authorize();
    let automations: ZCodeAutomation[];
    try {
      automations = await port.list(scope);
    } catch {
      return { ok: false, error: failure("unavailable", "automation definitions are unavailable") };
    }
    // 作用域复核在适配器里再做一次：端口返回的行不属于本工作区就不进入投影。
    const scoped = automations.filter((row) => row.workspaceKey === workspaceKey);
    if (request.view === "list") {
      const items: PluginAutomationSummary[] = [];
      for (const row of scoped) {
        const summary = projectAutomation(row);
        if (!summary) {
          return {
            ok: false,
            error: failure("unavailable", "automation projection is not consistent"),
          };
        }
        items.push(summary);
      }
      return {
        ok: true,
        view: {
          kind: "list",
          items: items.slice(0, PLUGIN_AUTOMATIONS_PROJECTION_LIMITS.maxAutomations),
          total: items.length,
          truncated: items.length > PLUGIN_AUTOMATIONS_PROJECTION_LIMITS.maxAutomations,
        },
      };
    }
    if (!scoped.some((row) => row.automationId === request.automationId)) {
      return { ok: false, error: failure("out_of_scope", "automation is not in this workspace") };
    }
    // 读取运行台账前再复核一次授权（撤权、换代、切换工作区）。
    call.authorize();
    let runs: ZCodeAutomationRun[];
    try {
      runs = await port.listRuns(request.automationId, scope);
    } catch {
      return { ok: false, error: failure("unavailable", "automation runs are unavailable") };
    }
    const items: PluginAutomationRunSummary[] = [];
    for (const row of runs) {
      if (row.workspaceKey !== workspaceKey || row.automationId !== request.automationId) continue;
      const summary = projectRun(row);
      if (!summary) {
        return { ok: false, error: failure("unavailable", "automation run projection is not consistent") };
      }
      items.push(summary);
    }
    return {
      ok: true,
      view: {
        kind: "runs",
        items: items.slice(0, PLUGIN_AUTOMATIONS_PROJECTION_LIMITS.maxRuns),
        total: items.length,
        truncated: items.length > PLUGIN_AUTOMATIONS_PROJECTION_LIMITS.maxRuns,
      },
    };
  };
}