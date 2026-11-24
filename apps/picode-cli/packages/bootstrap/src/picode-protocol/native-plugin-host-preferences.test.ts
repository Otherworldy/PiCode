/**
 * 私有 stdio 宿主偏好读取适配器（4.2）：参数严格空、显式超时、信号透传、不重试、
 * 响应严格校验，「不可用」不向插件泄露原因。
 *
 * 运行（仓库根目录）：
 * `pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-host-preferences.test.ts`
 */
import assert from "node:assert/strict";
import test from "node:test";
import { zcodeProtocolMethods, type PluginHostPreferencesSnapshot } from "@picode/shared";
import type { ZCodeProtocolAgentServerContext } from "./server-types.js";
import {
  NATIVE_PLUGIN_HOST_PREFERENCES_TIMEOUT_MS,
  createNativePluginHostPreferencesReader,
} from "./native-plugin-host-preferences.js";

const SNAPSHOT: PluginHostPreferencesSnapshot = {
  contractVersion: 1,
  revision: 4,
  values: {
    "appearance.locale": "system",
    "appearance.theme": "dark",
    "notifications.task.enabled": true,
    "notifications.task.soundEnabled": false,
  },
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

test("reads the committed snapshot with strictly empty params and an explicit timeout", async () => {
  const { calls, client } = createFakeClient(() => ({ status: "available", snapshot: SNAPSHOT }));
  const reader = createNativePluginHostPreferencesReader(client);
  const controller = new AbortController();

  assert.deepEqual(await reader(controller.signal), SNAPSHOT);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.method, zcodeProtocolMethods.nativePluginRequestHostPreferences);
  assert.equal(calls[0]?.method, "nativePlugin/requestHostPreferences");
  // 严格空参数：不带身份、附件、工作区或初始化标记，也没有第二条可写入口。
  assert.deepEqual(calls[0]?.params, {});
  assert.deepEqual(Object.keys(calls[0]?.params as Record<string, unknown>), []);
  // 显式超时与调用方的取消信号都交给传输层，适配器自己不再计时。
  assert.equal(calls[0]?.options?.timeoutMs, NATIVE_PLUGIN_HOST_PREFERENCES_TIMEOUT_MS);
  assert.ok(
    Number.isSafeInteger(NATIVE_PLUGIN_HOST_PREFERENCES_TIMEOUT_MS) &&
      NATIVE_PLUGIN_HOST_PREFERENCES_TIMEOUT_MS > 0,
  );
  assert.equal(calls[0]?.options?.signal, controller.signal);
});

test("rejects without a retry when the Host answers unavailable", async () => {
  const { calls, client } = createFakeClient(() => ({ status: "unavailable" }));
  const reader = createNativePluginHostPreferencesReader(client);

  await assert.rejects(reader(new AbortController().signal), (error: unknown) => {
    // 固定文案：未初始化、未接入、远程 Agent 与请求失败对插件都是同一件事。
    assert.equal((error as Error).message, "Host shared preferences are unavailable");
    assert.equal((error as { cause?: unknown }).cause, undefined);
    return true;
  });
  assert.equal(calls.length, 1);
});

test("rejects responses outside the public snapshot contract", async () => {
  const invalid: unknown[] = [
    // 内部字段与设备解析结果都不在公开载荷里。
    { status: "available", snapshot: { ...SNAPSHOT, initialized: true } },
    { status: "available", snapshot: SNAPSHOT, hostPreferencesVersion: 1 },
    { status: "available", snapshot: { ...SNAPSHOT, contractVersion: 2 } },
    { status: "available", snapshot: { ...SNAPSHOT, revision: -1 } },
    { status: "available", snapshot: { contractVersion: 1, revision: 1 } },
    {
      status: "available",
      snapshot: {
        ...SNAPSHOT,
        values: { ...SNAPSHOT.values, "appearance.theme": "neon" },
      },
    },
    { status: "unavailable", snapshot: SNAPSHOT },
    { status: "pending" },
    null,
  ];

  for (const response of invalid) {
    const { calls, client } = createFakeClient(() => response);
    const reader = createNativePluginHostPreferencesReader(client);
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
    throw new Error("Client request cancelled: nativePlugin/requestHostPreferences");
  });
  const reader = createNativePluginHostPreferencesReader(client);

  await assert.rejects(reader(controller.signal), /cancelled/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.options?.signal, controller.signal);
  assert.equal(controller.signal.aborted, true);
});

test("does not retry after a request timeout", async () => {
  const { calls, client } = createFakeClient(() => {
    throw new Error("Client request timed out: nativePlugin/requestHostPreferences");
  });
  const reader = createNativePluginHostPreferencesReader(client);

  await assert.rejects(reader(new AbortController().signal), /timed out/);
  // 超时即放弃：重试会把「等一次」变成隐含的重放。
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.options?.timeoutMs, NATIVE_PLUGIN_HOST_PREFERENCES_TIMEOUT_MS);
});
