import type { GitRepositorySummary } from "@picode/shared";
import type {
  BackgroundWorkSummary,
  GoalState,
  PlanState,
  RunningSubagentSummary,
  ToolCallRow,
} from "@picode/shared/picode-protocol-v4";
import { isNativeProcessWork } from "./nativeProcessWork.js";

export interface ConversationStatusPanelGitModel {
  branchName: string | null;
  headRefType: GitRepositorySummary["headRefType"];
  dirtyFileCount: number;
  added: number;
  removed: number;
  ahead: number;
  behind: number;
  isClean: boolean;
}

export interface ConversationStatusPanelRunningSubagent extends RunningSubagentSummary {
  controlWorkId?: string;
  cancellable?: boolean;
}

export interface ConversationStatusPanelModel {
  hasContent: boolean;
  git: ConversationStatusPanelGitModel | null;
  goal: GoalState | null;
  runningBashWorks: BackgroundWorkSummary[];
  /** 原生插件进程没有终端输出，必须与终端分区分开渲染。 */
  runningNativeProcessWorks: BackgroundWorkSummary[];
  runningSubagentWorks: ConversationStatusPanelRunningSubagent[];
}

interface BuildConversationStatusPanelModelInput {
  gitSummary?: GitRepositorySummary | null;
  gitDirtyFileCount?: number;
  gitWorktreeChangeSummary?: { added: number; removed: number } | null;
  goal?: GoalState | null;
  /** 历史兼容字段（不再由主仓渲染；会话内计划进度已迁出至原生插件）。 */
  sessionPlans?: readonly ToolCallRow[];
  workspacePath?: string;
  /** 历史兼容字段（不再由主仓渲染；会话内待办清单已迁出至原生插件）。 */
  plan?: PlanState | null;
  extensionWidgets?: ReadonlyArray<{ key: string; lines: readonly string[] }> | null;
  backgroundWorks?: readonly BackgroundWorkSummary[];
  runningSubagents?: readonly RunningSubagentSummary[];
}

function buildGitModel({
  gitSummary,
  gitDirtyFileCount = 0,
  gitWorktreeChangeSummary,
}: Pick<
  BuildConversationStatusPanelModelInput,
  "gitSummary" | "gitDirtyFileCount" | "gitWorktreeChangeSummary"
>): ConversationStatusPanelGitModel | null {
  if (!gitSummary?.isGitAvailable || !gitSummary.isRepository) {
    return null;
  }
  const added = gitWorktreeChangeSummary?.added ?? 0;
  const removed = gitWorktreeChangeSummary?.removed ?? 0;
  // Git 仓库右上角常显。干净工作区也保留分支和提交入口，避免改动行数为 0 时整张卡片消失。
  const isClean =
    !gitSummary.isDirty &&
    gitDirtyFileCount === 0 &&
    added === 0 &&
    removed === 0 &&
    gitSummary.ahead === 0;

  return {
    branchName: gitSummary.branchName,
    headRefType: gitSummary.headRefType,
    dirtyFileCount: gitDirtyFileCount,
    added,
    removed,
    ahead: gitSummary.ahead,
    behind: gitSummary.behind,
    isClean,
  };
}

export function buildConversationStatusPanelModel(
  input: BuildConversationStatusPanelModelInput,
): ConversationStatusPanelModel {
  const git = buildGitModel(input);
  const goal = input.goal ?? null;
  const runningBashWorks: BackgroundWorkSummary[] = [];
  const runningNativeProcessWorks: BackgroundWorkSummary[] = [];
  const subagentControlByChildSessionId = new Map<string, BackgroundWorkSummary | null>();
  for (const work of input.backgroundWorks ?? []) {
    if (work.status !== "running") continue;
    if (work.kind === "bash") {
      // 进程行借用了 bash 的投影形状，但没有可打开的终端输出；按 workId 前缀分开，
      // 否则「终端」分区会出现点开即空的条目，Composer 的终端计数也会虚高。
      if (isNativeProcessWork(work)) runningNativeProcessWorks.push(work);
      else runningBashWorks.push(work);
    } else if (work.kind === "subagent" && work.childSessionId) {
      // 目录投影接管 Agent 展示后，旧 backgroundWorks 的 workId/cancellable
      // 没有再关联回来，导致 Stop 入口消失。只接受唯一 childSessionId 精确匹配；重复或
      // 缺失身份时宁可不显示控制，也不能按标题、时间猜测并停止错误任务。
      const existing = subagentControlByChildSessionId.get(work.childSessionId);
      subagentControlByChildSessionId.set(
        work.childSessionId,
        existing === undefined ? work : null,
      );
    }
  }
  const runningSubagentWorks: ConversationStatusPanelRunningSubagent[] = (
    input.runningSubagents ?? []
  ).map((subagent) => {
    const controlWork = subagentControlByChildSessionId.get(subagent.childSessionId);
    if (!controlWork) return subagent;
    return {
      ...subagent,
      controlWorkId: controlWork.workId,
      cancellable: controlWork.cancellable !== false,
    };
  });
  const projectedChildSessionIds = new Set(
    runningSubagentWorks.map((subagent) => subagent.childSessionId),
  );
  for (const [childSessionId, controlWork] of subagentControlByChildSessionId) {
    if (!controlWork || projectedChildSessionIds.has(childSessionId)) continue;
    // backgroundWorks 已有精确 childSessionId 的 running 事实，但
    // subagents cold/live 投影交接的短窗口可能暂时缺行；旧模型会把 Agent 控制
    // 整条隐藏。这里只用唯一身份的权威 work 补齐同一控制，重复身份仍拒绝猜测。
    runningSubagentWorks.push({
      agentId: controlWork.workId,
      childSessionId,
      controlWorkId: controlWork.workId,
      subagentType: "subagent",
      title: controlWork.title,
      status: controlWork.blocked ? "blocked" : "running",
      startedAt: controlWork.startedAt,
      cancellable: controlWork.cancellable !== false,
    });
  }

  return {
    git,
    goal,
    runningBashWorks,
    runningNativeProcessWorks,
    runningSubagentWorks,
    hasContent: Boolean(
      git ||
      goal ||
      runningBashWorks.length > 0 ||
      runningNativeProcessWorks.length > 0 ||
      runningSubagentWorks.length > 0,
    ),
  };
}
