import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  NativePluginAuthority,
  type NativePluginAuthoritySource,
} from "./native-plugin-authority.js";
import {
  NATIVE_PLUGIN_AUTHORITY_VERSION,
  pluginScopeCovers,
  type NativePluginAuthorityError,
  type NativePluginAuthorityQuery,
  type NativePluginClientKind,
  type NativePluginDeliveryProfile,
  type NativePluginGrantTarget,
  type NativePluginScope,
} from "./native-plugin-authority-contract.js";

const WORKSPACE = "D:/work/app";
const OTHER_WORKSPACE = "D:/work/other";
const SESSION = "session-1";
const PLUGIN_ID = "sample@fixture-market";
const DIGEST = "d".repeat(64);
/** Host 级 `app` 授权与 app 作用域的工作区 key：空串，与授权库存一致。 */
const HOST_WIDE = "";

const SESSION_READ: NativePluginGrantTarget = {
  family: "capability",
  id: "session.read",
  version: 1,
};
const APP_READ: NativePluginGrantTarget = {
  family: "capability",
  id: "app.client.read",
  version: 1,
};
const SELECTION_READ: NativePluginGrantTarget = {
  family: "capability",
  id: "workspace.selection.read",
  version: 1,
};
const LEGACY_ASK: NativePluginGrantTarget = { family: "legacy", kind: "ask" };

const APP_SCOPE: NativePluginScope = { kind: "app" };
const WORKSPACE_SCOPE: NativePluginScope = { kind: "workspace", workspaceKey: WORKSPACE };
const SESSION_SCOPE: NativePluginScope = {
  kind: "session",
  workspaceKey: WORKSPACE,
  sessionId: SESSION,
};
const RESOURCE_SCOPE: NativePluginScope = {
  kind: "resource",
  workspaceKey: WORKSPACE,
  sessionId: SESSION,
  resourceRef: "file:src/app.ts",
};

/**
 * 假的授权库存：按真实存储语义分族保存代次与条目。
 * legacy 是 kind 级 `plugin_capability_grants.json` 记录（epoch + capabilities），
 * 成形状（v2）是 `ui` 层（独立 epoch + 逐 (能力 ID, 工作区) 条目）。
 */
interface FakeGrants {
  installIdentity: string;
  installDigest: string;
  legacyEpoch: number;
  legacyKinds: string[];
  uiEpoch: number;
  ui: Array<{ id: string; version: number; workspaceKey: string }>;
}

function grants(input?: Partial<FakeGrants>): FakeGrants {
  return {
    installDigest: DIGEST,
    installIdentity: "identity-1",
    legacyEpoch: 1,
    legacyKinds: ["ask", "status"],
    uiEpoch: 3,
    ui: [
      { id: "session.read", version: 1, workspaceKey: WORKSPACE },
      { id: "app.client.read", version: 1, workspaceKey: HOST_WIDE },
      { id: "workspace.selection.read", version: 1, workspaceKey: WORKSPACE },
    ],
    ...input,
  };
}

/** Host 侧权威来源：真实实现读授权库存与安装记录，这里用可控库存驱动。 */
function createHost(input?: { hostId?: string; grants?: FakeGrants }) {
  const state: { current?: FakeGrants } = {
    current: input?.grants ?? grants(),
  };
  const hostId = input?.hostId ?? "host-a";
  const source: NativePluginAuthoritySource = {
    hostId,
    read(query) {
      const current = state.current;
      if (!current) return undefined;
      const base = {
        installDigest: current.installDigest,
        installIdentity: current.installIdentity,
        pluginId: query.pluginId,
        viewId: `${current.installIdentity}:${current.installDigest}`,
      };
      if (query.target.family === "legacy") {
        return {
          ...base,
          epoch: current.legacyEpoch,
          granted: current.legacyKinds.includes(query.target.kind),
        };
      }
      const granted = current.ui.some(
        (item) =>
          item.id === query.target.id &&
          item.version === query.target.version &&
          (item.workspaceKey === HOST_WIDE || item.workspaceKey === query.workspaceKey),
      );
      return { ...base, epoch: current.uiEpoch, granted };
    },
  };
  return { authority: new NativePluginAuthority(source), hostId, state };
}

function codeOf(error: unknown): string | undefined {
  return (error as NativePluginAuthorityError | undefined)?.code;
}

/** 断言错误码：只认结构化 code，不靠错误文案。 */
function expectCode(code: string) {
  return (error: unknown): boolean => {
    assert.equal(codeOf(error), code);
    return true;
  };
}

function open(
  host: ReturnType<typeof createHost>,
  input?: {
    attachmentId?: string;
    kind?: NativePluginClientKind;
    profile?: NativePluginDeliveryProfile;
    ownerId?: string;
    scope?: NativePluginScope;
    target?: NativePluginGrantTarget;
    workspaceKey?: string;
  },
) {
  const scope = input?.scope ?? SESSION_SCOPE;
  const attachment = host.authority.attachClient({
    attachmentId: input?.attachmentId ?? "attachment-1",
    kind: input?.kind ?? "desktop",
    profile: input?.profile ?? "desktop-continuous",
    workspaceKey: input?.workspaceKey ?? WORKSPACE,
  });
  // 同一作用域已有 owner 时复用它：本用例只关心绑定，租约轮换另有测试。
  const lease =
    host.authority.readLease(scope) ??
    host.authority.acquireLease({ ownerId: input?.ownerId ?? "session-host", scope });
  const binding = host.authority.issueBinding({
    attachmentId: attachment.attachmentId,
    pluginId: PLUGIN_ID,
    scope,
    target: input?.target ?? SESSION_READ,
  });
  return { attachment, binding, lease, scope };
}

describe("native plugin authority", () => {
  it("issues a binding from the target's current grant descriptor", () => {
    const host = createHost();
    const { attachment, binding, scope } = open(host);

    assert.equal(binding.version, NATIVE_PLUGIN_AUTHORITY_VERSION);
    assert.equal(binding.hostId, host.hostId);
    assert.deepEqual(binding.target, SESSION_READ);
    assert.equal(binding.epoch, 3);
    assert.equal(binding.installIdentity, "identity-1");
    assert.equal(binding.installDigest, DIGEST);
    assert.equal(binding.viewId, `identity-1:${DIGEST}`);
    assert.equal(binding.scope.workspaceKey, WORKSPACE);
    assert.deepEqual(binding.attachment, attachment);
    // 绑定代次与附件、租约代次各自独立。
    assert.equal(binding.generation, host.authority.readBinding(binding.bindingId)?.generation);

    const descriptor = host.authority.authorize(binding, scope);
    assert.equal(descriptor.granted, true);
    assert.equal(descriptor.epoch, 3);

    // app 作用域按 Host 级 key 读授权，工作区作用域必须是附件自己的工作区。
    const app = open(host, {
      attachmentId: "attachment-app",
      scope: APP_SCOPE,
      target: APP_READ,
    });
    assert.equal(app.binding.scope.workspaceKey, undefined);
    assert.equal(app.binding.scope.kind, "app");

    assert.throws(
      () =>
        host.authority.issueBinding({
          attachmentId: "attachment-app",
          pluginId: PLUGIN_ID,
          scope: WORKSPACE_SCOPE,
          target: APP_READ,
        }),
      expectCode("plugin_authority_scope"),
    );
  });

  it("reads an app-scope target by the host-wide grant key and the attachment workspace", () => {
    const queries: NativePluginAuthorityQuery[] = [];
    const source: NativePluginAuthoritySource = {
      hostId: "host-a",
      read(query) {
        queries.push(query);
        return {
          epoch: 3,
          granted: true,
          installDigest: DIGEST,
          installIdentity: "identity-1",
          pluginId: query.pluginId,
          viewId: `identity-1:${DIGEST}`,
        };
      },
    };
    const authority = new NativePluginAuthority(source);
    authority.acquireLease({ ownerId: "host:app", scope: APP_SCOPE });
    authority.attachClient({
      attachmentId: "attachment-1",
      kind: "desktop",
      profile: "desktop-continuous",
      workspaceKey: WORKSPACE,
    });
    const binding = authority.issueBinding({
      attachmentId: "attachment-1",
      pluginId: PLUGIN_ID,
      scope: APP_SCOPE,
      target: APP_READ,
    });
    authority.verifyBinding(binding);
    // `app` 的授权 key 是 Host 级空串，装配归属仍由附件工作区单独给出。
    assert.deepEqual(queries[0], {
      attachmentWorkspaceKey: WORKSPACE,
      pluginId: PLUGIN_ID,
      target: APP_READ,
      workspaceKey: HOST_WIDE,
    });
    assert.equal(queries[1]?.attachmentWorkspaceKey, WORKSPACE);
    assert.equal(queries[1]?.workspaceKey, HOST_WIDE);
  });

  it("rejects unknown, version-mismatched and unsupported targets", () => {
    const host = createHost();
    open(host);

    for (const target of [
      { family: "capability", id: "session.mcp", version: 1 },
      { family: "capability", id: "session.read", version: 2 },
      { family: "legacy", kind: "ui" },
      { family: "legacy", kind: "nope" },
    ] as NativePluginGrantTarget[]) {
      assert.throws(
        () =>
          host.authority.issueBinding({
            attachmentId: "attachment-1",
            pluginId: PLUGIN_ID,
            scope: SESSION_SCOPE,
            target,
          }),
        expectCode("plugin_authority_target"),
      );
    }
    // 目标声明的公开作用域与绑定作用域不一致时不能签发。
    assert.throws(
      () =>
        host.authority.issueBinding({
          attachmentId: "attachment-1",
          pluginId: PLUGIN_ID,
          scope: RESOURCE_SCOPE,
          target: SESSION_READ,
        }),
      expectCode("plugin_authority_scope"),
    );
    const selection = open(host, {
      attachmentId: "attachment-selection",
      scope: RESOURCE_SCOPE,
      target: SELECTION_READ,
    });
    assert.equal(selection.binding.scope.resourceRef, "file:src/app.ts");
  });

  it("binds only to an authenticated attachment and an exact owner lease", () => {
    const host = createHost();
    open(host);

    // 未认证的附件：哪怕 ID 看着对也不能签发。
    assert.throws(
      () =>
        host.authority.issueBinding({
          attachmentId: "attachment-unknown",
          pluginId: PLUGIN_ID,
          scope: SESSION_SCOPE,
          target: SESSION_READ,
        }),
      expectCode("plugin_authority_attachment"),
    );
    // 目标作用域没有 owner 租约（Host 还没认证这个会话/选中项）。
    assert.throws(
      () =>
        host.authority.issueBinding({
          attachmentId: "attachment-1",
          pluginId: PLUGIN_ID,
          scope: { kind: "session", workspaceKey: WORKSPACE, sessionId: "session-2" },
          target: SESSION_READ,
        }),
      expectCode("plugin_authority_lease"),
    );
    // resource 作用域必须带上用户选中的资源引用。
    host.authority.acquireLease({
      ownerId: "session-host",
      scope: { kind: "resource", workspaceKey: WORKSPACE, sessionId: SESSION },
    });
    assert.throws(
      () =>
        host.authority.issueBinding({
          attachmentId: "attachment-1",
          pluginId: PLUGIN_ID,
          scope: { kind: "resource", workspaceKey: WORKSPACE, sessionId: SESSION },
          target: SELECTION_READ,
        }),
      expectCode("plugin_authority_scope"),
    );
    // 请求参数里的工作区不能改绑到别的目标。
    assert.throws(
      () =>
        host.authority.issueBinding({
          attachmentId: "attachment-1",
          pluginId: PLUGIN_ID,
          scope: { kind: "workspace", workspaceKey: OTHER_WORKSPACE },
          target: SESSION_READ,
        }),
      expectCode("plugin_authority_scope"),
    );
    // 没有工作区 key 的附件（Host 级连接）不能承载工作区/会话作用域。
    const appOnly = host.authority.attachClient({
      attachmentId: "attachment-host",
      kind: "desktop",
      profile: "desktop-continuous",
      workspaceKey: HOST_WIDE,
    });
    assert.equal(appOnly.workspaceKey, HOST_WIDE);
    assert.throws(
      () =>
        host.authority.issueBinding({
          attachmentId: "attachment-host",
          pluginId: PLUGIN_ID,
          scope: { kind: "workspace" },
          target: APP_READ,
        }),
      expectCode("plugin_authority_scope"),
    );
  });

  it("requires the delivery profile to match the authenticated client kind", () => {
    const host = createHost();
    assert.throws(
      () =>
        host.authority.attachClient({
          attachmentId: "attachment-bad",
          kind: "mobile",
          profile: "desktop-continuous",
          workspaceKey: WORKSPACE,
        }),
      expectCode("plugin_authority_attachment"),
    );
    assert.throws(
      () =>
        host.authority.attachClient({
          attachmentId: "attachment-bad",
          kind: "desktop",
          profile: "web-remote-replayable",
          workspaceKey: WORKSPACE,
        }),
      expectCode("plugin_authority_attachment"),
    );
    const mobile = host.authority.attachClient({
      attachmentId: "attachment-mobile",
      kind: "mobile",
      profile: "web-remote-replayable",
      workspaceKey: WORKSPACE,
    });
    assert.equal(mobile.generation > 0, true);
  });

  it("treats framed scope as a selector only: no implicit identity fill", () => {
    const host = createHost();
    const { binding } = open(host);

    // 逐字段一致才算落在绑定内。
    assert.equal(pluginScopeCovers(binding.scope, SESSION_SCOPE), true);
    assert.equal(pluginScopeCovers(APP_SCOPE, { kind: "app" }), true);
    // 省略会话/工作区/资源不按绑定回填，也算另一目标。
    for (const narrowed of [
      { kind: "session", sessionId: SESSION },
      { kind: "session", workspaceKey: WORKSPACE },
      { kind: "session", workspaceKey: OTHER_WORKSPACE, sessionId: SESSION },
      { kind: "session", workspaceKey: WORKSPACE, sessionId: "session-2" },
      { kind: "workspace", workspaceKey: WORKSPACE },
      {
        kind: "resource",
        workspaceKey: WORKSPACE,
        sessionId: SESSION,
        resourceRef: "file:src/app.ts",
      },
    ] satisfies NativePluginScope[]) {
      assert.equal(pluginScopeCovers(binding.scope, narrowed), false);
      assert.throws(
        () => host.authority.authorize(binding, narrowed),
        expectCode("plugin_authority_scope"),
      );
    }
  });

  it("rejects bindings from the same install path on another host", () => {
    const first = createHost({ hostId: "host-a" });
    // 同一安装路径、不同 Host：各自有自己的安装记录与授权代次。
    const second = createHost({
      hostId: "host-b",
      grants: grants({ installIdentity: "identity-b" }),
    });
    const { binding } = open(first);

    // 另一个 Host 的库存不是身份证明：绑定在身份检查就被拒。
    assert.throws(
      () => second.authority.verifyBinding(binding),
      expectCode("plugin_authority_unavailable"),
    );
    // 冒充 Host 身份也过不了：该绑定不是本 Host 签发的。
    assert.throws(
      () => second.authority.verifyBinding({ ...binding, hostId: "host-b" }),
      expectCode("plugin_authority_binding"),
    );

    const reissued = open(second, {
      attachmentId: "attachment-b",
      ownerId: "window-host",
      scope: SESSION_SCOPE,
    });
    // 第二个 Host 自己的绑定可用，且身份来自它自己的安装记录。
    second.authority.verifyBinding(reissued.binding);
    assert.equal(reissued.binding.hostId, "host-b");
    assert.equal(reissued.binding.installIdentity, "identity-b");
  });

  it("keeps legacy and shaped grant epochs independent", () => {
    const host = createHost();
    const sessionRead = open(host);
    const legacy = open(host, { attachmentId: "attachment-legacy", target: LEGACY_ASK });

    // kind 级代次前进（这里重新授予另一种 kind）：legacy 绑定失效，成形状 UI 绑定不受影响。
    host.state.current = grants({ legacyEpoch: 2 });
    assert.equal(host.authority.verifyBinding(sessionRead.binding).epoch, 3);
    assert.throws(
      () => host.authority.verifyBinding(legacy.binding),
      expectCode("plugin_authority_revoked"),
    );
    const legacyAfter = open(host, { attachmentId: "attachment-legacy", target: LEGACY_ASK });
    assert.equal(host.authority.verifyBinding(legacyAfter.binding).epoch, 2);

    // 只撤 kind 级能力：UI 绑定依然不受影响，撤掉的那个 kind 绑定失效。
    host.state.current = grants({ legacyEpoch: 3, legacyKinds: ["status"] });
    assert.equal(host.authority.verifyBinding(sessionRead.binding).epoch, 3);
    assert.throws(
      () => host.authority.verifyBinding(legacyAfter.binding),
      expectCode("plugin_authority_revoked"),
    );

    // 只动成形状代次：UI 绑定失效，已经不在授权里的 legacy 绑定另说。
    host.state.current = grants({ legacyEpoch: 3, legacyKinds: ["status"], uiEpoch: 4 });
    assert.throws(
      () => host.authority.verifyBinding(sessionRead.binding),
      expectCode("plugin_authority_revoked"),
    );
    const afterRotation = open(host, { attachmentId: "attachment-1" });
    assert.equal(host.authority.verifyBinding(afterRotation.binding).epoch, 4);

    // 同代次内撤掉该目标（代次不变）：按未授予拒绝。
    host.state.current = grants({
      legacyEpoch: 3,
      legacyKinds: ["status"],
      uiEpoch: 4,
      ui: [{ id: "session.read", version: 1, workspaceKey: OTHER_WORKSPACE }],
    });
    assert.throws(
      () => host.authority.verifyBinding(afterRotation.binding),
      expectCode("plugin_authority_revoked"),
    );
  });

  it("drops bindings when the install generation or the plugin record changes", () => {
    const host = createHost();
    const { binding } = open(host);

    // 同版本重导入：内容摘要变化，旧绑定不能继续用。
    host.state.current = grants({ installDigest: "e".repeat(64) });
    assert.throws(
      () => host.authority.verifyBinding(binding),
      expectCode("plugin_authority_stale_install"),
    );

    // 安装实例被替换（内容相同）：同样算换代。
    host.state.current = grants({ installIdentity: "identity-2" });
    assert.throws(
      () => host.authority.verifyBinding(binding),
      expectCode("plugin_authority_stale_install"),
    );

    // 卸载：读不到权威记录，按不可用处理。
    host.state.current = undefined;
    assert.throws(
      () => host.authority.verifyBinding(binding),
      expectCode("plugin_authority_unavailable"),
    );
  });

  it("rechecks before prepare and again right before the owner write", async () => {
    const host = createHost();
    const { binding, scope } = open(host);
    const order: string[] = [];

    // 正常路径：读取 -> 复核 -> 写入。
    const written = await host.authority.commit(binding, {
      prepare: async () => {
        order.push("prepare");
        return { title: "new" };
      },
      scope,
      write: async (prepared) => {
        order.push("write");
        return prepared.title;
      },
    });
    assert.equal(written, "new");
    assert.deepEqual(order, ["prepare", "write"]);

    // 读取期间撤权：写入不得开始。
    const revoked = host.authority.commit(binding, {
      prepare: async () => {
        order.push("prepare-revoked");
        host.state.current = grants({ uiEpoch: 4 });
        return "value";
      },
      scope,
      write: async () => {
        order.push("write-revoked");
      },
    });
    await assert.rejects(revoked, expectCode("plugin_authority_revoked"));
    assert.deepEqual(order, ["prepare", "write", "prepare-revoked"]);

    // 越过提交点的结果保留真实结果：写之后才撤权，不回滚也不报错。
    host.state.current = grants();
    const kept = await host.authority.commit(binding, {
      prepare: async () => "kept",
      scope,
      write: async (prepared) => {
        const result = `${prepared}:committed`;
        host.state.current = grants({ uiEpoch: 9 });
        return result;
      },
    });
    assert.equal(kept, "kept:committed");
  });

  it("does not deliver results read before a revoke, and blocks widened writes", async () => {
    const host = createHost();
    const { binding, scope } = open(host);

    await assert.rejects(
      host.authority.commit(binding, {
        prepare: async () => "value",
        scope: RESOURCE_SCOPE,
        write: async () => "written",
      }),
      expectCode("plugin_authority_scope"),
    );

    const delivered = await host.authority.deliver(binding, {
      produce: async () => "history",
      scope,
    });
    assert.equal(delivered, "history");

    const late = host.authority.deliver(binding, {
      produce: async () => {
        host.state.current = grants({ uiEpoch: 4 });
        return "late";
      },
      scope,
    });
    await assert.rejects(late, expectCode("plugin_authority_revoked"));

    // 迟到读取被拒后，旧绑定仍然不可用于新的提交。
    await assert.rejects(
      host.authority.commit(binding, {
        prepare: async () => "value",
        scope,
        write: async () => "written",
      }),
      expectCode("plugin_authority_revoked"),
    );
  });

  it("drops event frames from an old binding generation, another plugin or a wider scope", () => {
    const host = createHost();
    const { attachment, binding, scope } = open(host);
    const frame = {
      bindingId: binding.bindingId,
      eventId: "session.status.changed",
      generation: binding.generation,
      pluginId: PLUGIN_ID,
      scope,
    };
    host.authority.deliverFrame(binding, frame);

    // 重新签发（会话重载）后旧代次的帧被丢弃。
    const rotated = host.authority.issueBinding({
      attachmentId: attachment.attachmentId,
      pluginId: PLUGIN_ID,
      scope,
      target: SESSION_READ,
    });
    assert.equal(rotated.generation > binding.generation, true);
    assert.throws(
      () =>
        host.authority.deliverFrame(rotated, {
          ...frame,
          bindingId: rotated.bindingId,
        }),
      expectCode("plugin_authority_frame"),
    );
    // 旧绑定的帧不能借用新代次。
    assert.throws(
      () => host.authority.deliverFrame(binding, { ...frame, generation: rotated.generation }),
      expectCode("plugin_authority_frame"),
    );
    // 别的插件或别的绑定。
    assert.throws(
      () =>
        host.authority.deliverFrame(rotated, {
          ...frame,
          bindingId: rotated.bindingId,
          pluginId: "other@market",
        }),
      expectCode("plugin_authority_frame"),
    );
    // 子进程帧缺字段：按格式错误丢弃，不读成缺省身份。
    assert.throws(
      () =>
        host.authority.deliverFrame(rotated, {
          bindingId: rotated.bindingId,
          eventId: "session.status.changed",
          generation: rotated.generation,
          pluginId: PLUGIN_ID,
        } as unknown as Parameters<typeof host.authority.deliverFrame>[1]),
      expectCode("plugin_authority_frame"),
    );
    // 帧里的作用域省略会话也不回填。
    assert.throws(
      () =>
        host.authority.deliverFrame(rotated, {
          bindingId: rotated.bindingId,
          eventId: "session.status.changed",
          generation: rotated.generation,
          pluginId: PLUGIN_ID,
          scope: { kind: "session", sessionId: SESSION },
        }),
      expectCode("plugin_authority_frame"),
    );
  });

  it("keeps attachment rotation and detach generation safe", () => {
    const host = createHost();
    const first = open(host);

    // 重连/配对轮换：同一附件 ID 前进代次，旧绑定与旧帧失效。
    const second = open(host, { attachmentId: "attachment-1" });
    assert.equal(second.attachment.generation > first.attachment.generation, true);
    assert.throws(
      () => host.authority.verifyBinding(first.binding),
      expectCode("plugin_authority_attachment"),
    );
    host.authority.verifyBinding(second.binding);

    // 断开一端：即使之后同一 ID 重新认证，代次仍必须前进。
    assert.equal(host.authority.detachClient("attachment-1"), true);
    assert.equal(host.authority.readAttachment("attachment-1"), undefined);
    // 该附件的绑定随断开回收。
    assert.equal(host.authority.readBinding(second.binding.bindingId), undefined);
    assert.throws(
      () => host.authority.verifyBinding(second.binding),
      expectCode("plugin_authority_binding"),
    );
    assert.equal(host.authority.detachClient("attachment-1"), false);

    const third = open(host, { attachmentId: "attachment-1" });
    assert.equal(third.attachment.generation > second.attachment.generation, true);
    host.authority.verifyBinding(third.binding);
  });

  it("rotates owner leases without letting a stale release clear the current one", () => {
    const host = createHost();
    const { binding, lease, scope } = open(host);

    // 会话重载/owner 换代：前进租约代次，旧绑定失效。
    const rotated = host.authority.acquireLease({ ownerId: "session-host", scope });
    assert.equal(rotated.generation > lease.generation, true);
    assert.notEqual(rotated.leaseId, lease.leaseId);
    assert.throws(
      () => host.authority.verifyBinding(binding),
      expectCode("plugin_authority_lease"),
    );

    // 旧租约的释放不能清掉新租约。
    assert.equal(host.authority.releaseLease(lease.leaseId), false);
    assert.deepEqual(host.authority.readLease(scope), rotated);

    const current = open(host, { attachmentId: "attachment-lease", scope });
    assert.equal(current.binding.lease.leaseId, rotated.leaseId);

    // 最后一个租约释放后：签发、交付与帧都不再通过。
    assert.equal(host.authority.releaseLease(rotated.leaseId), true);
    assert.equal(host.authority.readLease(scope), undefined);
    assert.throws(
      () =>
        host.authority.issueBinding({
          attachmentId: "attachment-lease",
          pluginId: PLUGIN_ID,
          scope,
          target: SESSION_READ,
        }),
      expectCode("plugin_authority_lease"),
    );
    assert.throws(
      () =>
        host.authority.deliverFrame(current.binding, {
          bindingId: current.binding.bindingId,
          eventId: "plugin.settings.changed",
          generation: current.binding.generation,
          pluginId: PLUGIN_ID,
          scope,
        }),
      expectCode("plugin_authority_lease"),
    );
  });

  it("stops using a binding once its page instance is released", () => {
    const host = createHost();
    const { binding, scope } = open(host);
    assert.equal(host.authority.releaseBinding(binding.bindingId), true);
    assert.equal(host.authority.readBinding(binding.bindingId), undefined);
    assert.equal(host.authority.releaseBinding(binding.bindingId), false);
    assert.throws(
      () => host.authority.authorize(binding, scope),
      expectCode("plugin_authority_binding"),
    );
  });
});
