import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { after, describe, it } from "node:test";
import type { PluginUiContribution } from "@picode/contracts";
import { NativePluginUiRunner } from "./native-plugin-ui-runner.js";
import type {
  NativePluginUiRunnerAuthorityPort,
  NativePluginUiRunnerBinding,
  NativePluginUiRunnerHostRead,
  NativePluginUiRunnerHostWrite,
  NativePluginUiRunnerOptions,
  NativePluginUiRunnerResourcePort,
} from "./native-plugin-ui-runner-types.js";

/**
 * 测试宿主 + 受控子进程夹具：真实 node 子进程、真实 stdio、真实 `.mjs` 入口。
 *
 * 每个用例把 runner 入口写进临时目录，子进程收到的每一帧都会追加到 `frames.log`，
 * 于是「ready 之前不写帧」「取消后补来的 result 被丢弃」「最后一个租约释放才退订」
 * 这类时序断言都基于真实帧，而不是宿主自述。
 */

const fixtureRoot = mkdtempSync(join(tmpdir(), "picode-native-plugin-ui-runner-"));

after(() => {
  try {
    rmSync(fixtureRoot, { force: true, recursive: true });
  } catch {
    // 极端情况下子进程还持有句柄：临时目录残留的代价小于测试假失败。
  }
});

interface FixtureSpec {
  /** `call` 帧的分支体；`frame`、`send`、`log` 在作用域里。 */
  onCall?: string;
  onHostReadResult?: string;
  onHostWriteResult?: string;
  hostSettingsEvents?: boolean;
  onHostSettingsEvent?: string;
  hostWorkspaceChangesEvents?: boolean;
  onHostWorkspaceChangesEvent?: string;
  hostPluginSettingsChangesEvents?: boolean;
  onHostPluginSettingsChangesEvent?: string;
  sessionHistoryEvents?: boolean;
  onHostSessionHistoryEvent?: string;
  onSubscribe?: string;
  onUnsubscribe?: string;
  /** `shutdown` 帧的处理；缺省立即退出。用于验证「等到真正退出才归还租约」。 */
  onShutdown?: string;
  /** 是否发 `ready`（默认 true）：关掉可以验证启动预算。 */
  sendReady?: boolean;
  /** `main()` 顶部的额外语句，例如立即退出。 */
  preamble?: string;
}

const DEFAULT_ON_CALL = `
send({
  type: "result",
  version: 1,
  id: frame.id,
  output: {
    action: frame.action,
    cwd: process.cwd(),
    env: Object.keys(process.env).sort(),
    input: frame.input ?? null,
    keys: Object.keys(frame).sort(),
  },
});`;

function fixtureScript(spec: FixtureSpec, framesPath: string): string {
  return `
import { appendFileSync, existsSync, realpathSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const framesPath = ${JSON.stringify(framesPath)};
const log = (line) => appendFileSync(framesPath, line + "\\n");
const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\\n");

export async function main() {
  ${spec.preamble ?? ""}
  ${spec.sendReady === false ? "" : `send({ type: "ready", version: 1${[
    spec.hostSettingsEvents ? ", hostSettingsEvents: true" : "",
    spec.hostWorkspaceChangesEvents ? ", hostWorkspaceChangesEvents: true" : "",
    spec.hostPluginSettingsChangesEvents ? ", hostPluginSettingsChangesEvents: true" : "",
    spec.sessionHistoryEvents ? ", sessionHistoryEvents: true" : "",
  ].join("")} });`}
  const lines = createInterface({ input: process.stdin });
  for await (const line of lines) {
    const frame = JSON.parse(line);
    log(frame.type + ":" + (frame.id ?? ""));
    switch (frame.type) {
      case "call": {
        ${spec.onCall ?? DEFAULT_ON_CALL}
        break;
      }
      case "cancel": {
        ${spec.onSubscribe === undefined ? "" : ""}
        break;
      }
      case "hostReadResult": {
        ${spec.onHostReadResult ?? ""}
        break;
      }
      case "hostWriteResult": {
        ${spec.onHostWriteResult ?? ""}
        break;
      }
      case "hostSettingsEvent": {
        ${spec.onHostSettingsEvent ?? ""}
        break;
      }
      case "hostWorkspaceChangesEvent": {
        ${spec.onHostWorkspaceChangesEvent ?? ""}
        break;
      }
      case "hostPluginSettingsChangesEvent": {
        ${spec.onHostPluginSettingsChangesEvent ?? ""}
        break;
      }
      case "hostSessionHistoryEvent": {
        ${spec.onHostSessionHistoryEvent ?? ""}
        break;
      }
      case "subscribe": {
        ${spec.onSubscribe ?? ""}
        break;
      }
      case "unsubscribe": {
        ${spec.onUnsubscribe ?? ""}
        break;
      }
      case "shutdown":
        ${spec.onShutdown ?? "process.exit(0);"}
    }
  }
}

// 与 ask/status 的 .mjs 契约一致：既导出 main()，直接执行时也启动同一个 main()。
const entry = process.argv[1];
if (entry && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))) {
  await main();
}
`;
}

function nativeContribution(overrides: Partial<PluginUiContribution> = {}): PluginUiContribution {
  return {
    actions: [
      { access: "read", id: "refresh", requires: ["session.read"], title: "Refresh" },
      { access: "write", id: "submit", requires: ["session.input"], title: "Submit" },
    ],
    capabilities: ["session.input", "session.read"],
    id: "status-panel",
    kind: "ui",
    required: true,
    runner: "worker.mjs",
    scope: "session",
    slot: "session.panel",
    subscriptions: ["session.status.changed"],
    version: 1,
    ...overrides,
  };
}

interface TestHostInput extends FixtureSpec {
  contribution?: PluginUiContribution;
  scope?: NativePluginUiRunnerBinding["scope"];
  granted?: readonly string[];
  /** 覆盖授权复核行为；默认全部通过。 */
  verify?: (requirement?: { capabilities?: readonly string[] }) => void;
  /** 取得资源租约的额外等待：用于验证 acquire 期间 dispose/abort 的竞态。 */
  beforeAcquireResolve?: () => Promise<void>;
  options?: NativePluginUiRunnerOptions;
  hostRead?: NativePluginUiRunnerHostRead;
  hostWrite?: NativePluginUiRunnerHostWrite;
}

interface TestHost {
  runner: NativePluginUiRunner;
  binding: NativePluginUiRunnerBinding;
  scriptPath: string;
  framesPath: string;
  acquireCount(): number;
  releaseCount(): number;
  /** 取得与归还资源租约的顺序（`acquire:1`、`release:1`）：用于断言不并存。 */
  leaseEvents(): string[];
  /** 子进程收到的帧（`type:id`），按到达顺序。 */
  frames(): string[];
}

function createTestHost(input: TestHostInput = {}): TestHost {
  const dir = mkdtempSync(join(fixtureRoot, "case-"));
  const framesPath = join(dir, "frames.log");
  writeFileSync(framesPath, "");
  const scriptPath = join(dir, "worker.mjs");
  writeFileSync(scriptPath, fixtureScript(input, framesPath).trimStart());
  let acquires = 0;
  let releases = 0;
  const leaseEvents: string[] = [];
  const scope: NativePluginUiRunnerBinding["scope"] =
    input.scope ??
    (input.contribution?.scope === "app"
      ? { kind: "app" }
      : input.contribution?.scope === "workspace"
        ? { kind: "workspace", workspaceKey: "workspace-1" }
        : { kind: "session", sessionId: "session-1", workspaceKey: "workspace-1" });
  const binding: NativePluginUiRunnerBinding = {
    contribution: input.contribution ?? nativeContribution(),
    generation: 1,
    grantedCapabilities: input.granted ?? ["session.input", "session.read"],
    installViewId: `view:${basename(dir)}`,
    pluginId: "sample@inline",
    scope,
    scopeKey: input.contribution?.scope === "app"
      ? "app"
      : input.contribution?.scope === "workspace"
        ? "workspace\u0000workspace-1"
        : "session\u0000workspace-1\u0000session-1\u0000",
  };
  const resources: NativePluginUiRunnerResourcePort = {
    async acquire(request) {
      acquires += 1;
      const index = acquires;
      leaseEvents.push(`acquire:${index}`);
      await input.beforeAcquireResolve?.();
      return {
        entryPath: resolve(dir, request.entry),
        installViewId: request.installViewId,
        release: () => {
          releases += 1;
          leaseEvents.push(`release:${index}`);
        },
        rootPath: dir,
      };
    },
  };
  const authority: NativePluginUiRunnerAuthorityPort = {
    verify(_binding, requirement) {
      input.verify?.(requirement);
    },
  };
  return {
    acquireCount: () => acquires,
    binding,
    frames: () => {
      try {
        return readFileSync(framesPath, "utf8")
          .split("\n")
          .filter((line) => line.length > 0);
      } catch {
        return [];
      }
    },
    framesPath,
    leaseEvents: () => [...leaseEvents],
    releaseCount: () => releases,
    runner: new NativePluginUiRunner({
      authority,
      binding,
      hostRead: input.hostRead,
      hostWrite: input.hostWrite,
      options: input.options,
      resources,
    }),
    scriptPath,
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

function createGate(): { promise: Promise<void>; open(): void } {
  let open: () => void = () => undefined;
  const promise = new Promise<void>((resolveGate) => {
    open = resolveGate;
  });
  return { open: () => open(), promise };
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (predicate()) return;
    if (Date.now() > deadline) assert.fail("condition was not met in time");
    await delay(20);
  }
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<NodeJS.ErrnoException> {
  try {
    await promise;
  } catch (error) {
    const coded = error as NodeJS.ErrnoException;
    assert.equal(coded.code, code, `unexpected error: ${coded.message}`);
    return coded;
  }
  return assert.fail(`expected rejection with ${code}`);
}

describe("native plugin UI runner: Host settings events", () => {
  const contribution = nativeContribution({
    actions: [{ access: "read", id: "ack", requires: ["app.settings.read"], title: "Acknowledge" }],
    capabilities: ["app.settings.read"],
    scope: "app",
    slot: "settings.section",
    subscriptions: ["app.settings.changed"],
  });
  const event = (revision: number) => ({
    changed: ["appearance.theme"],
    contractVersion: 1,
    revision,
    values: {
      "appearance.theme": "dark",
      "appearance.locale": "system",
      "notifications.task.enabled": true,
      "notifications.task.soundEnabled": true,
    },
  });

  it("does not start a runner without the separate settings read grant", async (t) => {
    const host = createTestHost({ contribution, granted: [], hostSettingsEvents: true });
    t.after(() => host.runner.dispose());
    await expectCode(host.runner.watchHostSettings(), "plugin_runner_capability_not_granted");
    assert.equal(host.acquireCount(), 0);
  });

  it("does not open a lease with a legacy ready frame", async (t) => {
    const host = createTestHost({ contribution, granted: ["app.settings.read"] });
    t.after(() => host.runner.dispose());
    assert.equal(await host.runner.watchHostSettings(), undefined);
    assert.equal(host.frames().some((line) => line.startsWith("hostSettingsEvent:")), false);
  });

  it("rechecks the event grant before spawning after an asynchronous resource acquire", async (t) => {
    const gate = createGate();
    let revoked = false;
    const host = createTestHost({
      beforeAcquireResolve: () => gate.promise,
      contribution,
      granted: ["app.settings.read"],
      hostSettingsEvents: true,
      verify(requirement) {
        if (revoked && requirement?.capabilities?.includes("app.settings.read")) {
          throw new Error("revoked during acquire");
        }
      },
    });
    t.after(() => host.runner.dispose());
    const watching = host.runner.watchHostSettings();
    const outcome = assert.rejects(watching, /revoked during acquire/u);
    await waitFor(() => host.acquireCount() === 1);
    revoked = true;
    gate.open();
    await outcome;
    assert.equal(host.runner.stats.children, 0);
    assert.equal(host.releaseCount(), 1);
  });

  it("coalesces events until a matching ACK and withholds events after revocation", async (t) => {
    let denied = false;
    const host = createTestHost({
      contribution,
      granted: ["app.settings.read"],
      hostSettingsEvents: true,
      preamble: "let received;",
      onHostSettingsEvent: 'received = frame; log("settings-revision:" + frame.payload.revision);',
      onCall: `
        const { id, sequence } = received;
        send({ type: "hostSettingsEventAck", version: 1, id, sequence });
        send({ type: "result", version: 1, id: frame.id });
      `,
      verify(requirement) {
        if (denied && requirement?.capabilities?.includes("app.settings.read")) {
          throw new Error("revoked");
        }
      },
    });
    t.after(() => host.runner.dispose());
    const lease = await host.runner.watchHostSettings();
    assert.ok(lease);
    assert.equal(lease.offer(event(1)), true);
    assert.equal(lease.offer(event(2)), true);
    assert.equal(lease.offer(event(3)), true);
    await waitFor(() => host.frames().includes("settings-revision:1"));
    await host.runner.invoke("ack");
    await waitFor(() => host.frames().includes("settings-revision:3"));
    assert.equal(lease.offer(event(4)), true);
    denied = true;
    assert.equal(lease.offer(event(5)), false);
    assert.equal(lease.closed, true);
    assert.deepEqual(host.frames().filter((line) => line.startsWith("settings-revision:")), [
      "settings-revision:1", "settings-revision:3",
    ]);
  });
});

describe("native plugin UI runner: Host workspace changes", () => {
  const contribution = nativeContribution({
    actions: [
      { access: "read", id: "ack", requires: ["workspace.git.read"], title: "Acknowledge" },
    ],
    capabilities: ["workspace.section.run", "workspace.git.read"],
    scope: "workspace",
    slot: "workspace.git.actions",
    subscriptions: ["workspace.changed"],
  });
  const granted = ["workspace.git.read", "workspace.section.run"];

  it("does not start a runner without the named workspace read grant", async (t) => {
    const host = createTestHost({ contribution, granted: [], hostWorkspaceChangesEvents: true });
    t.after(() => host.runner.dispose());
    await expectCode(
      host.runner.watchHostWorkspaceChanges("workspace.git.read"),
      "plugin_runner_capability_not_granted",
    );
    assert.equal(host.acquireCount(), 0);
    assert.deepEqual(host.frames(), []);
  });

  it("refuses a session-scoped binding even when the read is declared", async (t) => {
    const host = createTestHost({
      contribution: nativeContribution({
        capabilities: ["workspace.git.read"],
        subscriptions: ["workspace.changed"],
      }),
      granted: ["workspace.git.read"],
      hostWorkspaceChangesEvents: true,
    });
    t.after(() => host.runner.dispose());
    await expectCode(
      host.runner.watchHostWorkspaceChanges("workspace.git.read"),
      "plugin_runner_capability_not_granted",
    );
    assert.equal(host.acquireCount(), 0);
  });

  it("refuses execution grants and unknown read capabilities", async (t) => {
    const host = createTestHost({ contribution, granted, hostWorkspaceChangesEvents: true });
    t.after(() => host.runner.dispose());
    await expectCode(
      host.runner.watchHostWorkspaceChanges(
        "workspace.section.run" as unknown as "workspace.git.read",
      ),
      "plugin_runner_capability_not_granted",
    );
    assert.equal(host.acquireCount(), 0);
  });

  it("requires the contribution to declare the Host change event", async (t) => {
    const host = createTestHost({
      contribution: nativeContribution({
        capabilities: ["workspace.section.run", "workspace.git.read"],
        scope: "workspace",
        slot: "workspace.git.actions",
        subscriptions: [],
      }),
      granted,
      hostWorkspaceChangesEvents: true,
    });
    t.after(() => host.runner.dispose());
    await expectCode(
      host.runner.watchHostWorkspaceChanges("workspace.git.read"),
      "plugin_runner_undeclared_subscription",
    );
    assert.equal(host.acquireCount(), 0);
  });

  it("does not accept child-origin subscriptions to the Host change event", async (t) => {
    const host = createTestHost({ contribution, granted, hostWorkspaceChangesEvents: true });
    t.after(() => host.runner.dispose());
    for (const event of [
      "workspace.changed",
      "workspace.automations.changed",
      "projects.changed",
    ]) {
      await expectCode(
        host.runner.subscribe(event, () => undefined),
        "plugin_runner_undeclared_subscription",
      );
    }
    assert.equal(host.acquireCount(), 0);
    assert.deepEqual(host.frames(), []);
  });

  it("does not open a lease with a legacy ready frame", async (t) => {
    const host = createTestHost({ contribution, granted });
    t.after(() => host.runner.dispose());
    assert.equal(await host.runner.watchHostWorkspaceChanges("workspace.git.read"), undefined);
    assert.equal(host.frames().some((line) => line.startsWith("hostWorkspaceChangesEvent:")), false);
  });

  it("accepts the files read capability as the other named read", async (t) => {
    const host = createTestHost({
      contribution: nativeContribution({
        capabilities: ["workspace.files.read"],
        scope: "workspace",
        slot: "workspace.files.actions",
        subscriptions: ["workspace.changed"],
      }),
      granted: ["workspace.files.read"],
      hostWorkspaceChangesEvents: true,
    });
    t.after(() => host.runner.dispose());
    const lease = await host.runner.watchHostWorkspaceChanges("workspace.files.read");
    assert.ok(lease);
    lease.release();
    assert.equal(lease.closed, true);
  });

  it("pairs a domain event with its own read grant and keeps the frame shape", async (t) => {
    const host = createTestHost({
      contribution: nativeContribution({
        capabilities: ["workspace.section.run", "workspace.automations.read", "workspace.git.read"],
        scope: "workspace",
        slot: "workspace.sidePane.tab",
        subscriptions: ["workspace.automations.changed", "workspace.changed"],
      }),
      granted: ["workspace.section.run", "workspace.automations.read", "workspace.git.read"],
      hostWorkspaceChangesEvents: true,
    });
    t.after(() => host.runner.dispose());
    const lease = await host.runner.watchHostWorkspaceChanges(
      "workspace.automations.read",
      "workspace.automations.changed",
    );
    assert.ok(lease);
    // 租约创建时就固定事件：调用方不能拿它接另一个事件。
    assert.equal(lease.eventId, "workspace.automations.changed");
    assert.equal(lease.offer({ revision: 1 }), true);
    await waitFor(() =>
      host.frames().some((line) => line.startsWith("hostWorkspaceChangesEvent:")),
    );
    // 帧仍只有一格序号：事件不进入帧字段。
    assert.equal(host.frames().some((line) => line.includes("workspace.automations.changed")), false);
    // 一个 runner 仍只一份租约：换事件也要先释放。
    await expectCode(
      host.runner.watchHostWorkspaceChanges("workspace.git.read", "workspace.changed"),
      "plugin_runner_limits_exceeded",
    );
  });

  it("pairs the project catalog event with the projects read grant only", async (t) => {
    const projectContribution = (subscriptions: string[]) =>
      nativeContribution({
        capabilities: ["workspace.section.run", "projects.read", "workspace.automations.read"],
        scope: "workspace",
        slot: "project.row",
        subscriptions,
      });
    const granted = ["workspace.section.run", "projects.read", "workspace.automations.read"];

    const host = createTestHost({
      contribution: projectContribution(["projects.changed"]),
      granted,
      hostWorkspaceChangesEvents: true,
    });
    t.after(() => host.runner.dispose());
    const lease = await host.runner.watchHostWorkspaceChanges("projects.read", "projects.changed");
    assert.ok(lease);
    // 帧载荷仍只有一格序号：目录内容不上帧。
    assert.equal(lease.eventId, "projects.changed");
    assert.equal(lease.offer({ revision: 1 }), true);
    await waitFor(() =>
      host.frames().some((line) => line.startsWith("hostWorkspaceChangesEvent:")),
    );
    assert.equal(host.frames().some((line) => line.includes("projects.changed")), false);
  });

  it("rejects crossing the project catalog event with another read", async (t) => {
    const host = createTestHost({
      contribution: nativeContribution({
        capabilities: ["workspace.section.run", "projects.read", "workspace.automations.read"],
        scope: "workspace",
        slot: "project.row",
        subscriptions: ["projects.changed", "workspace.automations.changed"],
      }),
      granted: ["workspace.section.run", "projects.read", "workspace.automations.read"],
      hostWorkspaceChangesEvents: true,
    });
    t.after(() => host.runner.dispose());
    // 目录失效只能配目录读取，自动化读取只能接自动化事件。
    await expectCode(
      host.runner.watchHostWorkspaceChanges("workspace.automations.read", "projects.changed"),
      "plugin_runner_capability_not_granted",
    );
    await expectCode(
      host.runner.watchHostWorkspaceChanges("projects.read", "workspace.automations.changed"),
      "plugin_runner_capability_not_granted",
    );
    assert.equal(host.acquireCount(), 0);
    assert.deepEqual(host.frames(), []);
  });

  it("rejects a crossing event and read capability without starting the child", async (t) => {
    const host = createTestHost({
      contribution: nativeContribution({
        capabilities: ["workspace.section.run", "workspace.automations.read", "workspace.git.read"],
        scope: "workspace",
        slot: "workspace.sidePane.tab",
        subscriptions: ["workspace.automations.changed", "workspace.changed"],
      }),
      granted: ["workspace.section.run", "workspace.automations.read", "workspace.git.read"],
      hostWorkspaceChangesEvents: true,
    });
    t.after(() => host.runner.dispose());
    // 自动化读取只能接自动化事件，文件失效只能接 Git／文件读取。
    await expectCode(
      host.runner.watchHostWorkspaceChanges("workspace.automations.read", "workspace.changed"),
      "plugin_runner_capability_not_granted",
    );
    await expectCode(
      host.runner.watchHostWorkspaceChanges("workspace.git.read", "workspace.automations.changed"),
      "plugin_runner_capability_not_granted",
    );
    assert.equal(host.acquireCount(), 0);
    assert.deepEqual(host.frames(), []);
  });

  it("rejects a domain event the contribution did not declare", async (t) => {
    const host = createTestHost({
      contribution: nativeContribution({
        capabilities: ["workspace.section.run", "workspace.automations.read"],
        scope: "workspace",
        slot: "workspace.sidePane.tab",
        subscriptions: ["workspace.changed"],
      }),
      granted: ["workspace.section.run", "workspace.automations.read"],
      hostWorkspaceChangesEvents: true,
    });
    t.after(() => host.runner.dispose());
    await expectCode(
      host.runner.watchHostWorkspaceChanges("workspace.automations.read", "workspace.automations.changed"),
      "plugin_runner_undeclared_subscription",
    );
    assert.equal(host.acquireCount(), 0);
  });

  it("rechecks the read grant after an asynchronous resource acquire", async (t) => {
    const gate = createGate();
    let revoked = false;
    const host = createTestHost({
      beforeAcquireResolve: () => gate.promise,
      contribution,
      granted,
      hostWorkspaceChangesEvents: true,
      verify(requirement) {
        if (revoked && requirement?.capabilities?.includes("workspace.git.read")) {
          throw new Error("revoked during acquire");
        }
      },
    });
    t.after(() => host.runner.dispose());
    const watching = host.runner.watchHostWorkspaceChanges("workspace.git.read");
    const outcome = assert.rejects(watching, /revoked during acquire/u);
    await waitFor(() => host.acquireCount() === 1);
    revoked = true;
    gate.open();
    await outcome;
    assert.equal(host.runner.stats.children, 0);
    assert.equal(host.releaseCount(), 1);
  });

  it("keeps one outstanding frame plus the latest pending revision", async (t) => {
    let denied = false;
    const host = createTestHost({
      contribution,
      granted,
      hostWorkspaceChangesEvents: true,
      onCall: `
        const { id, sequence } = received;
        send({ type: "hostWorkspaceChangesEventAck", version: 1, id, sequence });
        send({ type: "result", version: 1, id: frame.id });
      `,
      onHostWorkspaceChangesEvent:
        'received = frame; log("changes-revision:" + frame.payload.revision);',
      preamble: "let received;",
      verify(requirement) {
        if (denied && requirement?.capabilities?.includes("workspace.git.read")) {
          throw new Error("revoked");
        }
      },
    });
    t.after(() => host.runner.dispose());
    const lease = await host.runner.watchHostWorkspaceChanges("workspace.git.read");
    assert.ok(lease);
    assert.equal(lease.offer({ revision: 1 }), true);
    assert.equal(lease.offer({ revision: 2 }), true);
    assert.equal(lease.offer({ revision: 3 }), true);
    // 重复与迟到的旧 revision 不占用槽位，也不改变已在途的那一帧。
    assert.equal(lease.offer({ revision: 3 }), false);
    assert.equal(lease.offer({ revision: 2 }), false);
    await waitFor(() => host.frames().includes("changes-revision:1"));
    await host.runner.invoke("ack");
    await waitFor(() => host.frames().includes("changes-revision:3"));
    assert.equal(lease.offer({ revision: 4 }), true);
    denied = true;
    assert.equal(lease.offer({ revision: 5 }), false);
    assert.equal(lease.closed, true);
    assert.equal(host.frames().includes("changes-revision:5"), false);
  });

  it("refuses a second lease on the same runner", async (t) => {
    const host = createTestHost({ contribution, granted, hostWorkspaceChangesEvents: true });
    t.after(() => host.runner.dispose());
    const lease = await host.runner.watchHostWorkspaceChanges("workspace.git.read");
    assert.ok(lease);
    await expectCode(
      host.runner.watchHostWorkspaceChanges("workspace.git.read"),
      "plugin_runner_limits_exceeded",
    );
    lease.release();
    assert.equal(lease.closed, true);
  });

  it("releases explicitly without writing another frame and idles the child", async (t) => {
    const host = createTestHost({
      contribution,
      granted,
      hostWorkspaceChangesEvents: true,
    });
    t.after(() => host.runner.dispose());
    const lease = await host.runner.watchHostWorkspaceChanges("workspace.git.read");
    assert.ok(lease);
    assert.equal(lease.offer({ revision: 1 }), true);
    lease.release();
    assert.equal(lease.closed, true);
    assert.equal(lease.offer({ revision: 2 }), false);
    await waitFor(() => host.frames().includes("shutdown:"));
    assert.equal(
      host.frames().filter((line) => line.startsWith("hostWorkspaceChangesEvent:")).length,
      1,
    );
  });
});

describe("native plugin UI runner: host reads", () => {
  const readOnCall = `send({ type: "hostRead", id: frame.id, version: 1, sequence: 1, capability: "session.read", input: { op: "overview" } });`;
  const replyAsResult = `send({ type: "result", id: frame.id, version: 1, output: frame });`;

  it("allows the declared read and denies it from an action without that requirement", async (t) => {
    const received: unknown[] = [];
    const host = createTestHost({
      hostRead(capability, input) {
        received.push([capability, input]);
        return { total: 2 };
      },
      onCall: readOnCall,
      onHostReadResult: replyAsResult,
    });
    t.after(() => host.runner.dispose());
    assert.deepEqual(await host.runner.invoke("refresh"), {
      type: "hostReadResult", id: "call:1", version: 1, sequence: 1, status: "ok", output: { total: 2 },
    });
    assert.deepEqual(await host.runner.invoke("submit"), {
      type: "hostReadResult", id: "call:2", version: 1, sequence: 1, status: "denied",
    });
    assert.deepEqual(received, [["session.read", { op: "overview" }]]);
  });

  it("never sends the payload if authorization is revoked during the read", async (t) => {
    let revoked = false;
    const host = createTestHost({
      hostRead() {
        revoked = true;
        return { protected: "must not be sent" };
      },
      verify() {
        if (revoked) throw new Error("revoked");
      },
      onCall: readOnCall,
      onHostReadResult: replyAsResult,
    });
    t.after(() => host.runner.dispose());
    await assert.rejects(host.runner.invoke("refresh"), /revoked/);
    assert.ok(!host.frames().includes("hostReadResult:call:1"));
  });

  it("advertises reads, rejects a write capability, and cancels an in-flight read", async (t) => {
    const controller = new AbortController();
    let readStarted = false;
    let observedSignal: AbortSignal | undefined;
    const host = createTestHost({
      hostRead(_capability, _input, signal) {
        readStarted = true;
        observedSignal = signal;
        controller.abort();
      },
      onCall: `
        if (!frame.hostRead && frame.action === "refresh") throw new Error("read not advertised");
        send({ type: "hostRead", id: frame.id, version: 1, sequence: 1, capability: frame.action === "refresh" ? "session.read" : "session.input" });
      `,
      onHostReadResult: replyAsResult,
    });
    t.after(() => host.runner.dispose());
    assert.deepEqual(await host.runner.invoke("submit"), {
      type: "hostReadResult", id: "call:1", version: 1, sequence: 1, status: "denied",
    });
    assert.equal(readStarted, false);
    await assert.rejects(host.runner.invoke("refresh", undefined, { signal: controller.signal }), { code: "plugin_runner_aborted" });
    assert.equal(readStarted, true);
    assert.equal(observedSignal?.aborted, true);
    assert.ok(!host.frames().includes("hostReadResult:call:2"));
  });
});

describe("native plugin UI runner: declared work only", () => {
  it("runs a declared action through the .mjs runner without leaking host secrets", async () => {
    const previous = { OPENAI_API_KEY: process.env.OPENAI_API_KEY, PATH: process.env.PATH };
    process.env.OPENAI_API_KEY = "sk-should-not-leak";
    process.env.ZCODE_RUNNER_SECRET = "host-secret";
    const host = createTestHost();
    try {
      const output = (await host.runner.invoke("refresh", { tab: "status" })) as {
        action: string;
        cwd: string;
        env: string[];
        input: unknown;
        keys: string[];
      };
      assert.equal(output.action, "refresh");
      assert.deepEqual(output.input, { tab: "status" });
      // 子进程 cwd 是宿主交付的插件根。
      assert.equal(output.cwd.toLowerCase(), resolve(host.scriptPath, "..").toLowerCase());
      // Host→runner 帧里没有任何身份/作用域/能力字段。
      assert.deepEqual(output.keys, ["action", "id", "input", "type", "version"]);
      // 只继承 OS 引导变量：宿主凭据与模型 key 不进入子进程。
      assert.equal(output.env.includes("OPENAI_API_KEY"), false);
      assert.equal(output.env.includes("ZCODE_RUNNER_SECRET"), false);
      assert.equal(host.frames()[0], "call:call:1");
    } finally {
      await host.runner.dispose();
      process.env.OPENAI_API_KEY = previous.OPENAI_API_KEY;
      process.env.PATH = previous.PATH;
      delete process.env.ZCODE_RUNNER_SECRET;
    }
  });

  it("keeps the .mjs main contract: the entry exports main()", async () => {
    const host = createTestHost();
    try {
      const module = (await import(pathToFileURL(host.scriptPath).href)) as { main?: unknown };
      // 直接 import 不应启动循环：只有作为可执行入口时 main() 才运行。
      assert.equal(typeof module.main, "function");
      assert.deepEqual(host.frames(), []);
    } finally {
      await host.runner.dispose();
    }
  });

  it("rejects an undeclared action without starting any child", async () => {
    const host = createTestHost();
    try {
      await expectCode(host.runner.invoke("delete-everything"), "plugin_runner_undeclared_action");
      assert.equal(host.acquireCount(), 0, "no resource lease before the declaration check");
      assert.deepEqual(host.frames(), []);
      assert.equal(host.runner.stats.children, 0);
      const [diagnostic] = host.runner.diagnostics();
      assert.equal(diagnostic.code, "plugin_runner_undeclared_action");
      assert.equal(diagnostic.category, "declaration");
      assert.equal(diagnostic.pluginId, "sample@inline");
      assert.equal(diagnostic.contributionId, "status-panel");
    } finally {
      await host.runner.dispose();
    }
  });

  it("rejects an action whose capability is not granted", async () => {
    const host = createTestHost({ granted: ["session.read"] });
    try {
      await expectCode(host.runner.invoke("submit", {}), "plugin_runner_capability_not_granted");
      assert.equal(host.acquireCount(), 0);
      const [diagnostic] = host.runner.diagnostics();
      assert.equal(diagnostic.capabilityId, "session.input");
    } finally {
      await host.runner.dispose();
    }
  });

  it("rejects a contribution without a runner entry", async () => {
    const contribution = nativeContribution();
    delete contribution.runner;
    const host = createTestHost({ contribution });
    try {
      await expectCode(host.runner.invoke("refresh"), "plugin_runner_entry_missing");
      const subscription = host.runner.subscribe("session.status.changed", () => undefined);
      await expectCode(subscription, "plugin_runner_entry_missing");
      assert.equal(host.acquireCount(), 0);
    } finally {
      await host.runner.dispose();
    }
  });

  it("rejects an undeclared subscription without starting any child", async () => {
    const host = createTestHost();
    try {
      await expectCode(
        host.runner.subscribe("workspace.files.changed", () => undefined),
        "plugin_runner_undeclared_subscription",
      );
      assert.equal(host.acquireCount(), 0);
    } finally {
      await host.runner.dispose();
    }
  });

  it("rejects input that is not JSON-serializable or exceeds the byte budget", async () => {
    const host = createTestHost({ options: { maxInputBytes: 32 } });
    try {
      const circular: Record<string, unknown> = {};
      circular.self = circular;
      await expectCode(host.runner.invoke("refresh", circular), "plugin_runner_invalid_input");
      await expectCode(
        host.runner.invoke("refresh", { text: "x".repeat(64) }),
        "plugin_runner_invalid_input",
      );
      assert.equal(host.acquireCount(), 0);
    } finally {
      await host.runner.dispose();
    }
  });

  it("keeps the host error when the binding loses authorization before I/O", async () => {
    const host = createTestHost({
      verify: () => {
        throw Object.assign(new Error("revoked"), { code: "plugin_authority_revoked" });
      },
    });
    try {
      await expectCode(host.runner.invoke("refresh"), "plugin_authority_revoked");
      assert.equal(host.acquireCount(), 0);
      assert.equal(host.runner.diagnostics()[0].category, "authority");
    } finally {
      await host.runner.dispose();
    }
  });
});

describe("native plugin UI runner: calls", () => {
  it("times out a slow call, cancels it and drops the late result", async () => {
    const host = createTestHost({
      onCall: `
if (frame.action === "refresh") { setTimeout(() => send({ type: "result", version: 1, id: frame.id, output: "late" }), 500); }`,
      // 空闲回收留出余量：取消帧发出后子进程仍活着，才能观察到迟到的 result。
      options: { callTimeoutMs: 300, idleStopMs: 1_500 },
    });
    try {
      await expectCode(host.runner.invoke("refresh"), "plugin_runner_timeout");
      await waitFor(() => host.frames().includes("cancel:call:1"));
      // 迟到 result 不结算其他调用，也不进入任何投影。
      await waitFor(() => host.runner.stats.lateFrames === 1);
      assert.equal(host.runner.state, "ready");
    } finally {
      await host.runner.dispose();
    }
  });

  it("aborts a call through the host signal", async () => {
    const host = createTestHost({
      onCall: `if (frame.action === "refresh") { /* never answer */ }`,
    });
    try {
      const controller = new AbortController();
      const pending = host.runner.invoke("refresh", undefined, { signal: controller.signal });
      await waitFor(() => host.frames().includes("call:call:1"));
      controller.abort();
      await expectCode(pending, "plugin_runner_aborted");
      await waitFor(() => host.frames().includes("cancel:call:1"));
    } finally {
      await host.runner.dispose();
    }
  });

  it("rejects an extra call when the in-flight quota is full", async () => {
    const host = createTestHost({
      onCall: `if (frame.action === "refresh") { /* hold the call open */ }`,
      options: { maxPendingCalls: 1 },
    });
    try {
      const pending = host.runner.invoke("refresh");
      await waitFor(() => host.frames().includes("call:call:1"));
      await expectCode(host.runner.invoke("refresh"), "plugin_runner_queue_full");
      // 先挂上拒绝处理，dispose 期间的在途调用不会被当成未处理拒绝。
      const closed = expectCode(pending, "plugin_runner_closed");
      await host.runner.dispose();
      await closed;
    } finally {
      await host.runner.dispose();
    }
  });

  it("surfaces the plugin's own error frame with a bounded, structured error", async () => {
    const host = createTestHost({
      onCall: `
send({
  type: "error",
  version: 1,
  id: frame.id,
  code: "plugin_needs_login",
  message: "sign in first (at C:/Users/dev/private)",
  retryable: true,
});`,
    });
    try {
      const error = (await expectCode(
        host.runner.invoke("refresh"),
        "plugin_runner_failed",
      )) as NodeJS.ErrnoException & { pluginCode?: string; retryable?: boolean };
      assert.equal(error.pluginCode, "plugin_needs_login");
      assert.equal(error.retryable, true);
      const [diagnostic] = host.runner.diagnostics();
      assert.equal(diagnostic.code, "plugin_runner_failed");
      // 诊断只说明失败类别：不回放插件写的内容或本地路径。
      assert.equal(diagnostic.message.includes("private"), false);
      assert.equal(JSON.stringify(host.runner.diagnostics()).includes("C:/Users/dev"), false);
    } finally {
      await host.runner.dispose();
    }
  });

  it("does not deliver a plugin error frame after authorization is revoked", async () => {
    let revoked = false;
    const host = createTestHost({
      onCall: `setTimeout(() => send({
  type: "error",
  version: 1,
  id: frame.id,
  code: "plugin_needs_login",
  message: "sign in first",
}), 80);`,
      verify: () => {
        if (revoked) {
          throw Object.assign(new Error("revoked"), { code: "plugin_authority_revoked" });
        }
      },
    });
    try {
      const pending = host.runner.invoke("refresh");
      await waitFor(() => host.frames().includes("call:call:1"));
      revoked = true;
      await expectCode(pending, "plugin_authority_revoked");
      assert.equal(host.runner.diagnostics()[0].category, "authority");
    } finally {
      await host.runner.dispose();
    }
  });
});

describe("native plugin UI runner: bounds", () => {
  it("refuses frames that claim an author-supplied plugin identity", async () => {
    const host = createTestHost({
      onCall: `
send({ type: "result", version: 1, id: frame.id, output: { ok: true }, pluginId: "other@inline" });`,
    });
    try {
      await expectCode(host.runner.invoke("refresh"), "plugin_runner_protocol_error");
      assert.equal(
        host.runner.diagnostics().some((item) => item.code === "plugin_runner_protocol_error"),
        true,
      );
    } finally {
      await host.runner.dispose();
    }
  });

  it("refuses a frame larger than the frame budget", async () => {
    const host = createTestHost({
      onCall: `
send({ type: "result", version: 1, id: frame.id, output: "x".repeat(400) });`,
      options: { maxFrameBytes: 200 },
    });
    try {
      await expectCode(host.runner.invoke("refresh"), "plugin_runner_protocol_error");
    } finally {
      await host.runner.dispose();
    }
  });

  it("stops a runner that exceeds the frame rate quota", async () => {
    const host = createTestHost({
      onCall: `
for (let index = 0; index < 12; index += 1) {
  send({ type: "event", version: 1, id: "event:1", sequence: index + 1, payload: index });
}`,
      options: { maxFramesPerSecond: 4 },
      onSubscribe: `/* keep the subscription open */`,
      sendReady: true,
    });
    try {
      const lease = await host.runner.subscribe("session.status.changed", () => undefined);
      await expectCode(host.runner.invoke("refresh"), "plugin_runner_limits_exceeded");
      lease.release();
      assert.equal(
        host.runner.diagnostics().some((item) => item.code === "plugin_runner_limits_exceeded"),
        true,
      );
    } finally {
      await host.runner.dispose();
    }
  });

  it("rejects an event whose sequence goes backwards", async () => {
    const host = createTestHost({
      onSubscribe: `
send({ type: "event", version: 1, id: frame.id, sequence: 5, payload: "first" });
send({ type: "event", version: 1, id: frame.id, sequence: 4, payload: "second" });`,
    });
    try {
      const seen: unknown[] = [];
      const lease = await host.runner.subscribe("session.status.changed", (payload) => {
        seen.push(payload);
      });
      await waitFor(() =>
        host.runner.diagnostics().some((item) => item.code === "plugin_runner_protocol_error"),
      );
      lease.release();
      assert.deepEqual(seen, ["first"]);
    } finally {
      await host.runner.dispose();
    }
  });
});

describe("native plugin UI runner: subscription leases", () => {
  it("shares one subscription across leases and unsubscribes only after the last release", async () => {
    const host = createTestHost({
      onSubscribe: `
send({ type: "event", version: 1, id: frame.id, sequence: 1, payload: { status: "running" } });`,
    });
    try {
      const first: unknown[] = [];
      const second: unknown[] = [];
      const firstLease = await host.runner.subscribe("session.status.changed", (payload) => {
        first.push(payload);
      });
      const secondLease = await host.runner.subscribe("session.status.changed", (payload) => {
        second.push(payload);
      });
      await waitFor(() => first.length === 1 && second.length === 1);
      // 两个消费者共享同一个子进程订阅：只写一次 subscribe。
      assert.deepEqual(
        host.frames().filter((frame) => frame.startsWith("subscribe:")),
        ["subscribe:event:1"],
      );
      assert.equal(host.runner.subscriptionRetainCount("session.status.changed"), 2);
      firstLease.release();
      assert.equal(host.runner.subscriptionRetainCount("session.status.changed"), 1);
      assert.equal(
        host.frames().some((frame) => frame.startsWith("unsubscribe:")),
        false,
      );
      secondLease.release();
      await waitFor(() => host.frames().includes("unsubscribe:event:1"));
      // 最后一个租约释放后关联工作结束：子进程被回收，资源租约释放一次。
      await waitFor(() => host.runner.state === "idle");
      assert.equal(host.releaseCount(), 1);
      assert.equal(host.runner.subscriptionRetainCount("session.status.changed"), 0);
    } finally {
      await host.runner.dispose();
    }
  });

  it("keeps the newest events and counts the drops for a slow consumer", async () => {
    const host = createTestHost({
      onCall: `
if (frame.action === "refresh") {
  for (let index = 1; index <= 100; index += 1) {
    send({ type: "event", version: 1, id: "event:1", sequence: index, payload: index });
  }
  send({ type: "result", version: 1, id: frame.id, output: "flooded" });
}`,
      options: { maxPendingEvents: 8, maxFramesPerSecond: 500 },
    });
    try {
      const seen: unknown[] = [];
      let open: (() => void) | undefined;
      const gate = new Promise<void>((resolveGate) => {
        open = resolveGate;
      });
      const lease = await host.runner.subscribe("session.status.changed", async (payload) => {
        await gate;
        seen.push(payload);
      });
      const call = host.runner.invoke("refresh");
      await waitFor(() => host.runner.stats.droppedEvents > 0);
      // 积压上限是 8：100 条事件里绝大多数被丢弃，只留最旧的中间态被扔掉后的尾部。
      assert.ok(
        host.runner.stats.droppedEvents >= 80,
        `dropped ${host.runner.stats.droppedEvents} events`,
      );
      open?.();
      assert.equal(await call, "flooded");
      // 投递是异步的：等到积压真正排空再检查交付集合。
      await waitFor(() => seen[seen.length - 1] === 100);
      assert.ok(
        seen.length <= 10,
        `delivered ${seen.length} events, dropped ${host.runner.stats.droppedEvents}`,
      );
      // 丢的是最旧中间态：最后交付的是最新事件，不会被旧值覆盖。
      assert.equal(seen[seen.length - 1], 100);
      lease.release();
    } finally {
      await host.runner.dispose();
    }
  });

  it("drops frames that arrive after the subscription was released", async () => {
    const host = createTestHost({
      onUnsubscribe: `
send({ type: "event", version: 1, id: frame.id, sequence: 9, payload: "late" });`,
    });
    try {
      const seen: unknown[] = [];
      const lease = await host.runner.subscribe("session.status.changed", (payload) => {
        seen.push(payload);
      });
      lease.release();
      await waitFor(() => host.frames().includes("unsubscribe:event:1"));
      await waitFor(() => host.runner.stats.lateFrames === 1);
      assert.deepEqual(seen, []);
    } finally {
      await host.runner.dispose();
    }
  });

  it("keeps leases across a child restart and resubscribes", async () => {
    const host = createTestHost({
      onCall: `
if (frame.action === "submit") { process.exit(1); }
send({ type: "result", version: 1, id: frame.id, output: "ok" });`,
    });
    const seen: unknown[] = [];
    try {
      const lease = await host.runner.subscribe("session.status.changed", (payload) => {
        seen.push(payload);
      });
      assert.equal(host.runner.stats.children, 1);
      await expectCode(host.runner.invoke("submit", {}), "plugin_runner_exited");
      // 子进程退出不丢失租约：租约仍在，下一次使用重启并重新订阅。
      assert.equal(host.runner.subscriptionRetainCount("session.status.changed"), 1);
      assert.equal(await host.runner.invoke("refresh"), "ok");
      assert.equal(host.runner.stats.children, 2);
      assert.equal(host.runner.stats.restarts, 1);
      const subscribes = host.frames().filter((frame) => frame.startsWith("subscribe:"));
      assert.deepEqual(subscribes, ["subscribe:event:1", "subscribe:event:2"]);
      lease.release();
    } finally {
      await host.runner.dispose();
      assert.deepEqual(seen, []);
    }
  });
});

describe("native plugin UI runner: execution resource races", () => {
  it("disposes while the resource is still being acquired without spawning", async () => {
    const gate = createGate();
    const host = createTestHost({ beforeAcquireResolve: () => gate.promise });
    const pending = host.runner.invoke("refresh");
    await waitFor(() => host.acquireCount() === 1);
    const closed = expectCode(pending, "plugin_runner_closed");
    await host.runner.dispose();
    // 取得租约晚于 dispose：不再 spawn，并立即归还这一份租约。
    gate.open();
    await closed;
    await waitFor(() => host.releaseCount() === 1);
    assert.equal(host.runner.stats.children, 0);
    assert.deepEqual(host.frames(), []);
    assert.equal(host.runner.state, "closed");
  });

  it("aborts during acquire without writing a call frame and releases the lease", async () => {
    const gate = createGate();
    const host = createTestHost({ beforeAcquireResolve: () => gate.promise });
    const controller = new AbortController();
    const pending = host.runner.invoke("refresh", undefined, { signal: controller.signal });
    await waitFor(() => host.acquireCount() === 1);
    controller.abort();
    gate.open();
    await expectCode(pending, "plugin_runner_aborted");
    assert.equal(
      host.frames().some((frame) => frame.startsWith("call:")),
      false,
    );
    await waitFor(() => host.releaseCount() === 1);
    await waitFor(() => host.runner.state === "idle");
  });

  it("does not spawn when authorization is revoked while the resource is being acquired", async () => {
    const gate = createGate();
    let revoked = false;
    const host = createTestHost({
      beforeAcquireResolve: () => gate.promise,
      verify: () => {
        if (revoked) {
          throw Object.assign(new Error("revoked"), { code: "plugin_authority_revoked" });
        }
      },
    });
    try {
      const pending = host.runner.invoke("refresh");
      await waitFor(() => host.acquireCount() === 1);
      // 取得私有副本是异步的：期间撤权，恢复后不得 spawn。
      revoked = true;
      gate.open();
      await expectCode(pending, "plugin_authority_revoked");
      assert.equal(host.runner.stats.children, 0);
      assert.deepEqual(host.frames(), []);
      await waitFor(() => host.releaseCount() === 1);
    } finally {
      await host.runner.dispose();
    }
  });

  it("keeps the generation lease until the child really exits after the shutdown signal", async () => {
    const host = createTestHost({
      // 子进程忽略 shutdown 宽限：宿主必须 SIGKILL 并等它真的退出后才归还租约。
      onShutdown: `setTimeout(() => process.exit(0), 400);`,
      options: { idleStopMs: 0, shutdownGraceMs: 40 },
    });
    try {
      const lease = await host.runner.subscribe("session.status.changed", () => undefined);
      const startedAt = Date.now();
      lease.release();
      // 停止请求发出后租约仍然保留：子进程还在跑。
      assert.equal(host.releaseCount(), 0);
      await waitFor(() => host.releaseCount() === 1);
      assert.ok(Date.now() - startedAt >= 35, "the lease must outlive the shutdown grace period");
      assert.equal(host.runner.state, "idle");
    } finally {
      await host.runner.dispose();
    }
  });
});

/**
 * 子进程收到 shutdown 后不立即退出，而是等测试写放行文件：
 * 拆卸窗口由测试控制，不靠 sleep 抢时序。
 */
const GATED_SHUTDOWN = `
log("shutdown-pending");
while (!existsSync(framesPath + ".allow-exit")) {
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 5));
}
process.exit(0);`;

function allowChildExit(host: TestHost): void {
  writeFileSync(`${host.framesPath}.allow-exit`, "");
}

describe("native plugin UI runner: teardown ownership races", () => {
  it("starts no new child until the stopping child exits and its own lease is released", async () => {
    const host = createTestHost({
      onShutdown: GATED_SHUTDOWN,
      options: { idleStopMs: 0, shutdownGraceMs: 4_000 },
    });
    try {
      const lease = await host.runner.subscribe("session.status.changed", () => undefined);
      lease.release();
      // 空闲回收已开始，子进程还在退出：本代租约不能提前归还。
      assert.equal(host.runner.state, "stopping");
      assert.equal(host.releaseCount(), 0);
      // 拆卸窗口里的新动作与新订阅只能等：不得启动第二个子进程，也不得先取租约。
      const pendingCall = host.runner.invoke("refresh");
      const pendingLease = host.runner.subscribe("session.status.changed", () => undefined);
      assert.equal(host.runner.state, "stopping");
      assert.equal(host.acquireCount(), 1);
      assert.equal(host.runner.stats.children, 1);
      assert.equal(
        host.frames().some((frame) => frame.startsWith("call:")),
        false,
      );
      // 放行旧子进程：它自己的租约先归还，之后才取得下一代租约并 spawn。
      allowChildExit(host);
      const output = (await pendingCall) as { action: string };
      assert.equal(output.action, "refresh");
      const nextLease = await pendingLease;
      assert.deepEqual(host.leaseEvents(), ["acquire:1", "release:1", "acquire:2"]);
      assert.equal(host.runner.stats.children, 2);
      assert.equal(host.runner.state, "ready");
      nextLease.release();
    } finally {
      await host.runner.dispose();
    }
  });

  it("releases a stopping child's lease once when dispose joins the idle stop", async () => {
    const host = createTestHost({
      onShutdown: GATED_SHUTDOWN,
      options: { idleStopMs: 0, shutdownGraceMs: 4_000 },
    });
    const lease = await host.runner.subscribe("session.status.changed", () => undefined);
    lease.release();
    assert.equal(host.runner.state, "stopping");
    const first = host.runner.dispose();
    const second = host.runner.dispose();
    assert.equal(first, second);
    // dispose 加入同一个拆卸任务：子进程真正退出前不归还租约，也不再停一次。
    assert.equal(host.releaseCount(), 0);
    await expectCode(host.runner.invoke("refresh"), "plugin_runner_closed");
    await expectCode(
      host.runner.subscribe("session.status.changed", () => undefined),
      "plugin_runner_closed",
    );
    assert.equal(host.acquireCount(), 1);
    assert.equal(host.runner.state, "closed");
    allowChildExit(host);
    await first;
    assert.equal(host.releaseCount(), 1);
    assert.deepEqual(host.leaseEvents(), ["acquire:1", "release:1"]);
    assert.equal(host.runner.stats.children, 1);
  });
});

describe("native plugin UI runner: per-caller subscription authorization", () => {
  it("drops the rest of a slow caller's queue after await once that caller is revoked", async () => {
    const host = createTestHost({
      onCall: `
if (frame.action === "refresh") {
  for (let index = 1; index <= 3; index += 1) {
    send({ type: "event", version: 1, id: "event:1", sequence: index, payload: index });
  }
  send({ type: "result", version: 1, id: frame.id, output: "ok" });
}`,
    });
    try {
      let revoked = false;
      const slowSeen: unknown[] = [];
      const fastSeen: unknown[] = [];
      const gate = createGate();
      const slow = await host.runner.subscribe(
        "session.status.changed",
        async (payload) => {
          await gate.promise;
          slowSeen.push(payload);
        },
        {
          authorize: () => {
            if (revoked) {
              throw Object.assign(new Error("revoked"), { code: "plugin_authority_revoked" });
            }
          },
        },
      );
      await host.runner.subscribe(
        "session.status.changed",
        (payload) => {
          fastSeen.push(payload);
        },
        { authorize: () => undefined },
      );
      assert.equal(await host.runner.invoke("refresh"), "ok");
      // 两个调用方共享同一个子进程订阅帧。
      await waitFor(() => fastSeen.length === 3);
      assert.deepEqual(
        host.frames().filter((frame) => frame.startsWith("subscribe:")),
        ["subscribe:event:1"],
      );
      // 慢调用方还在 await：此时撤权，排队中的旧事件不得在 await 之后补投。
      revoked = true;
      gate.open();
      await waitFor(() => slowSeen.length === 1);
      await delay(50);
      assert.deepEqual(slowSeen, [1]);
      assert.deepEqual(fastSeen, [1, 2, 3]);
      // 撤权的调用方不再占着共享订阅：租约在复核失败时被回收。
      await waitFor(() => host.runner.subscriptionRetainCount("session.status.changed") === 1);
      slow.release();
    } finally {
      await host.runner.dispose();
    }
  });
});

describe("native plugin UI runner: authorization and cleanup", () => {
  it("does not deliver a result after the binding loses authorization", async () => {
    let revoked = false;
    const host = createTestHost({
      onCall: `setTimeout(() => send({ type: "result", version: 1, id: frame.id, output: "late" }), 80);`,
      verify: () => {
        if (revoked) {
          throw Object.assign(new Error("revoked"), { code: "plugin_authority_revoked" });
        }
      },
    });
    try {
      const pending = host.runner.invoke("refresh");
      await waitFor(() => host.frames().includes("call:call:1"));
      // 子进程已有在途调用：此时撤权，result 交付前必须再复核一次。
      revoked = true;
      await expectCode(pending, "plugin_authority_revoked");
      assert.equal(host.runner.diagnostics()[0].category, "authority");
    } finally {
      await host.runner.dispose();
    }
  });

  it("rejects in-flight calls when the child exits unexpectedly", async () => {
    const host = createTestHost({
      onCall: `setTimeout(() => process.exit(3), 10);`,
    });
    try {
      const error = (await expectCode(
        host.runner.invoke("refresh"),
        "plugin_runner_exited",
      )) as NodeJS.ErrnoException;
      assert.match(error.message, /code 3/);
      assert.equal(
        host.runner.diagnostics().some((item) => item.code === "plugin_runner_exited"),
        true,
      );
      assert.equal(host.runner.state, "idle");
      assert.equal(host.releaseCount(), 1);
    } finally {
      await host.runner.dispose();
    }
  });

  it("stops the child on startup budget expiry", async () => {
    const host = createTestHost({
      options: { startupTimeoutMs: 100 },
      sendReady: false,
    });
    try {
      await expectCode(host.runner.invoke("refresh"), "plugin_runner_start_failed");
      await waitFor(() => host.runner.state === "idle");
      await waitFor(() => host.releaseCount() === 1);
      assert.equal(
        host.runner.diagnostics().some((item) => item.code === "plugin_runner_start_failed"),
        true,
      );
    } finally {
      await host.runner.dispose();
    }
  });

  it("disposes idempotently: rejects pending calls once and releases the lease once", async () => {
    const host = createTestHost({
      onCall: `if (frame.action === "refresh") { /* hold */ }`,
    });
    const pending = host.runner.invoke("refresh");
    await waitFor(() => host.frames().includes("call:call:1"));
    const first = host.runner.dispose();
    const second = host.runner.dispose();
    assert.equal(first, second);
    await expectCode(pending, "plugin_runner_closed");
    await first;
    assert.equal(host.releaseCount(), 1);
    assert.equal(host.runner.state, "closed");
    await expectCode(host.runner.invoke("refresh"), "plugin_runner_closed");
  });
});

describe("native plugin UI runner: host writes", () => {
  const contribution = nativeContribution({
    actions: [
      { access: "read", id: "inspect", requires: ["session.read"], title: "Inspect" },
      { access: "write", id: "persist", requires: ["plugin.settings.write"], title: "Persist" },
    ],
    capabilities: ["session.read", "plugin.settings.write"],
    scope: "workspace",
    slot: "settings.page",
  });
  const writeOnCall = `send({ type: "hostWrite", id: frame.id, version: 1, sequence: 1, capability: "plugin.settings.write", input: { set: { note: "x" } } });`;
  const replyAsResult = `send({ type: "result", id: frame.id, version: 1, output: frame });`;

  it("allows the declared write and denies it from an action without that requirement", async (t) => {
    const received: unknown[] = [];
    const host = createTestHost({
      contribution,
      granted: ["plugin.settings.write", "session.read"],
      hostWrite(capability, input) {
        received.push([capability, input]);
        return { appliedKeys: ["note"], status: "ok" };
      },
      onCall: writeOnCall,
      onHostWriteResult: replyAsResult,
    });
    t.after(() => host.runner.dispose());
    assert.deepEqual(await host.runner.invoke("persist", undefined), {
      output: { appliedKeys: ["note"], status: "ok" },
      status: "ok",
      type: "hostWriteResult",
      id: "call:1",
      version: 1,
      sequence: 1,
    });
    // 读动作没有声明写能力：写帧按 denied 回执，端口不被调用。
    assert.deepEqual(await host.runner.invoke("inspect", undefined), {
      type: "hostWriteResult",
      id: "call:2",
      version: 1,
      sequence: 1,
      status: "denied",
    });
    assert.deepEqual(received, [["plugin.settings.write", { set: { note: "x" } }]]);
  });

  it("advertises writes only for actions that require a write capability", async (t) => {
    const host = createTestHost({
      contribution,
      granted: ["plugin.settings.write", "session.read"],
      hostWrite() {
        return { status: "ok" };
      },
      onCall: `
        if (frame.action === "persist" && frame.hostWrite !== true) throw new Error("write not advertised");
        if (frame.action === "inspect" && frame.hostWrite === true) throw new Error("write advertised for a read action");
        send({ type: "result", id: frame.id, version: 1, output: frame });
      `,
    });
    t.after(() => host.runner.dispose());
    const written = (await host.runner.invoke("persist", undefined)) as { hostWrite?: true };
    assert.equal(written.hostWrite, true);
    const read = (await host.runner.invoke("inspect", undefined)) as { hostWrite?: true };
    assert.equal(read.hostWrite, undefined);
  });

  it("never delivers the receipt if authorization is revoked during the write", async (t) => {
    let revoked = false;
    let writes = 0;
    const host = createTestHost({
      contribution,
      granted: ["plugin.settings.write", "session.read"],
      hostWrite() {
        writes += 1;
        revoked = true;
        return { status: "ok" };
      },
      onCall: writeOnCall,
      onHostWriteResult: replyAsResult,
      verify() {
        if (revoked) throw new Error("revoked");
      },
    });
    t.after(() => host.runner.dispose());
    await assert.rejects(host.runner.invoke("persist", undefined), /revoked/);
    assert.equal(writes, 1);
    // 写入已经越过 owner 提交点，但回执不再交给子进程。
    assert.ok(!host.frames().includes("hostWriteResult:call:1"));
  });

  it("keeps one write in flight per runner and rejects the rest as unavailable", async (t) => {
    const gate = createGate();
    let writes = 0;
    const host = createTestHost({
      contribution,
      granted: ["plugin.settings.write", "session.read"],
      hostWrite() {
        writes += 1;
        return gate.promise.then(() => ({ status: "ok" }));
      },
      onCall: `
        send({ type: "hostWrite", id: frame.id, version: 1, sequence: 1, capability: "plugin.settings.write", input: { set: { a: "1" } } });
        send({ type: "hostWrite", id: frame.id, version: 1, sequence: 2, capability: "plugin.settings.write", input: { set: { b: "2" } } });
      `,
      onHostWriteResult: `
        if (frame.sequence === 2) send({ type: "result", id: frame.id, version: 1, output: frame });
      `,
    });
    t.after(() => host.runner.dispose());
    assert.deepEqual(await host.runner.invoke("persist", undefined), {
      type: "hostWriteResult",
      id: "call:1",
      version: 1,
      sequence: 2,
      status: "unavailable",
    });
    assert.equal(writes, 1);
    gate.open();
  });

  it("drops a repeated sequence without answering it", async (t) => {
    const host = createTestHost({
      contribution,
      granted: ["plugin.settings.write", "session.read"],
      hostWrite() {
        return { status: "ok" };
      },
      onCall: `
        send({ type: "hostWrite", id: frame.id, version: 1, sequence: 1, capability: "plugin.settings.write", input: { set: { a: "1" } } });
      `,
      onHostWriteResult: `
        if (frame.sequence !== 1) throw new Error("unexpected sequence");
        send({ type: "hostWrite", id: frame.id, version: 1, sequence: 1, capability: "plugin.settings.write", input: { set: { a: "1" } } });
        send({ type: "result", id: frame.id, version: 1, output: frame });
      `,
    });
    t.after(() => host.runner.dispose());
    await host.runner.invoke("persist", undefined);
    await waitFor(() => host.runner.stats.lateFrames >= 1);
    // 重复序号既不回执也不重复提交：只有第一帧产生了一次回执。
    assert.equal(host.frames().filter((line) => line.startsWith("hostWriteResult:")).length, 1);
  });

  it("cancels the write when the action is aborted mid-flight", async (t) => {
    const controller = new AbortController();
    let observedSignal: AbortSignal | undefined;
    const host = createTestHost({
      contribution,
      granted: ["plugin.settings.write", "session.read"],
      hostWrite(_capability, _input, signal) {
        observedSignal = signal;
        controller.abort();
        return { status: "ok" };
      },
      onCall: writeOnCall,
      onHostWriteResult: replyAsResult,
    });
    t.after(() => host.runner.dispose());
    await assert.rejects(host.runner.invoke("persist", undefined, { signal: controller.signal }), {
      code: "plugin_runner_aborted",
    });
    assert.equal(observedSignal?.aborted, true);
    assert.ok(!host.frames().includes("hostWriteResult:call:1"));
  });

  it("terminates the child and settles the call when the successful write receipt cannot be enqueued", async (t) => {
    // 帧上限调小，让成功回执必然超出单帧预算：`process.write` 返回 false（有界写缓冲不接收），
    // 此时写入已经越过 owner 提交点，不能静默丢弃。
    const host = createTestHost({
      contribution,
      granted: ["plugin.settings.write", "session.read"],
      hostWrite() {
        return { appliedKeys: ["note"], padding: "x".repeat(1024) };
      },
      onCall: writeOnCall,
      // 单次调用预算调小：回执静默丢失时会退化成 timeout，此时断言仍能快速失败。
      options: { callTimeoutMs: 1_000, maxFrameBytes: 512, shutdownGraceMs: 500 },
    });
    t.after(() => host.runner.dispose());
    const error = await expectCode(
      host.runner.invoke("persist", { set: { note: "x" } }),
      "plugin_runner_limits_exceeded",
    );
    // 措辞只说明回执丢失，不能把已提交的写入说成未落盘。
    assert.match(error.message, /may already be persisted/);
    assert.ok(!/not (written|persisted|saved)/i.test(error.message));
    // 同一代子进程被终止（shutdown 帧 + 租约随退出归还），子进程从未收到回执。
    await waitFor(() => host.runner.state === "idle" && host.releaseCount() === 1);
    assert.ok(host.frames().includes("shutdown:"));
    assert.ok(!host.frames().some((line) => line.startsWith("hostWriteResult:")));
    const diagnostics = host.runner.diagnostics();
    assert.equal(diagnostics.at(-1)?.category, "limits");
    assert.match(diagnostics.at(-1)?.message ?? "", /may already be persisted/);
  });
});

describe("native plugin UI runner: Host session history", () => {
  const contribution = nativeContribution({
    actions: [{ access: "read", id: "read", requires: ["session.read"], title: "Read" }],
    capabilities: ["session.read", "session.panel.run"],
    subscriptions: ["session.history.changed"],
  });
  const granted = ["session.read", "session.panel.run"];
  /** 回执原样返回，并把收到的载荷键名记进帧日志：帧形状必须只有 `revision`。 */
  const echoAck = `
    log("history:" + frame.sequence + ":" + Object.keys(frame.payload).join(","));
    send({ type: "hostSessionHistoryEventAck", version: 1, id: frame.id, sequence: frame.sequence });
  `;

  it("refuses a runner without the session read grant and never starts the child", async (t) => {
    const host = createTestHost({ contribution, granted: ["session.panel.run"], sessionHistoryEvents: true });
    t.after(() => host.runner.dispose());
    await expectCode(host.runner.watchHostSessionHistory(), "plugin_runner_capability_not_granted");
    assert.equal(host.acquireCount(), 0);
    assert.deepEqual(host.frames(), []);
  });

  it("requires the contribution to declare the history event", async (t) => {
    const host = createTestHost({
      contribution: nativeContribution({
        capabilities: ["session.read", "session.panel.run"],
        subscriptions: [],
      }),
      granted,
      sessionHistoryEvents: true,
    });
    t.after(() => host.runner.dispose());
    await expectCode(
      host.runner.watchHostSessionHistory(),
      "plugin_runner_undeclared_subscription",
    );
    assert.equal(host.acquireCount(), 0);
  });

  it("does not open a lease with a legacy ready frame", async (t) => {
    const host = createTestHost({ contribution, granted });
    t.after(() => host.runner.dispose());
    assert.equal(await host.runner.watchHostSessionHistory(), undefined);
    assert.equal(
      host.frames().some((line) => line.startsWith("hostSessionHistoryEvent:")),
      false,
    );
  });

  it("does not accept a child-origin subscription to the Host history event", async (t) => {
    const host = createTestHost({ contribution, granted, sessionHistoryEvents: true });
    t.after(() => host.runner.dispose());
    await expectCode(
      host.runner.subscribe("session.history.changed", () => undefined),
      "plugin_runner_undeclared_subscription",
    );
    assert.equal(host.acquireCount(), 0);
  });

  it("writes one narrow payload per delivery and forwards the acknowledgment", async (t) => {
    const acked: number[] = [];
    const host = createTestHost({
      contribution,
      granted,
      onHostSessionHistoryEvent: echoAck,
      sessionHistoryEvents: true,
    });
    t.after(() => host.runner.dispose());
    const lease = await host.runner.watchHostSessionHistory({ onAck: (n) => acked.push(n) });
    assert.ok(lease);
    assert.equal(lease.offer({ revision: 3, sequence: 1 }), true);
    await waitFor(() => acked.length === 1);
    // 交付再走一格：序号是 owner 给的，runner 不自己生成。
    assert.equal(lease.offer({ revision: 4, sequence: 2 }), true);
    await waitFor(() => acked.length === 2);
    assert.deepEqual(acked, [1, 2]);
    // 帧里只有 `revision`：没有会话、条目、正文或游标。
    assert.ok(host.frames().includes("history:1:revision"));
    assert.ok(host.frames().includes("history:2:revision"));
    lease.release();
    assert.equal(lease.closed, true);
  });

  it("allows only a lease-bound session.read and returns its result", async (t) => {
    const reads: unknown[] = [];
    const host = createTestHost({
      contribution,
      granted,
      hostRead(capability, input) {
        reads.push([capability, input]);
        return { entries: [{ role: "user" }] };
      },
      onHostSessionHistoryEvent: `
        send({ type: "hostSessionHistoryEventAck", version: 1, id: frame.id, sequence: frame.sequence });
        send({ type: "hostRead", version: 1, id: frame.id, historyLeaseId: frame.id, sequence: 1, capability: "session.read", input: { kind: "page" } });
      `,
      sessionHistoryEvents: true,
    });
    t.after(() => host.runner.dispose());
    const lease = await host.runner.watchHostSessionHistory();
    assert.ok(lease);
    lease.offer({ revision: 1, sequence: 1 });
    await waitFor(() => host.frames().some((line) => line.startsWith("hostReadResult:")));
    assert.deepEqual(reads, [["session.read", { kind: "page" }]]);
    assert.ok(host.frames().some((line) => line.startsWith("hostReadResult:")));
    lease.release();
  });

  it("requeries after ACK advances the notification slot and keeps delivering during the read", async (t) => {
    let started = false;
    const read = Promise.withResolvers<unknown>();
    const acked: number[] = [];
    const host = createTestHost({
      contribution,
      granted,
      sessionHistoryEvents: true,
      onHostSessionHistoryEvent: `${echoAck}
        if (frame.sequence === 1) {
          send({ type: "hostRead", version: 1, id: frame.id, historyLeaseId: frame.id, sequence: 1, capability: "session.read" });
        }
      `,
      onHostReadResult: `log("read:" + frame.sequence + ":" + frame.status);`,
      hostRead() {
        started = true;
        return read.promise;
      },
    });
    t.after(() => host.runner.dispose());
    const lease = await host.runner.watchHostSessionHistory({
      onAck(sequence) {
        acked.push(sequence);
        if (sequence === 1) lease?.offer({ revision: 2, sequence: 2 });
      },
    });
    assert.ok(lease);
    assert.equal(lease.offer({ revision: 1, sequence: 1 }), true);
    await waitFor(() => acked.length === 2);
    await waitFor(() => host.frames().includes("history:2:revision"));
    await waitFor(() => started);
    assert.equal(lease.offer({ revision: 3, sequence: 3 }), true);
    await waitFor(() => acked.length === 3);
    read.resolve({ page: { entries: [] } });
    await waitFor(() => host.frames().includes("read:1:ok"));
    assert.deepEqual(acked, [1, 2, 3]);
  });

  it("replies unavailable once to a busy sequence and closes right after read 16", async (t) => {
    const first = Promise.withResolvers<unknown>();
    let reads = 0;
    let closed = 0;
    const host = createTestHost({
      contribution,
      granted,
      sessionHistoryEvents: true,
      preamble: `const request = (id, sequence) => send({ type: "hostRead", version: 1, id, historyLeaseId: id, sequence, capability: "session.read" });`,
      onHostSessionHistoryEvent: `${echoAck}
        request(frame.id, 1);
        request(frame.id, 2);
        request(frame.id, 2);
      `,
      onHostReadResult: `
        log("read:" + frame.sequence + ":" + frame.status);
        if (frame.sequence === 1) request(frame.id, 3);
        if (frame.sequence >= 3 && frame.sequence < 17) request(frame.id, frame.sequence + 1);
      `,
      hostRead() {
        reads += 1;
        if (reads === 1) return first.promise;
        if (reads === 16) throw new Error("read failed");
        return { page: { entries: [] } };
      },
    });
    t.after(() => host.runner.dispose());
    const lease = await host.runner.watchHostSessionHistory({ onClose: () => closed++ });
    assert.ok(lease);
    assert.equal(lease.offer({ revision: 1, sequence: 1 }), true);
    await waitFor(() => host.frames().includes("read:2:unavailable"));
    assert.equal(reads, 1);
    first.resolve({ page: { entries: [] } });
    await waitFor(() => host.frames().includes("read:17:unavailable"));
    assert.equal(reads, 16);
    assert.equal(lease.closed, true);
    lease.release();
    assert.equal(closed, 1);
    assert.equal(host.runner.stats.lateFrames, 1);
    assert.deepEqual(host.frames().filter((line) => line.startsWith("read:2:")), ["read:2:unavailable"]);
  });

  for (const rejects of [false, true]) {
    it(`aborts released reads and counts late ${rejects ? "rejection" : "completion"}`, async (t) => {
      const read = Promise.withResolvers<unknown>();
      let signal: AbortSignal | undefined;
      const host = createTestHost({
        contribution,
        granted,
        sessionHistoryEvents: true,
        onHostSessionHistoryEvent: `${echoAck}
          send({ type: "hostRead", version: 1, id: frame.id, historyLeaseId: frame.id, sequence: 1, capability: "session.read" });
        `,
        hostRead(_capability, _input, abortSignal) {
          signal = abortSignal;
          return read.promise;
        },
      });
      t.after(() => host.runner.dispose());
      const lease = await host.runner.watchHostSessionHistory();
      assert.ok(lease);
      assert.equal(lease.offer({ revision: 1, sequence: 1 }), true);
      await waitFor(() => signal !== undefined);
      lease.release();
      assert.equal(signal?.aborted, true);
      if (rejects) read.reject(new Error("read failed"));
      else read.resolve({ page: { entries: [] } });
      await waitFor(() => host.runner.stats.lateFrames === 1);
      assert.equal(host.frames().some((line) => line.startsWith("hostReadResult:")), false);
    });
  }

  it("keeps one in-flight frame and one lease per runner", async (t) => {
    const acked: number[] = [];
    const host = createTestHost({ contribution, granted, sessionHistoryEvents: true });
    t.after(() => host.runner.dispose());
    const lease = await host.runner.watchHostSessionHistory({ onAck: (n) => acked.push(n) });
    assert.ok(lease);
    // 没有子进程回执时第二格不写帧，也不推进已发序号。
    assert.equal(lease.offer({ revision: 1, sequence: 1 }), true);
    assert.equal(lease.offer({ revision: 2, sequence: 2 }), true);
    await waitFor(() => host.frames().some((line) => line.startsWith("hostSessionHistoryEvent:")));
    assert.equal(
      host.frames().filter((line) => line.startsWith("hostSessionHistoryEvent:")).length,
      1,
    );
    await expectCode(host.runner.watchHostSessionHistory(), "plugin_runner_limits_exceeded");
    // 重复或倒退的序号不重发。
    assert.equal(lease.offer({ revision: 3, sequence: 1 }), true);
    await waitFor(() => host.runner.stats.lateFrames >= 1);
    assert.deepEqual(acked, []);
  });
});

describe("native plugin UI runner: private settings changes", () => {
  const eventId = "plugin.settings.changed";
  const read = "plugin.settings.read";
  const write = "plugin.settings.write";
  const contribution = nativeContribution({
    actions: [{ access: "read", id: "sync", requires: [], title: "Sync" }],
    capabilities: [read, write, "workspace.git.read"],
    scope: "workspace",
    slot: "workspace.git.section",
    subscriptions: [eventId, "workspace.changed"],
  });
  const enabled = { eventSupported: (event: string) => event === eventId };
  const options = { idleStopMs: 0 };
  const framePrefix = "hostPluginSettingsChangesEvent:";
  const logPrivate = 'received = frame; log("private:" + frame.payload.revision);';
  const ackPrivate =
    'send({ type: "hostPluginSettingsChangesEventAck", version: 1, id: received.id, sequence: received.sequence });';
  const result = 'send({ type: "result", version: 1, id: frame.id });';

  it("requires a supported and declared subscription, a workspace binding and an independent read grant", async (t) => {
    for (const [entry, granted, code] of [
      [
        { ...contribution, subscriptions: ["workspace.changed"] },
        [read],
        "plugin_runner_undeclared_subscription",
      ],
      [
        { ...contribution, capabilities: [write] },
        [read, write],
        "plugin_runner_capability_not_granted",
      ],
      [contribution, [write, "workspace.git.read"], "plugin_runner_capability_not_granted"],
    ] as const) {
      const host = createTestHost({
        contribution: entry,
        granted,
        hostPluginSettingsChangesEvents: true,
      });
      t.after(() => host.runner.dispose());
      await expectCode(host.runner.watchHostPluginSettingsChanges(enabled), code);
      assert.equal(host.acquireCount(), 0);
    }
    for (const scope of [
      { kind: "session", workspaceKey: "workspace-1", sessionId: "session-1" },
      { kind: "resource", workspaceKey: "workspace-1", resourceRef: "resource-1" },
      { kind: "app" },
      { kind: "workspace" },
    ] as const) {
      const host = createTestHost({
        contribution,
        scope,
        granted: [read],
        hostPluginSettingsChangesEvents: true,
      });
      t.after(() => host.runner.dispose());
      await expectCode(
        host.runner.watchHostPluginSettingsChanges(enabled),
        "plugin_runner_capability_not_granted",
      );
      assert.equal(host.acquireCount(), 0);
    }
    const host = createTestHost({
      contribution,
      granted: [read],
      hostPluginSettingsChangesEvents: true,
    });
    t.after(() => host.runner.dispose());
    // 目录已发布该事件；撤回路由的用例须显式关闭交付，不把旧目录状态当成前提。
    assert.equal(await host.runner.watchHostPluginSettingsChanges({eventSupported: () => false}), undefined);
    await expectCode(
      host.runner.subscribe(eventId, () => undefined),
      "plugin_runner_undeclared_subscription",
    );
    assert.equal(host.acquireCount(), 0);
    const published = await host.runner.watchHostPluginSettingsChanges();
    assert.ok(published, "the default catalog route still requires and accepts a negotiated producer");
    published.release();
  });

  it("gives older peers no lease even if they advertise all existing event channels", async (t) => {
    const host = createTestHost({
      contribution,
      granted: [read],
      hostSettingsEvents: true,
      hostWorkspaceChangesEvents: true,
      sessionHistoryEvents: true,
      options,
    });
    t.after(() => host.runner.dispose());
    assert.equal(await host.runner.watchHostPluginSettingsChanges(enabled), undefined);
    await waitFor(() => host.frames().includes("shutdown:"));
    assert.equal(
      host.frames().some((line) => line.startsWith(framePrefix)),
      false,
    );
  });

  it("coalesces revisions and isolates ACKs even when the two channels use the same sequence", async (t) => {
    const host = createTestHost({
      contribution,
      granted: [read, "workspace.git.read"],
      hostPluginSettingsChangesEvents: true,
      hostWorkspaceChangesEvents: true,
      preamble: "let received, workspace;",
      onHostPluginSettingsChangesEvent: logPrivate,
      onHostWorkspaceChangesEvent: 'workspace = frame; log("workspace:" + frame.payload.revision);',
      onCall: `
        if (frame.input === "wrong") {
          send({ type: "hostWorkspaceChangesEventAck", version: 1, id: received.id, sequence: received.sequence });
          send({ type: "hostPluginSettingsChangesEventAck", version: 1, id: workspace.id, sequence: workspace.sequence });
          send({ type: "hostPluginSettingsChangesEventAck", version: 1, id: received.id, sequence: received.sequence + 1 });
        } else {
          ${ackPrivate}
        }
        ${result}
      `,
    });
    t.after(() => host.runner.dispose());
    const workspace = await host.runner.watchHostWorkspaceChanges("workspace.git.read");
    const lease = await host.runner.watchHostPluginSettingsChanges(enabled);
    assert.ok(workspace && lease);
    assert.equal(lease.eventId, eventId);
    await expectCode(
      host.runner.watchHostPluginSettingsChanges(enabled),
      "plugin_runner_limits_exceeded",
    );
    assert.equal(workspace.offer({ revision: 1 }), true);
    assert.equal(workspace.offer({ revision: 2 }), true);
    assert.equal(lease.offer({ revision: 1 }), true);
    assert.equal(lease.offer({ revision: 2 }), true);
    assert.equal(lease.offer({ revision: 3 }), true);
    assert.equal(lease.offer({ revision: 2 }), false);
    const extra = { revision: 4, workspaceKey: "other" };
    assert.equal(lease.offer(extra), false);
    assert.equal(lease.offer({ revision: 0 }), false);
    await host.runner.invoke("sync", "wrong");
    assert.equal(host.runner.stats.lateFrames, 3);
    await host.runner.invoke("sync");
    await waitFor(() => host.frames().includes("private:3"));
    assert.deepEqual(
      host.frames().filter((line) => /^private:|^workspace:/u.test(line)),
      ["workspace:1", "private:1", "private:3"],
    );
    const privateIds = host.frames().filter((line) => line.startsWith(framePrefix));
    assert.equal(new Set(privateIds).size, 1);
    assert.match(privateIds[0], /^hostPluginSettingsChangesEvent:plugin-settings-changes:/u);
    assert.equal(lease.offer({ revision: 4 }), true);
    lease.release();
    assert.equal(lease.closed, true);
    assert.equal(workspace.closed, false);
    await host.runner.invoke("sync");
    assert.equal(host.runner.stats.lateFrames, 4);
    assert.equal(host.frames().includes("private:4"), false);
  });

  it("rechecks the read grant before spawn and after a matching ACK", async (t) => {
    const gate = createGate();
    let denied = false;
    const host = createTestHost({
      beforeAcquireResolve: () => gate.promise,
      contribution,
      granted: [read],
      hostPluginSettingsChangesEvents: true,
      preamble: "let received;",
      onHostPluginSettingsChangesEvent: logPrivate,
      onCall: `${ackPrivate}\n${result}`,
      verify(requirement) {
        if (denied && requirement?.capabilities?.includes(read)) throw new Error("read revoked");
      },
    });
    t.after(() => host.runner.dispose());
    const preSpawn = assert.rejects(
      host.runner.watchHostPluginSettingsChanges(enabled),
      /read revoked/u,
    );
    await waitFor(() => host.acquireCount() === 1);
    denied = true;
    gate.open();
    await preSpawn;
    assert.equal(host.runner.stats.children, 0);
    denied = false;
    const lease = await host.runner.watchHostPluginSettingsChanges(enabled);
    assert.ok(lease);
    assert.equal(lease.offer({ revision: 1 }), true);
    assert.equal(lease.offer({ revision: 2 }), true);
    denied = true;
    await host.runner.invoke("sync");
    assert.equal(lease.closed, true);
    assert.equal(lease.offer({ revision: 3 }), false);
    await waitFor(() => host.frames().includes("shutdown:"));
    assert.deepEqual(
      host.frames().filter((line) => line.startsWith("private:")),
      ["private:1"],
    );
  });

  it("closes synchronously on detach/revoke and drops queued state across runner generations", async (t) => {
    const controller = new AbortController();
    let closed = 0;
    const host = createTestHost({
      contribution,
      granted: [read],
      hostPluginSettingsChangesEvents: true,
      preamble: "let received;",
      onHostPluginSettingsChangesEvent: logPrivate,
      onCall: 'if (frame.input === "exit") process.exit(1); ' + result,
    });
    t.after(() => host.runner.dispose());
    const detached = await host.runner.watchHostPluginSettingsChanges({
      ...enabled,
      signal: controller.signal,
      onClose: () => closed++,
    });
    assert.ok(detached);
    assert.equal(detached.offer({ revision: 1 }), true);
    assert.equal(detached.offer({ revision: 2 }), true);
    controller.abort();
    assert.equal(detached.closed, true);
    assert.equal(detached.offer({ revision: 3 }), false);
    detached.release();
    assert.equal(closed, 1);

    const exited = await host.runner.watchHostPluginSettingsChanges(enabled);
    assert.ok(exited);
    assert.equal(exited.offer({ revision: 3 }), true);
    assert.equal(exited.offer({ revision: 4 }), true);
    await expectCode(host.runner.invoke("sync", "exit"), "plugin_runner_exited");
    assert.equal(exited.closed, true);
    const current = await host.runner.watchHostPluginSettingsChanges(enabled);
    assert.ok(current);
    assert.equal(exited.offer({ revision: 5 }), false);
    await host.runner.invoke("sync");
    assert.deepEqual(
      host.frames().filter((line) => line.startsWith("private:")),
      ["private:1", "private:3"],
    );
    const ids = host.frames().filter((line) => line.startsWith(framePrefix));
    assert.equal(new Set(ids).size, 2);
    const disposal = host.runner.dispose();
    assert.equal(current.closed, true);
    await disposal;
  });

  it("rejects malformed or unnegotiated ACKs as protocol errors", async (t) => {
    for (const advertised of [true, false]) {
      const host = createTestHost({
        contribution,
        granted: [read],
        hostPluginSettingsChangesEvents: advertised,
        onCall: `send({ type: "hostPluginSettingsChangesEventAck", version: 1, id: "plugin-settings-changes:1", sequence: 1${advertised ? ", payload: {}" : ""} });`,
      });
      t.after(() => host.runner.dispose());
      await expectCode(host.runner.invoke("sync"), "plugin_runner_protocol_error");
    }
  });
});
