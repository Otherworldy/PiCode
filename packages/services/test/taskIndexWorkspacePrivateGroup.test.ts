import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { CRON_DEFAULT_GROUP_ID, type ZCodeTaskMeta } from "@picode/shared";
import { TaskIndexRepo } from "../src/session/taskIndexRepo.js";

const WORKSPACE_A = "/example/private-group-a";
const WORKSPACE_B = "/example/private-group-b";
const PRIVATE_GROUP_PREFIX = "workspace-private-group-";

function meta(
  workspacePath: string,
  taskId: string,
  overrides: Partial<ZCodeTaskMeta> = {},
): ZCodeTaskMeta {
  return {
    taskId,
    traceId: `trace-${taskId}` as ZCodeTaskMeta["traceId"],
    workspacePath,
    title: taskId,
    mode: "build",
    provider: "glm",
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  } as ZCodeTaskMeta;
}

async function withRepo(run: (repo: TaskIndexRepo, dbPath: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "zcode-private-group-"));
  const dbPath = join(dir, "tasks.sqlite");
  const repo = new TaskIndexRepo(dbPath);
  try {
    await run(repo, dbPath);
  } finally {
    repo.close();
    await rm(dir, { recursive: true, force: true });
  }
}

function withDb<T>(dbPath: string, run: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(dbPath);
  try {
    return run(db);
  } finally {
    db.close();
  }
}

function memberGroupId(dbPath: string, workspacePath: string, taskId: string): string | null {
  return withDb(dbPath, (db) => {
    const row = db
      .prepare(`SELECT group_id FROM task_group_members WHERE workspace_key = ? AND task_id = ?`)
      .get(workspacePath, taskId) as { group_id: string } | undefined;
    return row?.group_id ?? null;
  });
}

function topLevelGroupOrder(dbPath: string, groupId: string): number | null {
  return withDb(dbPath, (db) => {
    const row = db
      .prepare(
        `SELECT sort_order FROM task_group_view_node_orders
         WHERE node_type = 'group' AND node_key = ?`,
      )
      .get(groupId) as { sort_order: number } | undefined;
    return row?.sort_order ?? null;
  });
}

function hasTaskTopOrder(dbPath: string, workspacePath: string, taskId: string): boolean {
  return withDb(dbPath, (db) => {
    const row = db
      .prepare(
        `SELECT 1 AS found FROM task_group_view_node_orders
         WHERE node_type = 'task' AND node_key = ?`,
      )
      .get(JSON.stringify([workspacePath, taskId])) as { found: number } | undefined;
    return Boolean(row);
  });
}

function groupCount(dbPath: string, groupId: string): number {
  return withDb(dbPath, (db) => {
    const row = db
      .prepare(`SELECT COUNT(1) AS c FROM task_groups WHERE group_id = ?`)
      .get(groupId) as { c: number };
    return row.c;
  });
}

test("未分组任务移入本工作区私有组：只写成员关系，不动既有组顺序", async () => {
  await withRepo(async (repo, dbPath) => {
    await repo.syncTaskMeta({ meta: meta(WORKSPACE_A, "a1") });
    const globalGroup = await repo.createTaskGroup({ title: "全局组" });
    const globalSortOrder = topLevelGroupOrder(dbPath, globalGroup.id);
    await repo.initializeGroupedTaskAtTop({ workspacePath: WORKSPACE_A, taskId: "a1" });
    assert.equal(hasTaskTopOrder(dbPath, WORKSPACE_A, "a1"), true);

    const result = await repo.moveTaskToWorkspacePrivateGroup({
      workspacePath: WORKSPACE_A,
      taskId: "a1",
    });

    assert.equal(result.moved, true);
    assert.ok(result.group.id.startsWith(PRIVATE_GROUP_PREFIX), "私有组 ID 必须由工作区 key 派生");
    assert.equal(memberGroupId(dbPath, WORKSPACE_A, "a1"), result.group.id);
    assert.equal(
      hasTaskTopOrder(dbPath, WORKSPACE_A, "a1"),
      false,
      "进入分组后该 task 的顶层混排位置失效",
    );
    assert.equal(
      topLevelGroupOrder(dbPath, globalGroup.id),
      globalSortOrder,
      "全局组顶层顺序不能被私有分组动作改写",
    );
    assert.notEqual(topLevelGroupOrder(dbPath, result.group.id), null, "私有组要有自己的顶层顺序");
  });
});

test("同工作区复用同一私有组；重复提交不改写已有成员顺序", async () => {
  await withRepo(async (repo, dbPath) => {
    await repo.syncTaskMeta({ meta: meta(WORKSPACE_A, "a1") });
    await repo.syncTaskMeta({ meta: meta(WORKSPACE_A, "a2") });

    const first = await repo.moveTaskToWorkspacePrivateGroup({
      workspacePath: WORKSPACE_A,
      taskId: "a1",
    });
    const second = await repo.moveTaskToWorkspacePrivateGroup({
      workspacePath: WORKSPACE_A,
      taskId: "a2",
    });
    const replay = await repo.moveTaskToWorkspacePrivateGroup({
      workspacePath: WORKSPACE_A,
      taskId: "a1",
    });

    assert.equal(second.group.id, first.group.id);
    assert.equal(replay.moved, false, "已在同一私有组时不应重写成员关系");
    assert.equal(groupCount(dbPath, first.group.id), 1);
    const orders = withDb(dbPath, (db) =>
      (
        db
          .prepare(
            `SELECT task_id, sort_order FROM task_group_members
             WHERE group_id = ? ORDER BY sort_order`,
          )
          .all(first.group.id) as Array<{ task_id: string; sort_order: number }>
      ).map((row) => [row.task_id, row.sort_order]),
    );
    assert.deepEqual(orders, [
      ["a1", 1000],
      ["a2", 2000],
    ]);
  });
});

test("拒绝全局组、系统组、其它工作区私有组和已删除组作为目标", async () => {
  await withRepo(async (repo, dbPath) => {
    await repo.syncTaskMeta({ meta: meta(WORKSPACE_A, "a1") });
    await repo.syncTaskMeta({ meta: meta(WORKSPACE_B, "b1") });
    const globalGroup = await repo.createTaskGroup({ title: "全局组" });
    const foreignPrivateGroup = await repo.moveTaskToWorkspacePrivateGroup({
      workspacePath: WORKSPACE_B,
      taskId: "b1",
    });

    for (const groupId of [globalGroup.id, CRON_DEFAULT_GROUP_ID, foreignPrivateGroup.group.id]) {
      await assert.rejects(
        repo.moveTaskToWorkspacePrivateGroup({
          workspacePath: WORKSPACE_A,
          taskId: "a1",
          groupId,
        }),
        /目标分组不属于当前工作区/,
      );
    }

    const ownGroup = await repo.moveTaskToWorkspacePrivateGroup({
      workspacePath: WORKSPACE_A,
      taskId: "a1",
    });
    await repo.deleteTaskGroup({ groupId: ownGroup.group.id });
    await assert.rejects(
      repo.moveTaskToWorkspacePrivateGroup({
        workspacePath: WORKSPACE_A,
        taskId: "a1",
        groupId: ownGroup.group.id,
      }),
      /目标分组不存在/,
    );
    assert.equal(memberGroupId(dbPath, WORKSPACE_A, "a1"), null);
  });
});

test("拒绝把会话移出全局组、系统组或其它工作区的组", async () => {
  await withRepo(async (repo, dbPath) => {
    await repo.syncTaskMeta({ meta: meta(WORKSPACE_A, "a1") });
    await repo.syncTaskMeta({ meta: meta(WORKSPACE_A, "a2") });
    const globalGroup = await repo.createTaskGroup({ title: "全局组" });
    const seedMembership = (groupId: string, title: string, taskId: string) => {
      withDb(dbPath, (db) => {
        db.prepare(
          `INSERT OR IGNORE INTO task_groups (group_id, title, color, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
        ).run(groupId, title, "gray", 1, 1);
        db.prepare(
          `INSERT INTO task_group_members (
             group_id, workspace_key, workspace_path, workspace_identity,
             task_id, sort_order, added_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(groupId, WORKSPACE_A, WORKSPACE_A, null, taskId, 1000, 1, 1, 1);
      });
    };
    seedMembership(globalGroup.id, "全局组", "a1");
    seedMembership(CRON_DEFAULT_GROUP_ID, "cron", "a2");

    for (const taskId of ["a1", "a2"]) {
      await assert.rejects(
        repo.moveTaskToWorkspacePrivateGroup({ workspacePath: WORKSPACE_A, taskId }),
        /原成员关系不属于本工作区私有分组/,
      );
    }

    assert.equal(memberGroupId(dbPath, WORKSPACE_A, "a1"), globalGroup.id, "全局组成员不得被移出");
    assert.equal(
      memberGroupId(dbPath, WORKSPACE_A, "a2"),
      CRON_DEFAULT_GROUP_ID,
      "系统组成员不得被移出",
    );
    assert.equal(
      withDb(
        dbPath,
        (db) =>
          (
            db
              .prepare(
                `SELECT group_id FROM task_groups WHERE group_id LIKE 'workspace-private-group-%'`,
              )
              .all() as Array<{ group_id: string }>
          ).length,
      ),
      0,
      "被拒绝的动作不能留下空的私有组",
    );
  });
});

test("拒绝已归档、已置顶、已删除和不属于该工作区的 task", async () => {
  await withRepo(async (repo) => {
    await repo.syncTaskMeta({ meta: meta(WORKSPACE_A, "archived"), archived: true });
    await repo.syncTaskMeta({ meta: meta(WORKSPACE_A, "pinned"), pinned: true });
    await repo.syncTaskMeta({ meta: meta(WORKSPACE_A, "deleted"), deleted: true });
    await repo.syncTaskMeta({ meta: meta(WORKSPACE_B, "foreign") });

    for (const taskId of ["archived", "pinned", "deleted", "missing", "foreign"]) {
      await assert.rejects(
        repo.moveTaskToWorkspacePrivateGroup({ workspacePath: WORKSPACE_A, taskId }),
        /私有分组目标 task 不存在或不可见/,
      );
    }
  });
});

test("工作区私有组及其顺序、成员只对所属工作区可见", async () => {
  await withRepo(async (repo, dbPath) => {
    await repo.syncTaskMeta({ meta: meta(WORKSPACE_A, "a1") });
    await repo.syncTaskMeta({ meta: meta(WORKSPACE_B, "b1") });
    const groupA = await repo.moveTaskToWorkspacePrivateGroup({
      workspacePath: WORKSPACE_A,
      taskId: "a1",
    });
    const groupB = await repo.moveTaskToWorkspacePrivateGroup({
      workspacePath: WORKSPACE_B,
      taskId: "b1",
    });
    // 同路径不同身份的远端工作区是另一个 key，私有组也不能串。
    await repo.syncTaskMeta({
      meta: meta(WORKSPACE_A, "r1", { workspaceIdentity: "remote-identity-a" }),
    });
    const remoteGroup = await repo.moveTaskToWorkspacePrivateGroup({
      workspacePath: WORKSPACE_A,
      workspaceIdentity: "remote-identity-a",
      taskId: "r1",
    });
    assert.notEqual(remoteGroup.group.id, groupA.group.id);

    const structureA = await repo.queryGroupedTaskViewStructure({
      workspaceScopes: [{ workspacePath: WORKSPACE_A }],
    });
    assert.deepEqual(
      structureA.groups.map((group) => group.id),
      [groupA.group.id],
    );
    assert.deepEqual(
      structureA.topLevelOrders.filter((order) => order.type === "group"),
      [
        {
          type: "group",
          groupId: groupA.group.id,
          sortOrder: topLevelGroupOrder(dbPath, groupA.group.id),
        },
      ],
    );
    assert.deepEqual(
      structureA.members.map((member) => `${member.groupId}:${member.taskId}`),
      [`${groupA.group.id}:a1`],
    );
    assert.equal(
      structureA.topLevelOrders.some(
        (order) => order.type === "group" && order.groupId === groupB.group.id,
      ),
      false,
      "其它工作区的私有组顺序行不得泄露",
    );
  });
});

test("人类重排不重写其它工作区私有组顺序，也不跨工作区写私有组", async () => {
  await withRepo(async (repo, dbPath) => {
    await repo.syncTaskMeta({ meta: meta(WORKSPACE_A, "a1") });
    await repo.syncTaskMeta({ meta: meta(WORKSPACE_B, "b1") });
    const groupA = await repo.moveTaskToWorkspacePrivateGroup({
      workspacePath: WORKSPACE_A,
      taskId: "a1",
    });
    const groupB = await repo.moveTaskToWorkspacePrivateGroup({
      workspacePath: WORKSPACE_B,
      taskId: "b1",
    });
    const foreignSortOrder = topLevelGroupOrder(dbPath, groupB.group.id);
    assert.notEqual(foreignSortOrder, null);

    await repo.applyGroupedTaskViewOrder({
      workspaceScopes: [{ workspacePath: WORKSPACE_A }],
      topLevelNodes: [{ type: "group", groupId: groupA.group.id }],
      groups: [
        { groupId: groupA.group.id, taskRefs: [{ workspacePath: WORKSPACE_A, taskId: "a1" }] },
      ],
    });

    assert.equal(
      topLevelGroupOrder(dbPath, groupB.group.id),
      foreignSortOrder,
      "其它工作区私有组的顺序行必须保留",
    );
    assert.equal(memberGroupId(dbPath, WORKSPACE_B, "b1"), groupB.group.id);
    assert.equal(memberGroupId(dbPath, WORKSPACE_A, "a1"), groupA.group.id);

    await assert.rejects(
      repo.applyGroupedTaskViewOrder({
        workspaceScopes: [{ workspacePath: WORKSPACE_A }],
        topLevelNodes: [{ type: "group", groupId: groupB.group.id }],
        groups: [],
      }),
      /当前 scope 外的私有分组/,
    );
    await assert.rejects(
      repo.applyGroupedTaskViewOrder({
        workspaceScopes: [{ workspacePath: WORKSPACE_A }, { workspacePath: WORKSPACE_B }],
        topLevelNodes: [],
        groups: [
          { groupId: groupA.group.id, taskRefs: [{ workspacePath: WORKSPACE_B, taskId: "b1" }] },
        ],
      }),
      /不能把其它 workspace 的 task 写入私有分组/,
    );
    assert.equal(memberGroupId(dbPath, WORKSPACE_B, "b1"), groupB.group.id);
  });
});

test("一次性 workspace bootstrap 不接管已在私有组内的任务", async () => {
  await withRepo(async (repo, dbPath) => {
    await repo.syncTaskMeta({ meta: meta(WORKSPACE_A, "a1") });
    await repo.syncTaskMeta({ meta: meta(WORKSPACE_A, "a2") });
    const privateGroup = await repo.moveTaskToWorkspacePrivateGroup({
      workspacePath: WORKSPACE_A,
      taskId: "a1",
    });

    const view = await repo.queryGroupedTaskView({
      workspaceScopes: [{ workspacePath: WORKSPACE_A }],
    });

    assert.equal(memberGroupId(dbPath, WORKSPACE_A, "a1"), privateGroup.group.id);
    const groupNode = view.nodes.find(
      (node) => node.type === "group" && node.group.id === privateGroup.group.id,
    );
    assert.ok(groupNode && groupNode.type === "group");
    assert.deepEqual(
      groupNode.tasks.map((task) => task.taskId),
      ["a1"],
    );
  });
});
