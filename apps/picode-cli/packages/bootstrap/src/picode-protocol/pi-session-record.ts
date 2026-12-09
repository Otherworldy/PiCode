import { withSessionCreation } from "./runtime-resources.js";
import { abortInflightNetworkFetches } from "@picode/adapters/network";
import { setInflightNetworkAbort } from "@picode/pi-host";
import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import {
  createInMemorySessionEventStore,
  createRootTraceContext,
  createSessionId,
  type SessionId,
  type WorkspaceId,
} from "@picode/contracts";
import {
  isPicodeSubagentSessionFile,
  readPiJsonl,
  summarizePiJsonl,
  type HostedSession,
  type HostSessionRegistry,
  type PiStoredSession,
} from "@picode/pi-host";
import { isBareSlashCommandTitle, type ZCodeWorkspaceRef } from "@picode/shared";
import { projectIdFromDirectory } from "../app/paths.js";

import {
  permissionWithCollaborationMode,
  storedCollaborationMode,
} from "./hosted-collaboration-mode.js";
import type { ZCodeProtocolMcpServer } from "@picode/shared";
import type {
  ZCodeProtocolAgentServerContext,
  ZCodeProtocolSessionRecord,
} from "./server-types.js";

/** publisher 还是空的时，按 jsonl 重画。生成中不重画，避免冲掉还没落盘的这一轮。 */
import { persistPluginTurnEnd } from "./native-plugin-execution-evidence.js";

export async function restoreHostedProjection(hosted: HostedSession): Promise<void> {
  if (!hosted.isIdle || hosted.projector.getSnapshot().rows.window.length > 0) return;
  const content = await readFile(hosted.sessionFile, "utf8").catch(() => "");
  // 读取期间可能已有新事件落行；快照只补空投影，不能重放并抹掉反馈或正在生成的内容。
  if (!hosted.isIdle || hosted.projector.getSnapshot().rows.window.length > 0) return;
  if (readPiJsonl(content).events.length === 0) return;
  hosted.reloadHistory(content);
}

export async function bindHostedSession(
  context: ZCodeProtocolAgentServerContext,
  hosted: HostedSession,
  workspace: ZCodeWorkspaceRef,
): Promise<ZCodeProtocolSessionRecord> {
  await context.trackHosted?.(hosted);
  try {
    return await withSessionCreation(context, () =>
      bindHostedSessionRecord(context, hosted, workspace),
    );
  } catch (error) {
    // 恢复存储或订阅失败时，分叉/导航入口也必须释放已创建的 Pi 会话。
    const record = context.sessions.get(hosted.sessionId);
    if (record?.hosted === hosted) {
      record.unsubscribe?.();
      context.sessions.delete(hosted.sessionId);
    }
    await hosted.dispose();
    throw error;
  }
}

async function bindHostedSessionRecord(
  context: ZCodeProtocolAgentServerContext,
  hosted: HostedSession,
  workspace: ZCodeWorkspaceRef,
): Promise<ZCodeProtocolSessionRecord> {
  setInflightNetworkAbort(abortInflightNetworkFetches);
  const sessionId = hosted.sessionId as SessionId;
  const storedContent = await readFile(hosted.sessionFile, "utf8").catch((error: unknown) => {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return "";
    // 读取失败不能伪装成空转录，否则恢复清扫会误丢已经执行的输入。
    throw error;
  });
  const summary = summarizePiJsonl(storedContent);
  // jsonl 已有内容会标成 immediate，admission 就不再补 session 行。
  // session_input 外键要求这行先在，否则打开旧会话后的第一条发送直接 FOREIGN KEY constraint failed。
  if (summary && context.deps.sessionStore) {
    const existing = await context.deps.sessionStore.getSession(sessionId);
    if (!existing) await persistHostedSession(context, hosted, workspace, summary.title);
    else if (
      isBareSlashCommandTitle(existing.title) &&
      summary.title &&
      !isBareSlashCommandTitle(summary.title)
    ) {
      // 旧行还停在命令标题。打开时用 jsonl 的真实标题换掉，避免下次回源又写回去。
      await context.deps.sessionStore.updateSession({
        id: sessionId,
        title: summary.title.slice(0, 60),
        titleSource: "generated",
        expectedTitleSources: ["first_input", "default", "generated"],
      });
    }
  }
  const record: ZCodeProtocolSessionRecord = {
    hosted,
    persistMode: (mode) => persistHostedCollaborationMode(context, sessionId, mode),
    persistSession: (title) => persistHostedSession(context, hosted, workspace, title),
    abortWork: (workId) => context.piHost?.abort(workId) ?? Promise.resolve(false),
    nativeSearchEnhancementsEnabled: false,
    modelContextBudgetStrategy: "legacy",
    createdAt: summary?.createdAt ?? Date.now(),
    eventStore:
      context.deps.createSessionEventStore?.(sessionId) ?? createInMemorySessionEventStore(),
    ...(hosted.parentSessionId ? { parentSessionId: hosted.parentSessionId as SessionId } : {}),
    // 子代理 jsonl 在父目录的 picode-subagent 下。挂上类型后 sessions-index 不会收它。
    ...(isPicodeSubagentSessionFile(hosted.sessionFile)
      ? { taskType: "subagent_child" as const }
      : {}),
    protocolEventSequences: new Map(),
    protocolToolInputTransmissions: new Map(),
    stateRevision: 0,
    traceContext: createRootTraceContext({ sessionId }),
    updatedAt: summary?.lastActivityAt ?? Date.now(),
    workspace,
    persistence: summary ? "immediate" : "deferred",
  };
  // 必须先恢复模式再入注册表。命令进来时若还是 build，完全访问下的工具会先弹窗。
  await restoreHostedCollaborationMode(context, hosted);
  // 创建与恢复跨 await，EOF 后迟到的结果只能释放，不能重新入表。
  context.assertServing?.();
  // 历史 delta 在订阅时一次性吐出。必须先入注册表，sessions-index 才能按 workspace 挂上侧栏。
  context.sessions.set(sessionId, record);
  const unsubscribeDeltas = hosted.onDeltas((deltas) => {
    context.v4Gateway?.ingestPiDeltas(sessionId, deltas);
  });
  const receipts=context.deps.sessionStore?.pluginReceipts;
  const unsubscribeExecution=receipts?hosted.onLiveTurnEnd?.(turnId=>{
    if(context.sessions.get(sessionId)!==record)return;
    void persistPluginTurnEnd(receipts,sessionId,hosted.projector.getSnapshot().rows.window,turnId).catch(()=>context.logger?.warn("Native execution settlement unavailable",{sessionId}));
  }):undefined;
  const historyUpdates = context.nativePluginHistoryUpdates;
  const unsubscribeHistory = historyUpdates
    ? hosted.onHistoryCommit(() => {
        // 同 ID 的旧 runtime 可能在交接时完成写入。只接受当前记录的提交。
        if (context.sessions.get(sessionId) === record) historyUpdates.publish(sessionId);
      })
    : undefined;
  record.unsubscribe = () => {
    unsubscribeExecution?.();
    unsubscribeHistory?.();
    unsubscribeDeltas();
  };
  const snapshot = hosted.projector.getSnapshot();
  const title = snapshot.meta.title.trim() || summary?.title || "";
  const subagentTranscript = isPicodeSubagentSessionFile(hosted.sessionFile);
  // 分支文件已经在磁盘上。增量如果被 draft 过滤掉，当前列表要到重启重扫才看得到。
  // 子代理转录只在父会话里看。reveal 会把它写成左侧一行。
  if (title && !subagentTranscript) {
    record.persistence = "immediate";
    context.v4Gateway?.revealStoredSession(workspace.workspaceKey, {
      sessionId,
      workspaceId: workspace.workspaceKey,
      ...(hosted.parentSessionId ? { parentSessionId: hosted.parentSessionId } : {}),
      title,
      titleSource:
        snapshot.meta.titleSource === "default" ? "generated" : snapshot.meta.titleSource,
      phase: snapshot.control.phase === "draft" ? "completedSuccess" : snapshot.control.phase,
      sessionEnded: snapshot.control.sessionEnded,
      hasBackgroundWork: snapshot.backgroundWorks.some((work) => work.status === "running"),
      lastActivityAt: summary?.lastActivityAt ?? Date.now(),
      createdAt: summary?.createdAt ?? record.createdAt,
      ...(summary?.lastAssistantPreview
        ? { lastAssistantPreview: summary.lastAssistantPreview }
        : {}),
      ...(summary?.cwd && summary.cwd !== workspace.workspacePath
        ? { workingDirectory: summary.cwd }
        : {}),
    });
  }
  return record;
}

/** 模式只活在内存里的话，进程退出后重建的会话会回到 build，完全访问仍会弹窗。 */
export async function persistHostedCollaborationMode(
  context: ZCodeProtocolAgentServerContext,
  sessionId: SessionId,
  mode: string,
): Promise<void> {
  const store = context.deps.sessionStore;
  const stored = storedCollaborationMode(mode);
  if (!store || !stored) return;
  try {
    const existing = await store.getSession(sessionId);
    if (!existing || existing.permission?.mode === stored) return;
    await store.updateSession({
      id: sessionId,
      permission: permissionWithCollaborationMode(existing.permission, stored),
    });
  } catch (error) {
    context.logger?.warn("pi-host collaboration mode was not persisted", {
      error: error instanceof Error ? error.message : String(error),
      mode: stored,
      sessionId,
    });
  }
}

async function restoreHostedCollaborationMode(
  context: ZCodeProtocolAgentServerContext,
  hosted: HostedSession,
): Promise<void> {
  const store = context.deps.sessionStore;
  if (!store) return;
  const existing = await store.getSession(hosted.sessionId as SessionId);
  const mode = storedCollaborationMode(existing?.permission?.mode);
  if (!mode || mode === hosted.projector.getSnapshot().config.mode) return;
  hosted.setCollaborationMode(mode);
}

type PiSessionRecordParams = {
  workspace: ZCodeWorkspaceRef;
  sessionId?: string;
  parentSessionId?: string;
  mcpServers?: ZCodeProtocolMcpServer[];
  workingDirectory?: string;
  /** 冷恢复在 create 之前那次 find 的耗时，并进 open timing 的 readJsonlMs。 */
  openReadMs?: number;
  /** 冷恢复已经找到的 jsonl。传入后 create 不再 find。 */
  storedSession?: PiStoredSession;
};

export function createPiSessionRecord(
  context: ZCodeProtocolAgentServerContext,
  params: PiSessionRecordParams,
): Promise<ZCodeProtocolSessionRecord> {
  return withSessionCreation(context, () => createPiSessionRecordInternal(context, params));
}

async function createPiSessionRecordInternal(
  context: ZCodeProtocolAgentServerContext,
  params: PiSessionRecordParams,
): Promise<ZCodeProtocolSessionRecord> {
  context.assertServing?.();
  const registry = context.piHost;
  if (!registry) throw new Error("pi-host registry missing");
  // 本地会话的持久化身份是工作区目录，恢复请求不能把进程和面板绑定到其他目录。
  const storedIdentity = params.storedSession?.identity;
  const workspace = storedIdentity && isAbsolute(storedIdentity)
    ? { workspaceKey: storedIdentity, workspacePath: storedIdentity }
    : params.workspace;
  const hosted = await registry.create({
    workspaceIdentity: workspace.workspaceIdentity,
    workspacePath: workspace.workspacePath,
    workingDirectory: params.workingDirectory,
    sessionId: params.sessionId ?? createSessionId(),
    parentSessionId: params.parentSessionId,
    ...(params.openReadMs !== undefined ? { openReadMs: params.openReadMs } : {}),
    ...(params.storedSession ? { storedSession: params.storedSession } : {}),
  });
  return bindHostedSession(context, hosted, workspace);
}

export async function listPiStoredSummaries(registry: HostSessionRegistry, workspaceId: string) {
  const listed = await registry.list(workspaceId);
  return listed.map((item) => ({
    sessionId: item.sessionId,
    workspaceId,
    title: item.title,
    titleSource: "generated" as const,
    phase: "completedSuccess" as const,
    sessionEnded: false,
    hasBackgroundWork: false,
    lastActivityAt: item.lastActivityAt,
    createdAt: item.createdAt,
    ...(item.lastAssistantPreview ? { lastAssistantPreview: item.lastAssistantPreview } : {}),
    ...(item.cwd && item.cwd !== workspaceId ? { workingDirectory: item.cwd } : {}),
    // 磁盘上已经存在的分叉关系必须进 sessions-index，否则 tasks-index 的
    // forked_from_task_id 永远为空，分支图谱和父会话追溯都拿不到边。
    ...(item.parentSessionId ? { parentSessionId: item.parentSessionId } : {}),
  }));
}

export async function persistHostedSession(
  context: ZCodeProtocolAgentServerContext,
  hosted: HostedSession,
  workspace: ZCodeWorkspaceRef,
  title: string,
): Promise<void> {
  const sessionId = hosted.sessionId as SessionId;
  const store = context.deps.sessionStore;
  if (!store) return;
  const compact = title.trim().replace(/\s+/g, " ");
  // 计划模式的第一条 admission 是 /plannotator-plan-mode。写进 first_input 后，
  // 侧栏会一直显示这条命令，直到点开会话才按 jsonl 重算。
  const visibleTitle = compact && !isBareSlashCommandTitle(compact) ? compact.slice(0, 60) : "";
  const existing = await store.getSession(sessionId);
  await store.createSession({
    id: sessionId,
    projectID: projectIdFromDirectory(workspace.workspacePath),
    ...(workspace.workspaceIdentity
      ? { workspaceID: workspace.workspaceIdentity as WorkspaceId }
      : {}),
    slug: sessionId.toLowerCase().replace(/[^a-z0-9._-]+/g, "-") || "session",
    directory: workspace.workspacePath,
    path: workspace.workspacePath,
    title: visibleTitle || "Untitled session",
    titleSource: "first_input",
    version: context.deps.version ?? "0.0.0",
    // 冲突更新会整份换掉 permission。写死 build 会把已经保存的完全访问抹掉，
    // 进程重启后工具闸回到 build，输入框却还显示完全访问。
    permission: permissionWithCollaborationMode(
      existing?.permission,
      hosted.projector.getSnapshot().config.mode,
    ),
    traceID: createRootTraceContext({ sessionId }).traceId,
    // 打开子代理转录会走到这里。写成普通会话后，左侧列表会多出一行。
    ...(isPicodeSubagentSessionFile(hosted.sessionFile)
      ? { taskType: "subagent_child" as const }
      : {}),
  });
}
