/**
 * 私有 stdio 项目目录读取适配器（OpenSpec 3.1 的插件项目目录读面）：参数严格空、显式超时、
 * 信号透传、不重试、响应严格校验，「不可用」不向插件泄露原因。
 *
 * 运行（仓库根目录）：
 * `pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-projects.test.ts`
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  zcodeProtocolMethods,
  type ZCodeNativePluginProjectsPageResult,
  type ZCodeNativePluginProjectsView,
} from "@picode/shared";
import type { ZCodeProtocolAgentServerContext } from "./server-types.js";
import {
  NATIVE_PLUGIN_PROJECTS_TIMEOUT_MS,
  createNativePluginProjectsPageReader,
  createNativePluginProjectsReader,
} from "./native-plugin-projects.js";

const VIEW: ZCodeNativePluginProjectsView = {
  revision: 5,
  projects: [
    { memberId: "member-alpha", kind: "local" },
    { memberId: "member-beta", kind: "remote" },
  ],
  truncated: false,
};

interface RequestCall {
  method: string;
  params: unknown;
  options?: { signal?: AbortSignal; timeoutMs?: number };
}

/**
 * 假传输：不按 `resultSchema` 解析，把 Host 应答原样交给适配器。
 * 这样「响应严格校验」测的是适配器自己的交付边界，而不是传输层顺手做的解析。
 */
function createFakeClient(respond: (call: RequestCall) => unknown) {
  const calls: RequestCall[] = [];
  const client: Pick<ZCodeProtocolAgentServerContext, "requestClient"> = {
    async requestClient<T>(
      method: Parameters<ZCodeProtocolAgentServerContext["requestClient"]>[0],
      params: unknown,
      _resultSchema: unknown,
      options?: { signal?: AbortSignal; timeoutMs?: number },
    ): Promise<T> {
      const call: RequestCall = { method, params, options };
      calls.push(call);
      return respond(call) as T;
    },
  };
  return { calls, client };
}

test("reads the committed path-free projection with strictly empty params and an explicit timeout", async () => {
  const { calls, client } = createFakeClient(() => ({ status: "available", view: VIEW }));
  const reader = createNativePluginProjectsReader(client);
  const controller = new AbortController();

  assert.deepEqual(await reader(controller.signal), VIEW);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.method, zcodeProtocolMethods.nativePluginReadProjects);
  assert.equal(calls[0]?.method, "nativePlugin/readProjects");
  // 严格空参数：插件不能自报工作区、附件、成员 id 或路径。
  assert.deepEqual(calls[0]?.params, {});
  assert.deepEqual(Object.keys(calls[0]?.params as Record<string, unknown>), []);
  // 显式超时与调用方的取消信号都交给传输层，适配器自己不再计时。
  assert.equal(calls[0]?.options?.timeoutMs, NATIVE_PLUGIN_PROJECTS_TIMEOUT_MS);
  assert.ok(
    Number.isSafeInteger(NATIVE_PLUGIN_PROJECTS_TIMEOUT_MS) &&
      NATIVE_PLUGIN_PROJECTS_TIMEOUT_MS > 0,
  );
  assert.equal(calls[0]?.options?.signal, controller.signal);
});

test("rejects without a retry when the Host answers unavailable", async () => {
  const { calls, client } = createFakeClient(() => ({ status: "unavailable" }));
  const reader = createNativePluginProjectsReader(client);

  await assert.rejects(reader(new AbortController().signal), (error: unknown) => {
    // 固定文案：没有窗口目录、远端 Host、读取失败与请求失败对插件都是同一件事。
    assert.equal((error as Error).message, "Host project directory is unavailable");
    assert.equal((error as { cause?: unknown }).cause, undefined);
    return true;
  });
  assert.equal(calls.length, 1);
});

test("rejects responses outside the path-free view contract", async () => {
  const invalid: unknown[] = [
    // 路径、身份键、别名与成员数量越界都不在交付契约里。
    {
      status: "available",
      view: { ...VIEW, projects: [{ ...VIEW.projects[0], workspacePath: "/secret" }] },
    },
    {
      status: "available",
      view: { ...VIEW, projects: [{ ...VIEW.projects[0], workspaceIdentity: "remote:x" }] },
    },
    {
      status: "available",
      view: { ...VIEW, projects: [{ ...VIEW.projects[0], alias: "Private" }] },
    },
    { status: "available", view: { ...VIEW, total: 2 } },
    { status: "available", view: { ...VIEW, revision: 0 } },
    { status: "available", view: { ...VIEW, truncated: "no" } },
    { status: "available", view: { ...VIEW, projects: [{ memberId: "m", kind: "ssh" }] } },
    { status: "unavailable", view: VIEW },
    { status: "available" },
    { status: "ok" },
    null,
  ];

  for (const response of invalid) {
    const { calls, client } = createFakeClient(() => response);
    const reader = createNativePluginProjectsReader(client);
    await assert.rejects(
      reader(new AbortController().signal),
      `expected the adapter to reject ${JSON.stringify(response)}`,
    );
    assert.equal(calls.length, 1);
  }
});

test("forwards the caller signal and fails closed when the request is cancelled", async () => {
  const controller = new AbortController();
  const { calls, client } = createFakeClient(() => {
    controller.abort();
    throw new Error("Client request cancelled: nativePlugin/readProjects");
  });
  const reader = createNativePluginProjectsReader(client);

  await assert.rejects(reader(controller.signal), /cancelled/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.options?.signal, controller.signal);
  assert.equal(controller.signal.aborted, true);
});

test("does not retry after a request timeout", async () => {
  const { calls, client } = createFakeClient(() => {
    throw new Error("Client request timed out: nativePlugin/readProjects");
  });
  const reader = createNativePluginProjectsReader(client);

  await assert.rejects(reader(new AbortController().signal), /timed out/);
  // 超时即放弃：重试会把「读一次」变成隐含的重放。
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.options?.timeoutMs, NATIVE_PLUGIN_PROJECTS_TIMEOUT_MS);
});

/** 一页：`projects.list` 的显式分页选择器必须原样出现在帧参数里。 */
const PAGE = {
  revision: 5,
  projects: [{ memberId: "member-alpha", kind: "local" as const }],
  offset: 1,
  hasMore: true,
  nextOffset: 2,
};

test("sends the explicit page selector and delivers one page", async () => {
  const { calls, client } = createFakeClient(() => ({ status: "page", view: PAGE }));
  const reader = createNativePluginProjectsPageReader(client);
  const controller = new AbortController();

  assert.deepEqual(await reader({ offset: 1, revision: 5 }, controller.signal), {
    status: "page",
    view: PAGE,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.method, zcodeProtocolMethods.nativePluginReadProjects);
  // 分页帧仍然只有选择器：没有工作区、附件、成员或路径。
  assert.deepEqual(calls[0]?.params, { page: { offset: 1, revision: 5 } });
  assert.deepEqual(Object.keys(calls[0]?.params as Record<string, unknown>), ["page"]);
  assert.equal(calls[0]?.options?.timeoutMs, NATIVE_PLUGIN_PROJECTS_TIMEOUT_MS);
  assert.equal(calls[0]?.options?.signal, controller.signal);
});

test("rejects a forged page selector before sending any frame", async () => {
  const { calls, client } = createFakeClient(() => ({ status: "page", view: PAGE }));
  const reader = createNativePluginProjectsPageReader(client);
  const forged = [
    { offset: -1, revision: 5 },
    { offset: 0, revision: 0 },
    { offset: 0, revision: 5, limit: 0 },
    { memberId: "member-alpha", offset: 0, revision: 5 },
    { offset: 0, revision: 5, workspacePath: "/secret" },
  ];
  for (const page of forged) {
    await assert.rejects(reader(page as never, new AbortController().signal));
  }
  assert.equal(calls.length, 0);
});

test("passes the stable conflict code through and never retries it", async () => {
  const { calls, client } = createFakeClient(() => ({
    status: "failed",
    code: "revision_conflict",
  }));
  const reader = createNativePluginProjectsPageReader(client);

  const result: ZCodeNativePluginProjectsPageResult = await reader(
    { offset: 0, revision: 4 },
    new AbortController().signal,
  );
  assert.deepEqual(result, { status: "failed", code: "revision_conflict" });
  assert.equal(calls.length, 1);
});

test("folds unavailable and non-page answers into one unavailable result", async () => {
  for (const response of [
    { status: "unavailable" },
    // 整份快照不在分页交付面上：不把它当成一页交给插件。
    { status: "available", view: VIEW },
  ]) {
    const { calls, client } = createFakeClient(() => response);
    const reader = createNativePluginProjectsPageReader(client);
    assert.deepEqual(await reader({ offset: 0, revision: 5 }, new AbortController().signal), {
      status: "unavailable",
    });
    assert.equal(calls.length, 1);
  }
});

test("rejects off-contract page responses", async () => {
  for (const response of [
    { status: "page", view: { ...PAGE, nextOffset: undefined } },
    { status: "page", view: { ...PAGE, projects: [{ ...PAGE.projects[0], workspacePath: "/secret" }] } },
    { status: "page", view: { ...PAGE, revision: 0 } },
    { status: "page" },
    { status: "failed", code: "stale" },
    { status: "ok" },
  ]) {
    const { calls, client } = createFakeClient(() => response);
    const reader = createNativePluginProjectsPageReader(client);
    await assert.rejects(
      reader({ offset: 0, revision: 5 }, new AbortController().signal),
      `expected the adapter to reject ${JSON.stringify(response)}`,
    );
    assert.equal(calls.length, 1);
  }
});