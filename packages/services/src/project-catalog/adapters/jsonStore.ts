/**
 * 目录快照的 JSON 持久化：与既有 setting.json 同目录（`~/.PiCode/v2`），复用原子写。
 * 不新建数据库；记录损坏或版本未知时按「没有记录」处理，交回首次初始化。
 *
 * 多个窗口 Host 可能同时指向同一个文件。只给 rename 加锁只能避免「半截文件」，
 * 无法避免两个实例各自读取旧快照后整块覆盖对方提交（丢失成员）。因此所有
 * 读-改-写都经 `transact` 在同一把跨进程文件锁内完成，落盘本身不再重复加锁。
 */
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { withFileLock } from "@picode/shared/node";
import type { ProjectCatalogMember, ProjectCatalogSnapshot } from "../contract.js";
import { createCatalogMember } from "../domain/catalog.js";
import type { ProjectCatalogStore, ProjectCatalogStoreTransaction } from "../app/ports.js";
import { atomicWriteText } from "#src/fs/atomicFileUtils.js";
import { createServiceLogger } from "#src/logger/serviceLogger.js";

const CATALOG_FILE_VERSION = 1;

const memberRecordSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["local", "remote"]),
  workspacePath: z.string().min(1),
  workspaceIdentity: z.string().min(1).optional(),
  alias: z.string().min(1).optional(),
});

const catalogFileSchema = z.object({
  version: z.literal(CATALOG_FILE_VERSION),
  revision: z.number().int().positive(),
  members: z
    .array(memberRecordSchema)
    .refine((members) => new Set(members.map((member) => member.id)).size === members.length, {
      message: "成员 id 必须唯一",
    }),
});

type CatalogFileRecord = z.infer<typeof catalogFileSchema>;

function toRecord(member: ProjectCatalogMember) {
  return {
    id: member.id,
    kind: member.kind,
    workspacePath: member.workspacePath,
    ...(member.workspaceIdentity ? { workspaceIdentity: member.workspaceIdentity } : {}),
    ...(member.alias ? { alias: member.alias } : {}),
  };
}

function toSnapshot(record: CatalogFileRecord): ProjectCatalogSnapshot {
  return {
    revision: record.revision,
    // 身份键是派生值，读取时重算，避免落盘值与规则漂移。
    members: record.members.map((member) =>
      createCatalogMember(
        {
          kind: member.kind,
          workspacePath: member.workspacePath,
          ...(member.workspaceIdentity ? { workspaceIdentity: member.workspaceIdentity } : {}),
          ...(member.alias ? { alias: member.alias } : {}),
        },
        () => member.id,
      ),
    ),
  };
}

export function createProjectCatalogFileStore(options: {
  readonly filePath: string;
}): ProjectCatalogStore {
  const logger = createServiceLogger("project-catalog");

  async function readSnapshot(): Promise<ProjectCatalogSnapshot | null> {
    let raw: string;
    try {
      raw = await readFile(options.filePath, "utf8");
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") return null;
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = undefined;
    }
    const record = catalogFileSchema.safeParse(parsed);
    if (!record.success) {
      logger.warn(undefined, "项目目录记录不可用，按首次初始化重建:", options.filePath);
      return null;
    }
    try {
      return toSnapshot(record.data);
    } catch {
      logger.warn(undefined, "项目目录记录含无效成员，按首次初始化重建:", options.filePath);
      return null;
    }
  }

  async function writeSnapshot(
    snapshot: ProjectCatalogSnapshot,
    lock: "acquire" | "already-held",
  ): Promise<void> {
    const record = {
      version: CATALOG_FILE_VERSION,
      revision: snapshot.revision,
      members: snapshot.members.map(toRecord),
    };
    await atomicWriteText(options.filePath, JSON.stringify(record, null, 2), {
      // transact 已持有同一路径的跨进程锁，再嵌套加锁会自锁超时。
      useFileLock: lock === "acquire",
    });
  }

  return {
    load: readSnapshot,
    save: (snapshot) => writeSnapshot(snapshot, "acquire"),
    transact<TResult>(
      operation: (
        current: ProjectCatalogSnapshot | null,
      ) => Promise<ProjectCatalogStoreTransaction<TResult>>,
    ): Promise<TResult> {
      return withFileLock(options.filePath, async () => {
        const current = await readSnapshot();
        const transaction = await operation(current);
        if (transaction.snapshot) {
          await writeSnapshot(transaction.snapshot, "already-held");
        }
        return transaction.result;
      });
    },
  };
}
