import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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

function privateGroupRows(dbPath: string): string[] {
  return withDb(dbPath, (db) =>
    (
      db
        .prepare(`SELECT group_id FROM task_groups WHERE group_id LIKE '${PRIVATE_GROUP_PREFIX}%'`)
        .all() as Array<{ group_id: string }>
    ).map((row) => row.group_id),
  );
}

function memberRows(dbPath: string, groupId: string): Array<{ task_id: string; sort_order: number }> {
  return withDb(dbPath, (db) =>
    db
      .prepare(
        `SELECT task_id, sort_order FROM task_group_members
         WHERE group_id = ? ORDER BY sort_order`,
      )
      .all(groupId) as Array<{ task_id: string; sort_order: number }>,
  );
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

test("同一 task 的元数据写与私有分组并发：按 task 串行，不留部分写入", async () => {
  await withRepo(async (repo, dbPath) => {
    await repo.syncTaskMeta({ meta: meta(WORKSPACE_A, "a1") });
    const globalGroup = await repo.createTaskGroup({ title: "全局组" });
    const globalSortOrder = topLevelGroupOrder(dbPath, globalGroup.id);
    await repo.initializeGroupedTaskAtTop({ workspacePath: WORKSPACE_A, taskId: "a1" });

    // 用户重命名、插件分组、手机标未读同时提交：三者共用 (workspace, task) 写链，
    // 组内成员关系与元数据不能互相覆盖，也不能留下"进了组但顶层顺序还在"的半状态。
    const [, grouping, unread] = await Promise.all([
      repo.updateTaskState({
        workspacePath: WORKSPACE_A,
        taskId: "a1",
        patch: { title: "并发重命名", titleOverridden: true },
      }),
      repo.moveTaskToWorkspacePrivateGroup({ workspacePath: WORKSPACE_A, taskId: "a1" }),
      repo.updateTaskState({
        workspacePath: WORKSPACE_A,
        taskId: "a1",
        patch: { unreadAt: 11 },
      }),
    ]);

    assert.equal(grouping.moved, true);
    assert.equal(memberGroupId(dbPath, WORKSPACE_A, "a1"), grouping.group.id);
    assert.equal(hasTaskTopOrder(dbPath, WORKSPACE_A, "a1"), false);
    assert.equal(topLevelGroupOrder(dbPath, globalGroup.id), globalSortOrder);
    assert.equal(unread.unreadAt, 11);
    const [finalMeta] = await repo.listTaskMetas({ workspacePath: WORKSPACE_A });
    assert.equal(finalMeta?.title, "并发重命名", "并发的重命名不能被分组写回退");
    assert.equal(finalMeta?.unreadAt, 11);
    assert.equal(memberRows(dbPath, grouping.group.id).length, 1, "同一 task 只能有一行成员关系");
  });
});

test("置顶与私有分组并发：无论谁先提交都只留一种结算，置顶不丢", async () => {
  await withRepo(async (repo, dbPath) => {
    for (let index = 0; index < 6; index++) {
      const taskId = `pin-race-${index}`;
      await repo.syncTaskMeta({ meta: meta(WORKSPACE_A, taskId) });
      await repo.initializeGroupedTaskAtTop({ workspacePath: WORKSPACE_A, taskId });

      // 两条写链同一 task：置顶一定留下；分组要么先提交成功，要么读到已置顶的行按拒绝结算。
      const moveOutcome = await Promise.all([
        repo.updateTaskState({
          workspacePath: WORKSPACE_A,
          taskId,
          patch: { pinned: true },
        }),
        repo
          .moveTaskToWorkspacePrivateGroup({ workspacePath: WORKSPACE_A, taskId })
          .then(() => null)
          .catch((error: unknown) => error),
      ]).then(([, error]) => error);

      const grouped = memberGroupId(dbPath, WORKSPACE_A, taskId);
      if (grouped === null) {
        assert.match(
          String(moveOutcome),
          /私有分组目标 task 不存在或不可见/,
          "被拒绝的分组必须来自已置顶的权威行，不能是别的原因",
        );
      } else {
        assert.equal(moveOutcome, null);
        assert.equal(groupCount(dbPath, grouped), 1, "成员行不能先于组行可见");
        assert.equal(hasTaskTopOrder(dbPath, WORKSPACE_A, taskId), false);
      }
    }

    const pinned = await repo.listTaskMetas({ workspacePath: WORKSPACE_A, pinned: true });
    assert.deepEqual(
      pinned.map((row) => row.taskId).sort(),
      Array.from({ length: 6 }, (_, index) => `pin-race-${index}`).sort(),
      "并发的分组不能吞掉置顶",
    );
  });
});

test("同工作区多会话并发分组：只建一个私有组，成员顺序互不覆盖", async () => {
  await withRepo(async (repo, dbPath) => {
    const taskIds = Array.from({ length: 12 }, (_, index) => `c-${index}`);
    for (const taskId of taskIds) {
      await repo.syncTaskMeta({ meta: meta(WORKSPACE_A, taskId) });
    }
    const globalGroup = await repo.createTaskGroup({ title: "全局组" });
    const globalSortOrder = topLevelGroupOrder(dbPath, globalGroup.id);

    const results = await Promise.all(
      taskIds.map((taskId) =>
        repo.moveTaskToWorkspacePrivateGroup({ workspacePath: WORKSPACE_A, taskId }),
      ),
    );

    assert.equal(new Set(results.map((result) => result.group.id)).size, 1);
    assert.deepEqual(privateGroupRows(dbPath), [results[0]!.group.id], "并发只允许建一个私有组");
    const orders = memberRows(dbPath, results[0]!.group.id);
    assert.equal(orders.length, taskIds.length);
    assert.equal(
      new Set(orders.map((row) => row.sort_order)).size,
      taskIds.length,
      "组内位置不能互相覆盖",
    );
    assert.deepEqual(orders.map((row) => row.task_id).sort(), [...taskIds].sort());
    for (const taskId of taskIds) {
      assert.equal(hasTaskTopOrder(dbPath, WORKSPACE_A, taskId), false);
    }
    assert.equal(topLevelGroupOrder(dbPath, globalGroup.id), globalSortOrder);
  });
});

test("并发分组期间的列表读取不会读到半状态", async () => {
  await withRepo(async (repo) => {
    const taskIds = Array.from({ length: 8 }, (_, index) => `read-${index}`);
    for (const taskId of taskIds) {
      await repo.syncTaskMeta({ meta: meta(WORKSPACE_A, taskId) });
    }

    const readStructure = async () => {
      const structure = await repo.queryGroupedTaskViewStructure({
        workspaceScopes: [{ workspacePath: WORKSPACE_A }],
      });
      const visibleGroupIds = new Set(structure.groups.map((group) => group.id));
      assert.ok(
        structure.groups.filter((group) => group.id.startsWith(PRIVATE_GROUP_PREFIX)).length <= 1,
        "同一工作区不可能同时看到两个私有组",
      );
      for (const member of structure.members) {
        assert.ok(visibleGroupIds.has(member.groupId), "成员行不能先于组行可见");
      }
      return structure;
    };

    await Promise.all([
      Promise.all(
        taskIds.map((taskId) =>
          repo.moveTaskToWorkspacePrivateGroup({ workspacePath: WORKSPACE_A, taskId }),
        ),
      ),
      Promise.all(Array.from({ length: 8 }, readStructure)),
    ]);

    // 最终结构对得上：成员数等于已提交的移动数，且每行都指向同一个私有组。
    const visibleMembers = await readStructure();
    assert.equal(
      visibleMembers.members.filter((member) => member.groupId.startsWith(PRIVATE_GROUP_PREFIX))
        .length,
      taskIds.length,
    );
    assert.equal(new Set(visibleMembers.members.map((member) => member.groupId)).size, 1);
  });
});

test("两个 Repo 连接并发分组同一工作区：只建一个私有组", async () => {
  await withRepo(async (repoA, dbPath) => {
    const repoB = new TaskIndexRepo(dbPath);
    try {
      const left = ["x-1", "x-2", "x-3"];
      const right = ["y-1", "y-2", "y-3"];
      for (const taskId of [...left, ...right]) {
        await repoA.syncTaskMeta({ meta: meta(WORKSPACE_A, taskId) });
      }

      await Promise.all([
        ...left.map((taskId) =>
          repoA.moveTaskToWorkspacePrivateGroup({ workspacePath: WORKSPACE_A, taskId }),
        ),
        ...right.map((taskId) =>
          repoB.moveTaskToWorkspacePrivateGroup({ workspacePath: WORKSPACE_A, taskId }),
        ),
      ]);

      const groups = privateGroupRows(dbPath);
      assert.equal(groups.length, 1, "两个连接必须收敛到同一个私有组");
      const orders = memberRows(dbPath, groups[0]!);
      assert.deepEqual(orders.map((row) => row.task_id).sort(), [...left, ...right].sort());
      assert.equal(new Set(orders.map((row) => row.sort_order)).size, 6);
    } finally {
      repoB.close();
    }
  });
});

test(
  "跨进程并发分组与元数据写：不报 SQLITE_BUSY，也不建出第二个私有组",
  { timeout: 60_000 },
  async (t) => {
    await withRepo(async (repo, dbPath) => {
      const taskIds = Array.from({ length: 10 }, (_, index) => `p-${index}`);
      for (const taskId of taskIds) {
        await repo.syncTaskMeta({ meta: meta(WORKSPACE_A, taskId) });
      }
      const [left, right] = [taskIds.slice(0, 5), taskIds.slice(5)];
      const moduleUrl = new URL("../src/session/taskIndexRepo.ts", import.meta.url).href;
      const childCode = `
      import { TaskIndexRepo } from ${JSON.stringify(moduleUrl)};
      const repo = new TaskIndexRepo(process.env.GROUP_TEST_DB);
      await repo.ensureReady();
      const taskIds = JSON.parse(process.env.GROUP_TEST_TASKS);
      process.once("message", async () => {
        try {
          for (const taskId of taskIds) {
            await repo.moveTaskToWorkspacePrivateGroup({
              workspacePath: process.env.GROUP_TEST_WORKSPACE, taskId
            });
            await repo.updateTaskState({
              workspacePath: process.env.GROUP_TEST_WORKSPACE,
              taskId,
              patch: { title: "writer-title", titleOverridden: true }
            });
          }
          process.send({ done: taskIds.length });
        } catch (error) {
          process.send({ error: String(error) });
        } finally {
          repo.close();
          process.disconnect();
        }
      });
      process.send({ ready: true });
    `;
      const writers = [left, right].map((group) => {
        const child = spawn(
          process.execPath,
          ["--import", "tsx", "--input-type=module", "--eval", childCode],
          {
            env: {
              ...process.env,
              GROUP_TEST_DB: dbPath,
              GROUP_TEST_WORKSPACE: WORKSPACE_A,
              GROUP_TEST_TASKS: JSON.stringify(group),
            },
            stdio: ["ignore", "ignore", "pipe", "ipc"],
          },
        );
        t.after(() => {
          child.kill();
        });
        let stderr = "";
        child.stderr?.on("data", (data) => {
          stderr += String(data);
        });
        const ready = new Promise<void>((resolve, reject) => {
          child.once("error", reject);
          child.on("message", (message) => {
            if ((message as { ready?: boolean }).ready) resolve();
          });
          child.once("exit", () => reject(new Error(stderr || "writer exited before ready")));
        });
        const result = new Promise<number>((resolve, reject) => {
          child.once("error", reject);
          child.on("message", (message) => {
            const payload = message as { done?: number; error?: string };
            if (payload.error) reject(new Error(payload.error));
            if (typeof payload.done === "number") resolve(payload.done);
          });
          child.once("exit", () => reject(new Error(stderr || "writer exited before result")));
        });
        return { child, ready, result };
      });

      await Promise.all(writers.map((writer) => writer.ready));
      for (const writer of writers) writer.child.send("move");
      const done = await Promise.all(writers.map((writer) => writer.result));
      assert.deepEqual(done, [left.length, right.length]);

      const groups = privateGroupRows(dbPath);
      assert.equal(groups.length, 1, "跨进程并发只能建一个私有组");
      const orders = memberRows(dbPath, groups[0]!);
      assert.deepEqual(orders.map((row) => row.task_id).sort(), [...taskIds].sort());
      assert.equal(
        new Set(orders.map((row) => row.sort_order)).size,
        taskIds.length,
        "跨进程追加的组内位置不能重复",
      );
      for (const taskId of taskIds) {
        assert.equal(hasTaskTopOrder(dbPath, WORKSPACE_A, taskId), false);
      }
      const metas = await repo.listTaskMetas({ workspacePath: WORKSPACE_A });
      assert.deepEqual(
        metas.map((row) => row.title),
        taskIds.map(() => "writer-title"),
        "并发分组不能回退同事务附近的元数据写",
      );
    });
  },
);
