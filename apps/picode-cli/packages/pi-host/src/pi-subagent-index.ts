import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { readPiJsonl } from "./jsonl-history.js";
import { getLiveSubagentAgentName, hasLiveSubagent } from "./live-subagents.js";

export type PiSubagentPanelStatus =
  | "running"
  | "waiting"
  | "blocked"
  | "success"
  | "failed"
  | "cancelled"
  | "lost";

export type PiSubagentChild = {
  childSessionId: string;
  sessionFile?: string;
  subagentType: string;
  title: string;
  summary?: string;
  status: PiSubagentPanelStatus;
  startedAt?: number;
  endedAt?: number;
};

const WALK_DEPTH = 4;
const READ_BATCH_SIZE = 16;

function ignoreMissing(error: NodeJS.ErrnoException): undefined {
  // 目录尚未创建，或文件在枚举后被移除，都是正常竞态；其他读取失败不能发布成空目录。
  if (error.code !== "ENOENT") throw error;
  return undefined;
}

function readText(file: string): Promise<string | undefined> {
  return readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    // readFile 的部分错误（例如 EISDIR）不携带路径，给目录失败保留文件上下文和原始原因。
    throw new Error(`Could not read subagent file ${file}: ${error.message}`, { cause: error });
  });
}

async function* readInBatches<T, R>(items: readonly T[], read: (item: T) => Promise<R>) {
  for (let offset = 0; offset < items.length; offset += READ_BATCH_SIZE) {
    const batch = await Promise.allSettled(items.slice(offset, offset + READ_BATCH_SIZE).map(read));
    for (const result of batch) {
      if (result.status === "rejected") throw result.reason;
      yield result.value;
    }
  }
}

function fileStem(file: string): string {
  return basename(file).replace(/\.jsonl$/u, "");
}

/** `picode_subagent` 的 jsonl 只属于父会话目录，不能进左侧会话列表。 */
export function isPicodeSubagentSessionFile(sessionFile: string): boolean {
  return sessionFile.split(/[\\/]/u).includes("picode-subagent");
}

/** Pi 文件名是 `timestamp_<sessionId>.jsonl`。没有时间戳前缀时整段就是 id。 */
export function sessionIdFromPiJsonlName(fileName: string): string {
  const stem = basename(fileName).replace(/\.jsonl$/u, "");
  const matched = stem.match(/^\d{4}-\d{2}-\d{2}T[\d-]+Z_(.+)$/u);
  return matched?.[1] || stem;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function mapRunState(state: unknown): PiSubagentPanelStatus | undefined {
  if (state === "running" || state === "queued" || state === "starting") return "running";
  if (state === "paused" || state === "waiting") return "waiting";
  if (state === "blocked" || state === "needs_attention") return "blocked";
  if (state === "failed" || state === "partial") return "failed";
  if (state === "stopped" || state === "cancelled") return "cancelled";
  if (state === "complete" || state === "completed" || state === "success") return "success";
  if (state === "lost") return "lost";
}

async function walkJsonl(dir: string, depth: number, out: string[]): Promise<void> {
  if (depth < 0) return;
  const entries = await readdir(dir, { withFileTypes: true }).catch(ignoreMissing);
  if (!entries) return;
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      await walkJsonl(full, depth - 1, out);
      continue;
    }
    if (entry.isFile() && entry.name.endsWith(".jsonl")) out.push(full);
  }
}

function pathKey(file: string): string {
  const path = resolve(file);
  return process.platform === "win32" ? path.toLowerCase() : path;
}

function isWithinDirectory(dir: string, file: string): boolean {
  const fromDir = relative(dir, file);
  return fromDir !== ".." && !fromDir.startsWith(`..${sep}`) && !isAbsolute(fromDir);
}

async function* readStatusFiles(parentSessionId: string, parentDirs: readonly string[]) {
  const temp = tmpdir();
  const tempEntries = await readdir(temp, { withFileTypes: true }).catch(ignoreMissing);
  const files: string[] = [];
  for (const entry of tempEntries ?? []) {
    if (!entry.isDirectory() || !entry.name.startsWith("pi-subagents-")) continue;
    const runsDir = join(temp, entry.name, "async-subagent-runs");
    const runs = await readdir(runsDir, { withFileTypes: true }).catch(ignoreMissing);
    for (const run of runs ?? []) {
      if (run.isDirectory()) files.push(join(runsDir, run.name, "status.json"));
    }
  }
  for await (const raw of readInBatches(files.sort(), readText)) {
    if (!raw) continue;
    let parsed;
    try {
      parsed = asRecord(JSON.parse(raw));
    } catch {
      // 旧插件可能还在写 status.json；解析失败不冒充读取权限或 I/O 错误。
      continue;
    }
    if (!parsed) continue;
    const sessionFile = typeof parsed.sessionFile === "string" ? parsed.sessionFile : "";
    if (
      parsed.sessionId === parentSessionId ||
      (sessionFile && parentDirs.some((dir) => isWithinDirectory(dir, sessionFile)))
    ) {
      yield parsed;
    }
  }
}

function firstStep(status: Record<string, unknown>): Record<string, unknown> | undefined {
  return Array.isArray(status.steps) ? asRecord(status.steps[0]) ?? undefined : undefined;
}

const AGENT_NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/u;

function agentName(value: string): string {
  const name = value.trim();
  return name && name !== "subagent" && AGENT_NAME.test(name) ? name : "";
}

/**
 * 更早的子会话没有 `.role`。内置角色的系统提示第一句是 `You are <name>.`，
 * 这是当时写进文件的唯一角色名。
 */
export function subagentRoleFromSessionText(content: string): string {
  return agentName(/You are ([A-Za-z0-9][A-Za-z0-9_.:-]{0,63})\./u.exec(content)?.[1] ?? "");
}

async function readRoleFile(sessionFile: string): Promise<string> {
  const raw = await readText(`${sessionFile}.role`);
  return agentName(raw ?? "");
}

function roleFromSources(...values: readonly string[]): string {
  for (const value of values) {
    const name = agentName(value);
    if (name) return name;
  }
  return "subagent";
}

/**
 * 已结束的子代理倒序：目录里最新完成的最靠上。子会话文件是按时间戳命名的，
 * 直接用目录顺序会变成旧→新；分页游标又按 offset 切，所以顺序必须在这里定。
 */
export function sortPiSubagentChildrenNewestFirst(
  children: readonly PiSubagentChild[],
): PiSubagentChild[] {
  const settledAt = (child: PiSubagentChild) => child.endedAt ?? child.startedAt ?? 0;
  // 同一毫秒内完成的子会话按 id 倒序兑底，与 legacy 投影的排序口径一致，避免两次请求顺序互换。
  return [...children].sort(
    (left, right) =>
      settledAt(right) - settledAt(left) ||
      right.childSessionId.localeCompare(left.childSessionId),
  );
}

export function piSubagentRevision(children: readonly PiSubagentChild[]): number {
  if (children.length === 0) return 0;
  const hash = createHash("sha256");
  // 只计算有序目录的展示内容，不把模型、用量或磁盘路径混入版本。
  for (const child of children) {
    hash.update(
      JSON.stringify([
        child.childSessionId,
        child.subagentType,
        child.title,
        child.summary,
        child.status,
        child.startedAt,
        child.endedAt,
      ]),
    );
  }
  return hash.digest().readUIntBE(0, 6) || 1;
}

async function readChild(
  file: string,
): Promise<{ child: PiSubagentChild; settled: boolean } | undefined> {
  const content = await readText(file);
  if (!content) return;
  const summary = readPiJsonl(content).summary;
  if (!summary) return;
  const childSessionId = summary.sessionId || fileStem(file);
  const child: PiSubagentChild = {
    childSessionId,
    sessionFile: file,
    subagentType: roleFromSources(
      getLiveSubagentAgentName(childSessionId),
      await readRoleFile(file),
      subagentRoleFromSessionText(content),
    ),
    title: summary.title || fileStem(file),
    ...(summary.lastAssistantPreview ? { summary: summary.lastAssistantPreview } : {}),
    status:
      summary.subagentSettlement?.status ?? (summary.lastAssistantPreview ? "success" : "running"),
    startedAt: summary.createdAt,
    // 活表会移除运行中的结束时间，其余记录不该在文件没变时因墙钟推进而换版本。
    endedAt: summary.subagentSettlement?.endedAt ?? summary.lastActivityAt,
  };
  return { child, settled: summary.subagentSettlement !== undefined };
}

function isOpenStatus(status: PiSubagentPanelStatus): boolean {
  return status === "running" || status === "waiting" || status === "blocked";
}

export async function listPiSubagentChildren(input: {
  parentSessionFile: string;
  parentSessionId: string;
}): Promise<PiSubagentChild[]> {
  const stem = fileStem(input.parentSessionFile);
  const parentDir = dirname(input.parentSessionFile);
  const stemDir = join(parentDir, stem);
  const parentDirs = [stemDir];
  const files: string[] = [];
  // Pi 实际文件名和注册表预拼的文件名时间戳可能不同，两边都扫；同等的转录优先实际目录。
  const names = await readdir(parentDir).catch(ignoreMissing);
  const siblings = (names ?? []).filter(
    (name) => name !== stem && name.endsWith(`_${input.parentSessionId}`),
  );
  for (const dir of [stemDir, ...siblings.sort().map((name) => join(parentDir, name))]) {
    const info = await stat(dir).catch(ignoreMissing);
    if (!info?.isDirectory()) continue;
    if (dir !== stemDir) parentDirs.push(dir);
    await walkJsonl(dir, WALK_DEPTH, files);
  }

  const byId = new Map<string, PiSubagentChild>();
  const settledIds = new Set<string>();
  const idByFile = new Map<string, string>();
  for await (const result of readInBatches(files, readChild)) {
    if (!result?.child.sessionFile) continue;
    const { child, settled } = result;
    const id = child.childSessionId;
    idByFile.set(pathKey(result.child.sessionFile), id);
    const previous = byId.get(id);
    const previouslySettled = settledIds.has(id);
    // 明确结算优先于历史推断。兼容目录里的旧副本也可能只有任务，没有实际回复。
    if (
      !previous ||
      (settled && !previouslySettled) ||
      (settled === previouslySettled &&
        ((child.summary && !previous.summary) ||
          (Boolean(child.summary) === Boolean(previous.summary) &&
            (child.endedAt ?? 0) > (previous.endedAt ?? 0))))
    ) {
      byId.set(id, child);
      if (settled) settledIds.add(id);
    }
  }

  const explicit = new Map<string, { child: PiSubagentChild; priority: number; at: number }>();
  for await (const status of readStatusFiles(input.parentSessionId, parentDirs)) {
    const step = firstStep(status);
    const reportedFile =
      (typeof step?.sessionFile === "string" && step.sessionFile) ||
      (typeof status.sessionFile === "string" ? status.sessionFile : "");
    const runId = typeof status.runId === "string" ? status.runId : "";
    const namedId = sessionIdFromPiJsonlName(reportedFile);
    const childSessionId =
      (reportedFile && idByFile.get(pathKey(reportedFile))) ||
      (byId.has(runId) && runId) ||
      (byId.has(namedId) && namedId) ||
      runId ||
      fileStem(reportedFile);
    if (!childSessionId || settledIds.has(childSessionId)) continue;
    const existing = byId.get(childSessionId);
    const observed = mapRunState(step?.status) ?? mapRunState(status.state);
    if (!observed && existing) continue;
    const mapped = observed ?? "lost";
    const open = isOpenStatus(mapped);
    const priority = observed ? (open ? 1 : 2) : 0;
    const recordedStart = typeof status.startedAt === "number" ? status.startedAt : undefined;
    const recordedEnd = typeof status.endedAt === "number" ? status.endedAt : undefined;
    const at = recordedEnd ?? recordedStart ?? 0;
    const previous = explicit.get(childSessionId);
    // 明确结算不被重复的运行记录或 JSONL 的历史推断覆盖。
    if (
      previous &&
      (previous.priority > priority || (previous.priority === priority && previous.at >= at))
    ) {
      continue;
    }
    const sessionFile = existing?.sessionFile || reportedFile;
    const startedAt = recordedStart ?? existing?.startedAt;
    const endedAt = open ? undefined : (recordedEnd ?? existing?.endedAt);
    const description = typeof step?.description === "string" ? step.description : undefined;
    const subagentType = roleFromSources(
      typeof step?.agent === "string" ? step.agent : "",
      getLiveSubagentAgentName(childSessionId),
      existing?.subagentType ?? "",
    );
    const summary = description || existing?.summary;
    explicit.set(childSessionId, {
      priority,
      at,
      child: {
        childSessionId,
        ...(sessionFile ? { sessionFile } : {}),
        subagentType,
        title: existing?.title && existing.title !== childSessionId ? existing.title : subagentType,
        ...(summary ? { summary } : {}),
        status: mapped,
        ...(startedAt !== undefined ? { startedAt } : {}),
        ...(endedAt !== undefined ? { endedAt } : {}),
      },
    });
  }
  for (const [id, { child }] of explicit) byId.set(id, child);
  return sortPiSubagentChildrenNewestFirst([...byId.values()].map(applyLiveChild));
}

/** 文件启发式会把没正文的记成在跑、把已有正文的记成完成。活表才是还在不在。 */
function applyLiveChild(child: PiSubagentChild): PiSubagentChild {
  if (hasLiveSubagent(child.childSessionId)) {
    if (child.status === "waiting" || child.status === "blocked") return child;
    if (child.status === "running" && child.endedAt === undefined) return child;
    const { endedAt: _endedAt, ...open } = child;
    return { ...open, status: "running" };
  }
  if (!isOpenStatus(child.status)) return child;
  const endedAt = child.endedAt ?? child.startedAt;
  return { ...child, status: "success", ...(endedAt ? { endedAt } : {}) };
}
