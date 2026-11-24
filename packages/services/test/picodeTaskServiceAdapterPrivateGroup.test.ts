import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ZCodeTaskMeta, ZCodeWorkspaceTaskListChanged } from "@picode/shared";
import { TaskIndexRepo } from "../src/session/taskIndexRepo.js";
import {
  createZCodeTaskServiceAdapter,
  type ZCodeWorkspacePrivateGroupPort,
} from "../src/picode-agent/picodeTaskServiceAdapter.js";

const WORKSPACE = "/example/adapter-private-group";

function meta(taskId: string, overrides: Partial<ZCodeTaskMeta> = {}): ZCodeTaskMeta {
  return {
    taskId,
    traceId: `trace-${taskId}` as ZCodeTaskMeta["traceId"],
    workspacePath: WORKSPACE,
    title: taskId,
    mode: "build",
    provider: "glm",
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  } as ZCodeTaskMeta;
}

type Emitted = {
  target: { workspacePath: string; workspaceIdentity?: string; taskId?: string };
  reason: ZCodeWorkspaceTaskListChanged["reason"];
  hasMeta: boolean;
};

async function withAdapter(
  run: (input: {
    service: ZCodeWorkspacePrivateGroupPort;
    repo: TaskIndexRepo;
    emitted: Emitted[];
  }) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), "zcode-adapter-private-group-"));
  const repo = new TaskIndexRepo(join(dir, "tasks.sqlite"));
  const emitted: Emitted[] = [];
  const service = createZCodeTaskServiceAdapter({
    taskIndexRepo: repo,
    zcodeAgentService: {
      disposeAll() {},
    } as unknown as Parameters<typeof createZCodeTaskServiceAdapter>[0]["zcodeAgentService"],
    taskIndexSyncer: {
      onSessionTerminalEvent: () => ({ dispose() {} }),
      onSessionReadyEvent: () => ({ dispose() {} }),
      disposeAll() {},
      emitWorkspaceTaskListChanged(
        target: Emitted["target"],
        taskMeta: ZCodeTaskMeta | undefined,
        reason: Emitted["reason"],
      ) {
        emitted.push({ target, reason, hasMeta: taskMeta !== undefined });
      },
    } as unknown as Parameters<typeof createZCodeTaskServiceAdapter>[0]["taskIndexSyncer"],
  });
  try {
    await run({ service, repo, emitted });
  } finally {
    service.disposeAll();
    repo.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test("私有分组写成功后按既有口径广播一次 task_meta_changed", async () => {
  await withAdapter(async ({ service, repo, emitted }) => {
    await repo.syncTaskMeta({ meta: meta("a1") });

    const result = await service.moveTaskToWorkspacePrivateGroup({
      workspacePath: WORKSPACE,
      taskId: "a1",
    });

    assert.equal(result.moved, true);
    // grouped 结构变更没有单任务 meta：只发 scope 级重读信号，不带 taskMeta/taskId。
    assert.deepEqual(emitted, [
      {
        target: { workspacePath: WORKSPACE, workspaceIdentity: undefined },
        reason: "task_meta_changed",
        hasMeta: false,
      },
    ]);
  });
});

test("领域拒绝时不广播列表变更", async () => {
  await withAdapter(async ({ service, repo, emitted }) => {
    await repo.syncTaskMeta({ meta: meta("pinned"), pinned: true });

    await assert.rejects(
      service.moveTaskToWorkspacePrivateGroup({ workspacePath: WORKSPACE, taskId: "pinned" }),
      /私有分组目标 task 不存在或不可见/,
    );

    assert.deepEqual(emitted, []);
  });
});

test("重复分组仍按领域结果广播（moved=false 也说明结构已确认）", async () => {
  await withAdapter(async ({ service, repo, emitted }) => {
    await repo.syncTaskMeta({ meta: meta("a1") });
    const first = await service.moveTaskToWorkspacePrivateGroup({
      workspacePath: WORKSPACE,
      taskId: "a1",
    });
    emitted.length = 0;

    const replay = await service.moveTaskToWorkspacePrivateGroup({
      workspacePath: WORKSPACE,
      taskId: "a1",
      groupId: first.group.id,
    });

    assert.equal(replay.moved, false);
    assert.equal(replay.group.id, first.group.id);
    assert.equal(emitted.length, 1);
  });
});
