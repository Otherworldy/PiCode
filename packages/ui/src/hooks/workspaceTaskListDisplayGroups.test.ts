import assert from "node:assert/strict";
import test from "node:test";
import type { ZCodeTaskMeta } from "@picode/shared";
import { buildWorkspaceTaskListDisplayGroups } from "./workspaceTaskListDisplayGroups.js";
import { attachTaskListRowActivity, getTaskListAttention } from "../v4/taskListRowActivity.js";

const workspacePath = "/workspace";
const task: ZCodeTaskMeta = {
  taskId: "session",
  traceId: "trace",
  workspacePath,
  title: "Question",
  mode: "build",
  createdAt: 1,
  updatedAt: 2,
  status: "running",
};

function taskWithPending(count: number, interactionId?: string) {
  return attachTaskListRowActivity(
    {
      ...task,
      ...(interactionId
        ? { pendingInteraction: { interactionId, kind: "userInput" as const } }
        : {}),
    },
    {
      phase: "running",
      lastActivityAt: 2,
      hasBackgroundWork: false,
      ...(count ? { pendingInteractions: { permissionCount: 0, userInputCount: count } } : {}),
    },
  );
}

test("sidebar groups update when an ask appears, changes, or settles without other row changes", () => {
  type Params = Parameters<typeof buildWorkspaceTaskListDisplayGroups>[0];
  let previousGroupsByWorkspaceKey: Params["previousGroupsByWorkspaceKey"] = new Map();
  function render(meta: ZCodeTaskMeta) {
    const result = buildWorkspaceTaskListDisplayGroups({
      queryConfigs: [
        {
          scope: { workspacePath },
          workspaceKey: workspacePath,
          visibleLimit: 5,
          queryKey: "query",
        },
      ],
      resultsByQueryKey: {
        query: {
          taskKeys: ["session"],
          total: 1,
          hasMore: false,
          fetchedAt: 2,
          invalidationVersion: 0,
          stale: false,
          partial: false,
          loadingShardKeys: [],
          failedShardKeys: [],
          descriptor: {
            kind: "workspace",
            sortBy: "updated",
            search: "",
            expanded: false,
            visibleLimit: 5,
            workspaceKeys: [workspacePath],
          },
        },
      },
      taskMetaByEntityKey: { session: meta },
      taskUnreadOverlayByEntityKey: {},
      optimisticTaskOverlayByWorkspaceKey: new Map(),
      previousGroupsByWorkspaceKey,
      sortBy: "updated",
    });
    previousGroupsByWorkspaceKey = result.cache;
    return result.groups[0]!;
  }
  const initial = render(taskWithPending(0));
  const waiting = render(taskWithPending(2, "ask-1"));
  assert.notEqual(waiting, initial);
  assert.equal(waiting.items[0]?.pendingInteraction?.interactionId, "ask-1");
  assert.equal(render(taskWithPending(2, "ask-1")), waiting);
  assert.equal(
    render(taskWithPending(2, "ask-2")).items[0]?.pendingInteraction?.interactionId,
    "ask-2",
  );
  const oneLeft = render(taskWithPending(1, "ask-2"));
  assert.deepEqual(getTaskListAttention(oneLeft.items[0]!), { kind: "userInput", count: 1 });
  const answered = render(taskWithPending(0));
  assert.equal(answered.items[0]?.pendingInteraction, undefined);
  assert.equal(getTaskListAttention(answered.items[0]!), null);
});
