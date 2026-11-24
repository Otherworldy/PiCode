/**
 * 安装提交后的即时结算（task 4.1 收尾切片）验收：全部经用户入口 `plugins/installLocal`、
 * `plugins/uninstall` 与 `nativePlugin/page` 驱动，使用真实安装记录、真实授权库存、真实页面实例
 * 与真实 `.mjs` 子进程。
 *
 * 覆盖：
 * - 预览（`review: "preview"`）、失败提交与「插件未安装」的卸载都没有可结算的提交：区块实例、
 *   子进程与它持有的宿主设置租约保持存活，后续动作继续正常执行；
 * - 成功提交（同内容重装同样写入新安装代次）与成功卸载：当前 Host 在回执返回前关闭旧作用域，
 *   子进程已经退出（脚本在 `shutdown` 帧里落一行关闭记录），旧实例的后续动作被拒绝；
 * - 库存提交后即使配置读取失败，也在错误回执前关闭已经失效的旧作用域；
 * - 提交后的新一代安装重新授权后仍可打开并执行：清理只关旧租约，不把插件变成不可用。
 *
 * 运行（仓库根目录）：
 * `pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-install-revalidation.test.ts`
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { getDefaultConfigPath } from "@picode/adapters/config";
import { listInstalledPluginRecords } from "@picode/adapters/plugins";
import { zcodeProtocolMethods } from "@picode/shared";
import { ZCodeProtocolAgentServer } from "./server.js";

const PLUGIN_NAME = "install-revalidation";
const CONTRIBUTION_ID = "settings-block";
const SETTINGS_SECTION_VIEW = "settings.section.view";
const SETTINGS_SECTION_RUN = "settings.section.run";
const APP_SETTINGS_READ = "app.settings.read";
const CLOSE_LOG = "runner-close.log";

/**
 * 子进程收到 `shutdown`（或 stdin 结束）时落一行关闭记录。宿主等子进程真正退出之后才返回回执，
 * 因此「回执返回时已有几行」就是「哪些作用域在提交边界被结算」。
 */
function runnerScript(closeLog: string): string {
  return `
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const send = (frame) => process.stdout.write(JSON.stringify({ version: 1, ...frame }) + String.fromCharCode(10));
const closeLog = ${JSON.stringify(closeLog)};
const noteClosed = () => appendFileSync(closeLog, "closed" + String.fromCharCode(10));

export async function main() {
  send({ type: "ready", hostSettingsEvents: true });
  for await (const line of createInterface({ input: process.stdin })) {
    const frame = JSON.parse(line);
    if (frame.type === "shutdown") {
      noteClosed();
      return;
    }
    if (frame.type === "call") send({ type: "result", id: frame.id, output: { action: frame.action } });
    if (frame.type === "hostSettingsEvent") {
      send({ type: "hostSettingsEventAck", id: frame.id, sequence: frame.sequence });
    }
  }
  noteClosed();
}

await main();
`;
}

interface Harness {
  call(
    method: string,
    params: Record<string, unknown>,
  ): Promise<
    { error: { code: number; message: string; data?: { code?: string } } } | { result: never }
  >;
  closes(): Promise<number>;
  invoke(instanceId: string, actionId: string): Promise<string>;
  install(): Promise<string>;
  openSection(): Promise<{ status: string; instance?: { instanceId: string } }>;
  root: string;
}

async function withHarness(run: (harness: Harness) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "picode-install-revalidation-"));
  const workspacePath = join(root, "workspace");
  const storage = join(root, "store");
  const pluginStorage = join(storage, "cli", "plugins");
  const sourcePath = join(root, "source");
  const manifestDir = join(sourcePath, ".picode-plugin");
  const home = join(root, "home");
  const closeLog = join(root, CLOSE_LOG);
  const env = {
    HOME: home,
    PI_CODING_AGENT_DIR: join(root, "agent"),
    USERPROFILE: home,
    ZCODE_DESKTOP_HOME_DIR: home,
    ZCODE_STORAGE_DIR: storage,
  };
  const previousEnv = Object.keys(env).map((key) => [key, process.env[key]] as const);
  await Promise.all(
    [workspacePath, pluginStorage, manifestDir, home, env.PI_CODING_AGENT_DIR].map((dir) =>
      mkdir(dir, { recursive: true }),
    ),
  );
  Object.assign(process.env, env);
  await Promise.all([
    writeFile(join(sourcePath, "runner.mjs"), runnerScript(closeLog)),
    writeFile(
      join(manifestDir, "plugin.json"),
      JSON.stringify({
        contributions: {
          entries: [
            {
              actions: [
                {
                  access: "write",
                  gesture: true,
                  id: "ping",
                  requires: [SETTINGS_SECTION_RUN, APP_SETTINGS_READ],
                  title: "Ping",
                },
              ],
              capabilities: [SETTINGS_SECTION_VIEW, SETTINGS_SECTION_RUN, APP_SETTINGS_READ],
              id: CONTRIBUTION_ID,
              kind: "ui",
              renderer: "native",
              runner: "runner.mjs",
              scope: "app",
              slot: "settings.section",
              // 宿主设置事件订阅让子进程在两次动作之间保持存活；工作区私有设置事件
              // `plugin.settings.changed` 是工作区作用域，不能声明在 app 区块上。
              subscriptions: ["app.settings.changed"],
              version: 1,
              view: { action: "ping", title: "Ping", type: "button" },
            },
          ],
          schemaVersion: 1,
        },
        name: PLUGIN_NAME,
        version: "1.0.0",
      }),
    ),
  ]);

  const server = new ZCodeProtocolAgentServer({ cwd: workspacePath, env });
  const pluginId = `${PLUGIN_NAME}@picode-local`;
  let nextId = 1;
  const send = async (method: string, params: Record<string, unknown>) => {
    const response = await server.handleMessage({
      id: nextId++,
      jsonrpc: "2.0",
      method,
      params,
    } as never);
    assert.ok(response);
    return response as never;
  };
  const call = (method: string, params: Record<string, unknown>) =>
    send(method, { ...params, workspace: { workspaceKey: workspacePath, workspacePath } });
  // 页面私有帧的 workspace 是严格形状：只带路径，不带静态插件方法使用的 workspaceKey。
  const page = async (params: Record<string, unknown>) => {
    const response = (await send(zcodeProtocolMethods.nativePluginPage, {
      connectionAttachmentId: "host-port-1",
      connectionGeneration: 1,
      workspace: { workspacePath },
      ...params,
    })) as { result?: unknown; error?: unknown };
    assert.ok(response && "result" in response, JSON.stringify(response));
    return response.result as { sections?: unknown[]; status: string; instance?: { instanceId: string } };
  };

  try {
    const attached = await call(zcodeProtocolMethods.nativePluginAttachment, {
      action: "attach",
      attachmentId: "host-port-1",
      clientKind: "desktop",
      connectionGeneration: 1,
    });
    assert.ok(attached && "result" in attached, JSON.stringify(attached));

    await run({
      call,
      async closes() {
        try {
          const content = await readFile(closeLog, "utf8");
          return content.split("\n").filter((line) => line === "closed").length;
        } catch {
          return 0;
        }
      },
      async install() {
        const installed = (await call(zcodeProtocolMethods.pluginsInstallLocal, {
          path: sourcePath,
          protocolVersion: 2,
        })) as { result: { installedPlugins: Array<{ id: string }> } };
        assert.equal(installed.result.installedPlugins[0]?.id, pluginId);
        return pluginId;
      },
      async invoke(instanceId, actionId) {
        const result = (await page({
          actionId,
          commandId: (nextId++).toString(16).padStart(32, "0"),
          instanceId,
          kind: "invokeSection",
        })) as { outcome?: string };
        return result.outcome ?? (result as { status: string }).status;
      },
      async openSection() {
        // 与设置页一致：先列举（顺带完成当前工作区装配）再打开。`settings.section` 是缺省槽位。
        const listed = await page({ kind: "listSections", pluginId });
        assert.ok(
          (listed.sections as Array<{ contributionId: string }> | undefined)?.some(
            ({ contributionId }) => contributionId === CONTRIBUTION_ID,
          ),
          JSON.stringify(listed),
        );
        return page({ contributionId: CONTRIBUTION_ID, kind: "openSection", pluginId });
      },
      root,
    });
  } finally {
    try {
      await server.shutdown();
    } finally {
      server.disposeProjections();
      for (const [key, value] of previousEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await rm(root, { force: true, recursive: true });
    }
  }
}

/** 按 `plugins/capabilities` 的 v2 状态提交成形授权；重装后需要重新授权。 */
async function grant(harness: Harness, pluginId: string): Promise<void> {
  const state = (await harness.call(zcodeProtocolMethods.pluginsCapabilities, {
    protocolVersion: 2,
  })) as {
    result: {
      plugins: Array<{ installDigest?: string; installIdentity?: string; pluginId: string }>;
    };
  };
  const pluginState = state.result.plugins.find((plugin) => plugin.pluginId === pluginId);
  assert.ok(pluginState?.installDigest && pluginState.installIdentity);
  const granted = await harness.call(zcodeProtocolMethods.pluginsGrantCapabilities, {
    expectedInstallDigest: pluginState.installDigest,
    expectedInstallIdentity: pluginState.installIdentity,
    pluginId,
    protocolVersion: 2,
    uiCapabilities: [
      { id: SETTINGS_SECTION_VIEW, scope: "app", version: 1 },
      { id: SETTINGS_SECTION_RUN, scope: "app", version: 1 },
      { id: APP_SETTINGS_READ, scope: "app", version: 1 },
    ],
  });
  assert.ok(granted && "result" in granted, JSON.stringify(granted));
}

test(
  "successful plugin management commits settle the old section scope before the receipt",
  { timeout: 120_000 },
  async () => {
    await withHarness(async (harness) => {
      const pluginId = await harness.install();
      await grant(harness, pluginId);

      const opened = await harness.openSection();
      assert.equal(opened.status, "openedSection", JSON.stringify(opened));
      const instanceId = opened.instance?.instanceId;
      assert.ok(instanceId);
      // 首次动作真正启动了子进程；区块声明了 `app.settings.changed`，宿主设置租约让它保持存活，
      // 所以此后没有「一次动作一次关闭」的噪声。
      assert.equal(await harness.invoke(instanceId, "ping"), "ok");
      assert.equal(await harness.invoke(instanceId, "ping"), "ok");
      assert.equal(await harness.closes(), 0);

      // 预览没有提交：不结算仍然有效的租约。
      const preview = (await harness.call(zcodeProtocolMethods.pluginsInstallLocal, {
        path: join(harness.root, "source"),
        review: "preview",
      })) as { result: { installedPlugins: unknown[]; reviewedPlugins?: unknown[] } };
      assert.equal(preview.result.installedPlugins.length, 0);
      assert.ok((preview.result.reviewedPlugins?.length ?? 0) > 0);
      assert.equal(await harness.closes(), 0);
      assert.equal(await harness.invoke(instanceId, "ping"), "ok");

      // 失败提交同样没有可结算的提交：诊断如实返回，租约与子进程都不动。
      const failed = (await harness.call(zcodeProtocolMethods.pluginsInstallLocal, {
        path: join(harness.root, "missing-plugin"),
      })) as { result: { diagnostics: Array<{ severity: string }>; installedPlugins: unknown[] } };
      assert.equal(failed.result.installedPlugins.length, 0);
      assert.ok(failed.result.diagnostics.some(({ severity }) => severity === "error"));
      assert.equal(await harness.closes(), 0);
      assert.equal(await harness.invoke(instanceId, "ping"), "ok");

      // 没有安装记录的卸载不是本次提交：别的插件的租约不被牵连。
      const missing = (await harness.call(zcodeProtocolMethods.pluginsUninstall, {
        pluginId: "absent@picode-local",
      })) as { result: { diagnostics: Array<{ code: string }> } };
      assert.equal(missing.result.diagnostics[0]?.code, "plugin_not_installed");
      assert.equal(await harness.closes(), 0);
      assert.equal(await harness.invoke(instanceId, "ping"), "ok");

      // 成功提交（同内容重装也写入新安装代次）：回执返回时旧子进程与其租约已经结算。
      await harness.install();
      assert.equal(await harness.closes(), 1);
      // 旧实例不再接受动作：它的代次已经被结算，而不是等下一次读帧才发现。
      assert.notEqual(await harness.invoke(instanceId, "ping"), "ok");
      assert.equal(await harness.closes(), 1);

      // 新一代安装重新授权后仍可打开并执行：清理只关旧租约，不把插件变成不可用。
      await grant(harness, pluginId);
      const reopened = await harness.openSection();
      assert.equal(reopened.status, "openedSection", JSON.stringify(reopened));
      const fresh = reopened.instance?.instanceId;
      assert.ok(fresh);
      assert.equal(await harness.invoke(fresh, "ping"), "ok");
      assert.equal(await harness.closes(), 1);

      // 成功卸载：同样在回执返回前结算。
      const removed = (await harness.call(zcodeProtocolMethods.pluginsUninstall, {
        pluginId,
      })) as { result: { removedPlugin?: { id: string } } };
      assert.equal(removed.result.removedPlugin?.id, pluginId);
      assert.equal(await harness.closes(), 2);
      assert.notEqual(await harness.invoke(fresh, "ping"), "ok");
    });
  },
);

test(
  "a config I/O failure after reinstall still settles the old section before the error",
  {
    timeout: 120_000,
  },
  async () => {
    await withHarness(async (harness) => {
      const pluginId = await harness.install();
      await grant(harness, pluginId);
      const opened = await harness.openSection();
      const instanceId = opened.instance?.instanceId;
      assert.ok(instanceId);
      assert.equal(await harness.invoke(instanceId, "ping"), "ok");
      assert.equal(await harness.closes(), 0);

      const storageRoot = join(harness.root, "store", "cli", "plugins");
      const generation = () =>
        listInstalledPluginRecords(storageRoot).find(({ id }) => id === pluginId)
          ?.installGeneration;
      const previous = generation();
      assert.ok(previous);

      // 把配置路径替换为目录，稳定触发配置读取失败，安装库存仍可写入。
      const configPath = getDefaultConfigPath();
      const backupPath = `${configPath}.backup`;
      await rename(configPath, backupPath);
      try {
        await mkdir(configPath);
        const response = await harness.call(zcodeProtocolMethods.pluginsInstallLocal, {
          path: join(harness.root, "source"),
        });
        const current = generation();
        assert.ok(current);
        assert.notEqual(current, previous);
        assert.ok("error" in response, JSON.stringify(response));
        assert.equal(response.error.code, -32603);
        assert.equal(response.error.message, `Unable to read config file: ${configPath}`);
        assert.equal(await harness.closes(), 1);
      } finally {
        await rm(configPath, { recursive: true, force: true });
        await rename(backupPath, configPath);
      }
      assert.notEqual(await harness.invoke(instanceId, "ping"), "ok");
    });
  },
);
