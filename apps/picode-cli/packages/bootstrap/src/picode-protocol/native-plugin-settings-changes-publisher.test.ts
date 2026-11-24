import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPluginSettingsOwner } from "@picode/adapters/plugins";
import {
  getNativePluginSettingsChangesPublisher,
  type NativePluginSettingsChangesLease,
} from "./native-plugin-settings-changes-publisher.js";

const first = { pluginId: "alpha@market", workspaceKey: "remote:first" };
const secondWorkspace = { ...first, workspaceKey: "remote:second" };
const secondPlugin = { ...first, pluginId: "beta@market" };

function fixture() {
  let releases = 0;
  const payloads: unknown[] = [];
  const lease: NativePluginSettingsChangesLease = {
    get closed() { return releases > 0; },
    offer(payload) {
      payloads.push(payload);
      return true;
    },
    release() { releases += 1; },
  };
  return { lease, payloads, get releases() { return releases; } };
}

const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

test("publishes only the committed revision to live leases for the same owner, plugin and workspace", async () => {
  const owner = {};
  const publisher = getNativePluginSettingsChangesPublisher(owner);
  const anotherHost = getNativePluginSettingsChangesPublisher({});
  const a = fixture();
  const peer = fixture();
  const b = fixture();
  const c = fixture();
  const remote = fixture();
  const verify = () => {};
  const attach = (identity: typeof first, listener: ReturnType<typeof fixture>) =>
    publisher.attach(identity, verify, async () => listener.lease);
  attach(first, a);
  attach(first, peer);
  attach(secondWorkspace, b);
  attach(secondPlugin, c);
  anotherHost.attach(first, verify, async () => remote.lease);
  await settled();

  const commit = { ...first, keys: ["secret"], values: { secret: "private" } };
  getNativePluginSettingsChangesPublisher(owner).publish(commit);
  publisher.publish(secondWorkspace);
  publisher.publish(secondPlugin);
  publisher.publish(first);
  assert.deepEqual(a.payloads, [{ revision: 1 }, { revision: 2 }]);
  assert.deepEqual(peer.payloads, [{ revision: 1 }, { revision: 2 }]);
  assert.deepEqual(b.payloads, [{ revision: 1 }]);
  assert.deepEqual(c.payloads, [{ revision: 1 }]);
  assert.deepEqual(remote.payloads, []);
});

test("routes atomic settings owner commits in order using the canonical workspace identity", async (t) => {
  const storageRoot = await mkdtemp(join(tmpdir(), "plugin-settings-changes-"));
  t.after(() => rm(storageRoot, { force: true, recursive: true }));
  const publisher = getNativePluginSettingsChangesPublisher({});
  const receiver = fixture();
  t.after(publisher.attach(first, () => {}, async () => receiver.lease));
  await settled();

  const owner = createPluginSettingsOwner({
    onPrivateStorageCommit: (commit) => publisher.publish(commit),
    owner: {
      authorize() {},
      async commit(_binding, { prepare, write }) { return write(await prepare()); },
      deliver: (_binding, { produce }) => produce(),
    },
    storageRoot,
  });
  const target = {
    pluginId: first.pluginId,
    workspaceIdentity: ` ${first.workspaceKey} `,
    workspacePath: storageRoot,
  };
  await owner.writePrivateStorage(undefined, { scope: "workspace", target, values: { note: "first" } });
  await owner.writePrivateStorage(undefined, { scope: "user", target, values: { note: "user" } });
  await owner.writePrivateStorage(undefined, { scope: "workspace", target, values: { note: "second" } });
  assert.deepEqual(receiver.payloads, [{ revision: 1 }, { revision: 2 }]);
});

test("release and transport close remove subscriptions and are idempotent", async () => {
  const publisher = getNativePluginSettingsChangesPublisher({});
  const a = fixture();
  const b = fixture();
  const release = publisher.attach(first, () => {}, async () => a.lease);
  let closeTransport: (() => void) | undefined;
  publisher.attach(first, () => {}, async (onClose) => {
    closeTransport = onClose;
    return b.lease;
  });
  await settled();
  release();
  release();
  b.lease.release();
  closeTransport?.();
  publisher.publish(first);
  assert.equal(a.releases, 1);
  assert.equal(b.releases, 1);
  assert.deepEqual(a.payloads, []);
  assert.deepEqual(b.payloads, []);

  const fresh = fixture();
  publisher.attach(first, () => {}, async () => fresh.lease);
  await settled();
  assert.deepEqual(fresh.payloads, []);
  publisher.publish(first);
  assert.deepEqual(fresh.payloads, [{ revision: 1 }]);
});

test("publishing rechecks authorization and releases a stale lease before it can receive", async () => {
  const publisher = getNativePluginSettingsChangesPublisher({});
  const receiver = fixture();
  let authorized = true;
  publisher.attach(first, () => {
    if (!authorized) throw new Error("stale binding");
  }, async () => receiver.lease);
  await settled();
  authorized = false;
  publisher.publish(first);
  authorized = true;
  publisher.publish(first);
  assert.equal(receiver.releases, 1);
  assert.deepEqual(receiver.payloads, []);
});

test("late leases receive no replay and a release during warmup returns the late lease", async () => {
  const publisher = getNativePluginSettingsChangesPublisher({});
  const live = fixture();
  const cancelled = fixture();
  const late = Promise.withResolvers<NativePluginSettingsChangesLease>();
  const lateCancelled = Promise.withResolvers<NativePluginSettingsChangesLease>();
  publisher.attach(first, () => {}, () => late.promise);
  const release = publisher.attach(first, () => {}, () => lateCancelled.promise);
  publisher.publish(first);
  release();
  late.resolve(live.lease);
  lateCancelled.resolve(cancelled.lease);
  await settled();
  assert.deepEqual(live.payloads, []);
  assert.equal(cancelled.releases, 1);
  publisher.publish(first);
  assert.deepEqual(live.payloads, [{ revision: 1 }]);
  assert.deepEqual(cancelled.payloads, []);
});
