/**
 * 原生插件客户端附件帧（task 1.3）验收：真实 stdio 协议入口 + 真实运行时授权 owner。
 *
 * 覆盖 `docs/specs/picode-native-plugin-host-api.md` 的「客户端附件注入」：
 * - 载荷只接受 Host 选出的 attachmentId / clientKind / 实际连接代次 / 工作区，
 *   多写一个 principal 字段整帧被拒；
 * - 同一 attachmentId 重连必须让代次前进，旧连接的 attach 与 detach 都被拒，
 *   因此迟到 detach 不会撤销新连接的附件与绑定；
 * - 已关闭连接的登记迟到：未知附件的 detach 先到时仍记下关闭水位，迟到的同代或更旧
 *   attach 被拒，只有代次真正前进的连接能登记；
 * - 远端 workspace 不在本机 Host 范围内：回答 `unsupported-scope` 且不登记附件；
 * - 附件按（连接，工作区）登记，一个连接可以为多个工作区各持一份。
 *
 * 运行（仓库根目录）：
 * `pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-attachment.test.ts`
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { zcodeProtocolMethods } from "@picode/shared";
import {
  attachmentIdFor,
  createProtocolNativePluginAttachment,
} from "./native-plugin-attachment.js";
import { NativePluginRuntimeAuthority } from "./native-plugin-runtime-authority.js";

const WORKSPACE_PATH = "D:/work/panel-demo";
const OTHER_WORKSPACE_PATH = "D:/work/other-demo";
const REMOTE_IDENTITY = "remote:ssh:example.invalid:22:dev:/repo";
const ATTACHMENT = "connection-attachment-1";

const workspace = { workspacePath: WORKSPACE_PATH, workspaceKey: WORKSPACE_PATH };
const otherWorkspace = { workspacePath: OTHER_WORKSPACE_PATH, workspaceKey: OTHER_WORKSPACE_PATH };
const remoteWorkspace = {
  workspacePath: "/remote/repo",
  workspaceIdentity: REMOTE_IDENTITY,
  workspaceKey: REMOTE_IDENTITY,
};

function attachParams(overrides: Record<string, unknown> = {}) {
  return {
    action: "attach" as const,
    attachmentId: ATTACHMENT,
    clientKind: "desktop" as const,
    connectionGeneration: 1,
    workspace,
    ...overrides,
  };
}

function detachParams(overrides: Record<string, unknown> = {}) {
  return {
    action: "detach" as const,
    attachmentId: ATTACHMENT,
    connectionGeneration: 1,
    workspace,
    ...overrides,
  };
}

async function withRuntime(run: (runtime: NativePluginRuntimeAuthority) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "picode-native-plugin-attachment-"));
  const runtime = new NativePluginRuntimeAuthority({
    env: {
      HOME: join(root, "home"),
      PI_CODING_AGENT_DIR: join(root, "agent"),
      USERPROFILE: join(root, "home"),
      ZCODE_DESKTOP_HOME_DIR: join(root, "home"),
      ZCODE_STORAGE_DIR: join(root, "store"),
    },
    storageRoot: join(root, "store", "cli", "plugins"),
  });
  try {
    await run(runtime);
  } finally {
    await runtime.dispose();
    await rm(root, { force: true, recursive: true });
  }
}

test("the private frame registers host-selected attachments and rejects principal fields", async () => {
  await withRuntime(async (runtime) => {
    const handler = createHandler(runtime);
    // attach 成功回执交付本 Host 标识：请求帧自报的 hostId 仍被整帧拒绝，见下面的注入用例。
    assert.deepEqual(await handler.request(attachParams()), {
      hostId: runtime.hostId,
      status: "ok",
    });

    const attachment = runtime.authority.readAttachment(attachmentIdFor(ATTACHMENT, workspace));
    assert.ok(attachment, "attach must register a real attachment");
    assert.equal(attachment.kind, "desktop");
    assert.equal(attachment.profile, "desktop-continuous");
    assert.equal(attachment.workspaceKey, WORKSPACE_PATH);

    // 载荷不能自带 principal 或交付链路：整帧拒绝，不登记第二份附件。
    for (const injected of [
      { hostId: "other-host" },
      { principal: "renderer" },
      { profile: "web-remote-replayable" },
      { workspaceKey: OTHER_WORKSPACE_PATH },
    ]) {
      assert.deepEqual(await handler.request(attachParams(injected)), {
        status: "error",
        code: "invalid-operation",
      });
    }
    assert.equal(
      runtime.authority.readAttachment(attachmentIdFor(ATTACHMENT, workspace)),
      attachment,
    );

    // 手机复用同一帧，但 kind 由 Host 按连接给出，交付链路随之推导。
    assert.deepEqual(
      await handler.request(attachParams({ clientKind: "mobile", connectionGeneration: 2 })),
      { hostId: runtime.hostId, status: "ok" },
    );
    const mobile = runtime.authority.readAttachment(attachmentIdFor(ATTACHMENT, workspace));
    assert.equal(mobile?.kind, "mobile");
    assert.equal(mobile?.profile, "web-remote-replayable");
    assert.ok(mobile && mobile.generation > attachment.generation);
  });
});

test("an active attach retry preserves authority for the same canonical scope and kind", async () => {
  await withRuntime(async (runtime) => {
    const handler = createHandler(runtime);
    const scoped = { ...workspace, workspaceIdentity: "local-scope" };
    const attachmentId = attachmentIdFor(ATTACHMENT, scoped);
    assert.deepEqual(await handler.request(attachParams({ workspace: scoped })), {
      hostId: runtime.hostId,
      status: "ok",
    });
    const active = runtime.authority.readAttachment(attachmentId);
    assert.ok(active);
    assert.deepEqual(
      await handler.request(
        attachParams({
          workspace: {
            ...scoped,
            workspaceIdentity: " local-scope ",
            workspacePath: OTHER_WORKSPACE_PATH,
          },
        }),
      ),
      { hostId: runtime.hostId, status: "ok" },
    );
    assert.equal(
      runtime.clientAttachments.attachClient({ ...active, connectionGeneration: 1 }),
      active,
    );
    assert.deepEqual(
      await handler.request(attachParams({ workspace: scoped, clientKind: "mobile" })),
      {
        status: "error",
        code: "stale-generation",
      },
    );
    assert.throws(
      () =>
        runtime.clientAttachments.attachClient({
          ...active,
          workspaceKey: OTHER_WORKSPACE_PATH,
          connectionGeneration: 1,
        }),
      { code: "plugin_runtime_stale_attachment" },
    );
    assert.equal(runtime.authority.readAttachment(attachmentId), active);
  });
});

test("a stale detach cannot revoke the newer connection's attachment", async () => {
  await withRuntime(async (runtime) => {
    const handler = createHandler(runtime);
    const attachmentId = attachmentIdFor(ATTACHMENT, workspace);

    assert.deepEqual(await handler.request(attachParams({ connectionGeneration: 1 })), {
      hostId: runtime.hostId,
      status: "ok",
    });
    // 同一 attachmentId 重连：代次必须前进，旧连接的迟到 attach 被拒。
    assert.deepEqual(await handler.request(attachParams({ connectionGeneration: 2 })), {
      hostId: runtime.hostId,
      status: "ok",
    });
    assert.deepEqual(await handler.request(attachParams({ connectionGeneration: 1 })), {
      status: "error",
      code: "stale-generation",
    });

    const current = runtime.authority.readAttachment(attachmentId);
    assert.ok(current);
    // 旧端口迟到的 detach：明确拒绝，新连接的附件仍在。
    assert.deepEqual(await handler.request(detachParams({ connectionGeneration: 1 })), {
      status: "error",
      code: "stale-generation",
    });
    assert.equal(runtime.authority.readAttachment(attachmentId), current);
    assert.equal(runtime.clientAttachments.readConnectionGeneration(attachmentId), 2);

    // 当前连接的 detach 正常回收；重复 detach 幂等。
    assert.deepEqual(await handler.request(detachParams({ connectionGeneration: 2 })), {
      status: "ok",
    });
    assert.equal(runtime.authority.readAttachment(attachmentId), undefined);
    for (const generation of [1, 2]) {
      assert.deepEqual(await handler.request(attachParams({ connectionGeneration: generation })), {
        status: "error",
        code: "stale-generation",
      });
      assert.equal(runtime.authority.readAttachment(attachmentId), undefined);
    }
    assert.deepEqual(await handler.request(detachParams({ connectionGeneration: 2 })), {
      status: "ok",
    });
  });
});

test("a close before attach fences the delayed attach", async () => {
  await withRuntime(async (runtime) => {
    const handler = createHandler(runtime);
    const closedBeforeAttach = attachmentIdFor("closed-before-attach", workspace);
    const closedOnSameGeneration = attachmentIdFor("closed-on-same-generation", workspace);

    // 已关闭连接的登记迟到：attach 还没到，该连接的关闭帧先到。此时必须记下关闭水位，
    // 否则之后迟到的同代或更旧 attach 会凭空建出一个已经关闭的连接。
    // 本次没有活动附件可回收，仍按「不是当前代次」回答 stale（spec: detach 代次不是当前值
    // 同样返回 stale-generation），但栅栏留下。
    assert.deepEqual(
      await handler.request(
        detachParams({ attachmentId: "closed-before-attach", connectionGeneration: 5 }),
      ),
      { status: "error", code: "stale-generation" },
    );
    // 水位可读，但没有附件登记：关闭帧只留栅栏，不签发任何授权。
    assert.equal(runtime.clientAttachments.readConnectionGeneration(closedBeforeAttach), 5);
    assert.equal(runtime.authority.readAttachment(closedBeforeAttach), undefined);

    // 迟到的 attach N 与更旧的代次都被水位挡住，且不会登记附件。
    for (const generation of [4, 5]) {
      assert.deepEqual(
        await handler.request(
          attachParams({ attachmentId: "closed-before-attach", connectionGeneration: generation }),
        ),
        { status: "error", code: "stale-generation" },
      );
      assert.equal(runtime.authority.readAttachment(closedBeforeAttach), undefined);
    }
    // 代次真正前进后才登记，栅栏随活动代次一起作废。
    assert.deepEqual(
      await handler.request(
        attachParams({ attachmentId: "closed-before-attach", connectionGeneration: 6 }),
      ),
      { hostId: runtime.hostId, status: "ok" },
    );
    assert.ok(runtime.authority.readAttachment(closedBeforeAttach));

    // 同一代次的 detach 先行同理：attach N 被拒，attach N+1 正常登记。
    assert.deepEqual(
      await handler.request(
        detachParams({ attachmentId: "closed-on-same-generation", connectionGeneration: 3 }),
      ),
      { status: "error", code: "stale-generation" },
    );
    assert.deepEqual(
      await handler.request(
        attachParams({ attachmentId: "closed-on-same-generation", connectionGeneration: 3 }),
      ),
      { status: "error", code: "stale-generation" },
    );
    assert.equal(runtime.authority.readAttachment(closedOnSameGeneration), undefined);
    assert.deepEqual(
      await handler.request(
        attachParams({ attachmentId: "closed-on-same-generation", connectionGeneration: 4 }),
      ),
      { hostId: runtime.hostId, status: "ok" },
    );
    assert.ok(runtime.authority.readAttachment(closedOnSameGeneration));

    // 水位上的重复关闭是幂等的 ok：它既不追加代次下限，也不回收已登记的附件。
    assert.deepEqual(
      await handler.request(
        detachParams({ attachmentId: "closed-on-same-generation", connectionGeneration: 4 }),
      ),
      { status: "ok" },
    );
    assert.equal(runtime.authority.readAttachment(closedOnSameGeneration), undefined);
    assert.deepEqual(
      await handler.request(
        detachParams({ attachmentId: "closed-on-same-generation", connectionGeneration: 4 }),
      ),
      { status: "ok" },
    );
  });
});

test("a close for the next connection fences it without revoking the active attachment", async () => {
  await withRuntime(async (runtime) => {
    const handler = createHandler(runtime);
    const attachmentId = attachmentIdFor(ATTACHMENT, workspace);

    assert.deepEqual(await handler.request(attachParams({ connectionGeneration: 1 })), {
      hostId: runtime.hostId,
      status: "ok",
    });
    const active = runtime.authority.readAttachment(attachmentId);
    assert.ok(active);

    // 控制帧乱序：N+1 的关闭先到。既不能回收 N，也不能让迟到的 N+1 attach 复活。
    assert.deepEqual(await handler.request(detachParams({ connectionGeneration: 2 })), {
      status: "error",
      code: "stale-generation",
    });
    assert.equal(runtime.authority.readAttachment(attachmentId), active);
    assert.equal(runtime.clientAttachments.readConnectionGeneration(attachmentId), 1);
    assert.deepEqual(await handler.request(attachParams({ connectionGeneration: 2 })), {
      status: "error",
      code: "stale-generation",
    });
    assert.equal(runtime.authority.readAttachment(attachmentId), active);

    // 活动代次的精确重试仍然复用原授权对象：乱序关闭不影响已建立的连接。
    assert.deepEqual(await handler.request(attachParams({ connectionGeneration: 1 })), {
      hostId: runtime.hostId,
      status: "ok",
    });
    assert.equal(runtime.authority.readAttachment(attachmentId), active);

    // 关闭 N 后 N 与已栅栏的 N+1 都不可再附着，只有真正的新代次能登记。
    assert.deepEqual(await handler.request(detachParams({ connectionGeneration: 1 })), {
      status: "ok",
    });
    assert.equal(runtime.authority.readAttachment(attachmentId), undefined);
    for (const generation of [1, 2]) {
      assert.deepEqual(await handler.request(attachParams({ connectionGeneration: generation })), {
        status: "error",
        code: "stale-generation",
      });
      assert.equal(runtime.authority.readAttachment(attachmentId), undefined);
    }
    assert.deepEqual(await handler.request(attachParams({ connectionGeneration: 3 })), {
      hostId: runtime.hostId,
      status: "ok",
    });
    assert.ok(runtime.authority.readAttachment(attachmentId));
  });
});

test("retired connections cannot exhaust the live attachment registry", async () => {
  await withRuntime(async (runtime) => {
    const handler = createHandler(runtime);
    for (let i = 1; i <= 4_100; i++) {
      const attachmentId = `closed-${i}`;
      assert.deepEqual(
        await handler.request(attachParams({ attachmentId, connectionGeneration: i })),
        { hostId: runtime.hostId, status: "ok" },
      );
      assert.deepEqual(
        await handler.request(detachParams({ attachmentId, connectionGeneration: i })),
        { status: "ok" },
      );
    }
    assert.deepEqual(
      await handler.request(
        attachParams({ attachmentId: "closed-4100", connectionGeneration: 4_100 }),
      ),
      { status: "error", code: "stale-generation" },
    );
    assert.deepEqual(await handler.request(attachParams({ connectionGeneration: 4_101 })), {
      hostId: runtime.hostId,
      status: "ok",
    });
  });
});

test("attachments are per workspace and remote scopes register nothing", async () => {
  await withRuntime(async (runtime) => {
    const handler = createHandler(runtime);
    assert.deepEqual(await handler.request(attachParams()), {
      hostId: runtime.hostId,
      status: "ok",
    });
    assert.deepEqual(await handler.request(attachParams({ workspace: otherWorkspace })), {
      hostId: runtime.hostId,
      status: "ok",
    });
    // 同一连接的两个工作区各自登记，互不覆盖。
    assert.ok(runtime.authority.readAttachment(attachmentIdFor(ATTACHMENT, workspace)));
    assert.ok(runtime.authority.readAttachment(attachmentIdFor(ATTACHMENT, otherWorkspace)));

    // 远端 workspace：本机 Host 不冒充远端授权，回答不支持且不登记附件。
    assert.deepEqual(await handler.request(attachParams({ workspace: remoteWorkspace })), {
      status: "error",
      code: "unsupported-scope",
    });
    assert.deepEqual(await handler.request(detachParams({ workspace: remoteWorkspace })), {
      status: "error",
      code: "unsupported-scope",
    });
    assert.equal(
      runtime.authority.readAttachment(attachmentIdFor(ATTACHMENT, remoteWorkspace)),
      undefined,
    );
  });
});

test("the stdio server answers the attachment frame through the real protocol surface", async () => {
  const root = await mkdtemp(join(tmpdir(), "picode-native-plugin-attachment-server-"));
  const previous = process.env.ZCODE_STORAGE_DIR;
  process.env.ZCODE_STORAGE_DIR = join(root, "store");
  try {
    const { ZCodeProtocolAgentServer } = await import("./server.js");
    const server = new ZCodeProtocolAgentServer({
      createZCodeApp() {
        assert.fail("attachment frames must not create a legacy app");
      },
      env: {
        HOME: join(root, "home"),
        PI_CODING_AGENT_DIR: join(root, "agent"),
        USERPROFILE: join(root, "home"),
        ZCODE_DESKTOP_HOME_DIR: join(root, "home"),
        ZCODE_STORAGE_DIR: join(root, "store"),
      },
    });
    const call = async (params: unknown, id: number) => {
      const response = await server.handleMessage({
        id,
        jsonrpc: "2.0",
        method: zcodeProtocolMethods.nativePluginAttachment,
        params,
      });
      assert.ok(response && "result" in response, JSON.stringify(response));
      return response.result;
    };
    try {
      const firstAttach = (await call(attachParams({ connectionGeneration: 1 }), 1)) as {
        hostId?: string;
        status: string;
      };
      assert.equal(firstAttach.status, "ok");
      // 同一进程的每条 attach 回执交付同一个 Host 标识：窗口 Host 只有这一处来源。
      assert.ok(firstAttach.hostId && firstAttach.hostId.length > 0);
      assert.deepEqual(await call(attachParams({ connectionGeneration: 2 }), 2), firstAttach);
      assert.deepEqual(await call(detachParams({ connectionGeneration: 1 }), 3), {
        status: "error",
        code: "stale-generation",
      });
      assert.deepEqual(await call(detachParams({ connectionGeneration: 2 }), 4), { status: "ok" });
      assert.deepEqual(await call(attachParams({ principal: "renderer" }), 5), {
        status: "error",
        code: "invalid-operation",
      });
      assert.deepEqual(await call(attachParams({ workspace: remoteWorkspace }), 6), {
        status: "error",
        code: "unsupported-scope",
      });
    } finally {
      await server.shutdown();
      server.disposeProjections();
    }
  } finally {
    if (previous === undefined) delete process.env.ZCODE_STORAGE_DIR;
    else process.env.ZCODE_STORAGE_DIR = previous;
    await rm(root, { force: true, recursive: true });
  }
});

function createHandler(runtime: NativePluginRuntimeAuthority) {
  return createProtocolNativePluginAttachment(() => runtime);
}
