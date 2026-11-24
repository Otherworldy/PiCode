import { StrictMode, useMemo, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import type { ZCodeNativePluginPageSettingsDelivery } from "@picode/shared";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import type {
  NativePluginPageBinding,
  NativePluginPageFrameSource,
  NativePluginPageHostSettingsEvent,
  NativePluginPageHostSettingsService,
  NativePluginPageRejectionCode,
} from "@/native-plugin-page/contract.js";
import { buildNativePluginPageCopyTextExecutor } from "@/native-plugin-page/components/nativePluginPageCopyTextExecutor.js";
import type { NativePluginPageOpenedHandle } from "@/native-plugin-page/components/nativePluginPageSelectFileExecutor.js";
import { buildNativePluginPageCsp } from "@/native-plugin-page/domain/csp.js";
import { NativePluginPageFrame } from "@/native-plugin-page/index.js";
import { NavigationFixture } from "./navigation-fixture.js";

/**
 * 隔离页面宿主的浏览器/E2E 夹具。
 *
 * 帧 origin 由启动脚本通过查询参数给入（本地第二个 HTTP origin），CSP 用真实实现生成，
 * 与页面服务端的响应头同源。`window.nativePluginPageScenario` 暴露挂载/卸载与收到的回调供断言读取。
 */

interface Scenario {
  /** 每次换实例时真实生成的通道令牌，按序记录。 */
  tokens: string[];
  ready: string[];
  resizes: number[];
  closeReasons: (string | undefined)[];
  rejected: NativePluginPageRejectionCode[];
  /** 设置租约调用与订阅计数：重复 ready / Strict Mode 重跑 effect 不应新增租约。 */
  settingsRequests: { action: string; instanceId: string; sequence?: number }[];
  settingsSubscriptions: number;
  settingsActive: number;
  settingsDelivery(
    instanceId: string,
    delivery: ZCodeNativePluginPageSettingsDelivery,
  ): void;
  settingsClose(instanceId: string): void;
  /** 复制文本：`true` 表示授权复核通过；切换不需要重挂载。 */
  copyTextGranted: boolean;
  /** 宿主端口真实收到的写入；确认条出现前必须为空。 */
  copyTextWrites: string[];
  /** 显示确认条之前与点击写入时的活体授权复核次数（同一请求最多两次）。 */
  copyTextAuthorizations: number;
  /** 换一个安装代次重新挂载（旧通道随卸载失效）。 */
  remount(): void;
  rerender(): void;
}

declare global {
  interface Window {
    nativePluginPageScenario?: Scenario;
  }
}

const params = new URLSearchParams(location.search);
const frameOrigin = params.get("frame") ?? "";
const appOrigin = location.origin;

let generation = 1;
let renderRevision = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const settingsListeners = new Map<
  string,
  Set<(event: NativePluginPageHostSettingsEvent) => void>
>();

const scenario: Scenario = {
  closeReasons: [],
  copyTextAuthorizations: 0,
  copyTextGranted: false,
  copyTextWrites: [],
  ready: [],
  rejected: [],
  remount() {
    generation += 1;
    this.rerender();
  },
  rerender() {
    renderRevision += 1;
    for (const listener of listeners) listener();
  },
  resizes: [],
  settingsActive: 0,
  settingsClose(instanceId) {
    for (const listener of settingsListeners.get(instanceId) ?? []) {
      listener({ status: "closed" });
    }
  },
  settingsDelivery(instanceId, delivery) {
    for (const listener of settingsListeners.get(instanceId) ?? [])
      listener(delivery);
  },
  settingsRequests: [],
  settingsSubscriptions: 0,
  tokens: [],
};
window.nativePluginPageScenario = scenario;

/** 夹具里的宿主设置服务面：只记录调用、不实现授权，交付由场景主动触发。 */
const settingsService: NativePluginPageHostSettingsService = {
  onHostSettings(instanceId) {
    return (listener) => {
      scenario.settingsSubscriptions += 1;
      scenario.settingsActive += 1;
      let listenersForInstance = settingsListeners.get(instanceId);
      if (!listenersForInstance) {
        listenersForInstance = new Set();
        settingsListeners.set(instanceId, listenersForInstance);
      }
      listenersForInstance.add(listener);
      return {
        dispose() {
          scenario.settingsActive -= 1;
          listenersForInstance?.delete(listener);
        },
      };
    };
  },
  requestSettings(target) {
    scenario.settingsRequests.push({ ...target });
    return Promise.resolve();
  },
};

const frameSourceOf = (
  binding: NativePluginPageBinding,
  channelToken: string,
): NativePluginPageFrameSource => ({
  csp: buildNativePluginPageCsp({ appOrigins: [appOrigin], frameOrigin }),
  origin: frameOrigin,
  url: `${frameOrigin}/page/2/${binding.instanceId}/${channelToken}/index.html`,
});

function createBinding(value: number): NativePluginPageBinding {
  return {
    contributionId: "release-board",
    installGeneration: value,
    instanceId: `pg-e2e-${value}`,
    pluginId: "acme.release-tools",
    scopeKey: "/work/acme",
  };
}

function Harness() {
  useSyncExternalStore(subscribe, () => renderRevision);
  const current = generation;
  const binding = useMemo(() => createBinding(current), [current]);
  // 工厂跟随当前绑定：URL 里的实例段与绑定永远一致，且每次挂载生成新令牌。
  const createFrameSource = useMemo(
    () => (channelToken: string) => {
      scenario.tokens.push(channelToken);
      return frameSourceOf(binding, channelToken);
    },
    [binding],
  );
  // 只有第一个实例宣告 `copy-text`：第二个实例用来覆盖「未宣告 → unavailable」的旧页面行为。
  const copyText = useMemo(() => {
    if (current !== 1) return undefined;
    const handle: NativePluginPageOpenedHandle = {
      ...binding,
      entry: "app/index.html",
      generation: binding.installGeneration,
      scopedPlatformIntents: ["copy-text"],
      token: "b".repeat(43),
    };
    return buildNativePluginPageCopyTextExecutor({
      authorize: async () => {
        scenario.copyTextAuthorizations += 1;
        return scenario.copyTextGranted;
      },
      clipboard: {
        // 延迟表示替身：与真实 ClipboardItem 一样先拿到 promise，结算时才把字节交给剪贴板。
        write: async (representations) => {
          const blob = await representations["text/plain"];
          scenario.copyTextWrites.push(await blob.text());
        },
      },
      instance: handle,
    });
  }, [binding, current]);
  return (
    <div style={{ height: 400, width: 640 }}>
      <NativePluginPageFrame
        appOrigin={appOrigin}
        binding={binding}
        copyText={copyText}
        createFrameSource={createFrameSource}
        onClose={(reason) => scenario.closeReasons.push(reason)}
        onReady={(instanceId) => scenario.ready.push(instanceId)}
        onRejected={(code) => scenario.rejected.push(code)}
        onResize={(height) => scenario.resizes.push(height)}
        settingsService={settingsService}
        title="Release board"
      />
    </div>
  );
}

createRoot(document.getElementById("root") ?? document.body).render(
  <StrictMode>
    <ZCodeIntlProvider initialLocale="en-US">
      {params.has("navigation") ? (
        <NavigationFixture frameOrigin={frameOrigin} />
      ) : (
        <Harness />
      )}
    </ZCodeIntlProvider>
  </StrictMode>,
);
