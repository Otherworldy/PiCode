import {
  buildNativePluginPageCsp,
  createNativePluginPageAssetBridge,
  createNativePluginPageChannel,
  createNativePluginPageHostSettingsBridge,
  normalizeNativePluginPageAssetPath,
  resolveNativePluginPageFrameSource,
  type NativePluginPageAsset,
  type NativePluginPageBinding,
  type NativePluginPageChannel,
  type NativePluginPageFrameSource,
  type NativePluginPageGuiJobUpdatedFrame,
  type NativePluginPageGuiQueryApiMessage,
  type NativePluginPageGuiWorkspaceInvalidatedFrame,
  type NativePluginPageHostSettingsEvent,
  type NativePluginPageHostSettingsService,
  type NativePluginPageMessageEvent,
} from "./index.js";

/** 一个会话级插件页面实例的最小完整示例：绑定、隔离帧来源、通道与有界资源。 */
export const exampleNativePluginPageBinding: NativePluginPageBinding = {
  contributionId: "release-board",
  installGeneration: 3,
  instanceId: "pg-7f1c2d9e4b6a4c8f9d0e",
  pluginId: "acme.release-tools",
  scopeKey: "/work/acme",
};

const frameOrigin = "http://127.0.0.1:7311";
const appOrigin = "http://127.0.0.1:7310";

export function exampleNativePluginPageFrameSource(
  channelToken: string,
): NativePluginPageFrameSource {
  return {
    csp: buildNativePluginPageCsp({ appOrigins: [appOrigin], frameOrigin }),
    origin: frameOrigin,
    url: `${frameOrigin}/page/${exampleNativePluginPageBinding.installGeneration}/${exampleNativePluginPageBinding.instanceId}/${channelToken}/index.html`,
  };
}

export const exampleNativePluginPageFrame = resolveNativePluginPageFrameSource({
  appOrigin,
  source: exampleNativePluginPageFrameSource("a".repeat(43)),
});

export const exampleNativePluginPageChannel = createNativePluginPageChannel({
  binding: exampleNativePluginPageBinding,
  token: "b".repeat(43),
});

/**
 * 页面侧必须回显的信封字段；页面脚本把令牌从自己的 URL 里读出来，不额外传输。
 * `origin` 固定为不透明值：sandbox 只给 `allow-scripts`，浏览器不会报出交付 origin。
 */
export const exampleNativePluginPageReadyEvent: NativePluginPageMessageEvent = {
  data: {
    channel: exampleNativePluginPageChannel.token,
    instanceId: exampleNativePluginPageBinding.instanceId,
    protocol: "picode-native-plugin-page",
    type: "ready",
    version: 1,
  },
  origin: "null",
  source: {},
};

/** 宿主注入的资源端口示例：真实实现按安装代次与作用域读受管副本。 */
export const exampleNativePluginPageAssetBridge = createNativePluginPageAssetBridge({
  binding: exampleNativePluginPageBinding,
  port: {
    async readAsset(request): Promise<NativePluginPageAsset | null> {
      if (request.path !== "assets/page.css") return null;
      return {
        bytes: new TextEncoder().encode("body{margin:0}"),
        contentType: request.contentType,
        path: request.path,
      };
    },
  },
});

export const exampleNativePluginPageAssetPath =
  normalizeNativePluginPageAssetPath("assets/page.css");

const exampleNativePluginPageHostSettingsToken = "c".repeat(43);
const exampleNativePluginPageHostSettingsSource = {};

/**
 * 新能力的协商示例：首个 ready 只接受精确 `hostSettingsEvents: true`，缺省即旧页面。
 * 事件载荷仍是设置区块、隔离页与 runner 共用的公开投影。
 */
export const exampleNativePluginPageHostSettingsReadyEvent: NativePluginPageMessageEvent = {
  data: {
    channel: exampleNativePluginPageHostSettingsToken,
    hostSettingsEvents: true,
    instanceId: exampleNativePluginPageBinding.instanceId,
    protocol: "picode-native-plugin-page",
    type: "ready",
    version: 1,
  },
  origin: "null",
  source: exampleNativePluginPageHostSettingsSource,
};

const exampleNativePluginPageHostSettingsChannel = createNativePluginPageChannel({
  binding: exampleNativePluginPageBinding,
  token: exampleNativePluginPageHostSettingsToken,
});

exampleNativePluginPageHostSettingsChannel.accept({
  event: exampleNativePluginPageHostSettingsReadyEvent,
  expectedSource: exampleNativePluginPageHostSettingsSource,
});

const preparedHostSettingsEvent =
  exampleNativePluginPageHostSettingsChannel.prepareHostSettingsEvent({
    payload: {
      changed: ["appearance.theme"],
      contractVersion: 1,
      revision: 1,
      values: {
        "appearance.locale": "system",
        "appearance.theme": "zai-dark",
        "notifications.task.enabled": true,
        "notifications.task.soundEnabled": true,
      },
    },
    sequence: 1,
  });

if (!preparedHostSettingsEvent) {
  throw new Error("example host settings event must be prepared after negotiation");
}

/**
 * 只有调用方已持有当前 `app.settings.read` 绑定并在发送前再次复核时才可发送；
 * 本示例只展示信封形状，不执行发送。
 */
export const exampleNativePluginPageHostSettingsEvent = preparedHostSettingsEvent;

/** 页面回执只带既有信封与序号，不携带偏好值或任何额外身份声明。 */
export const exampleNativePluginPageHostSettingsEventAck: NativePluginPageMessageEvent = {
  data: {
    channel: exampleNativePluginPageHostSettingsToken,
    instanceId: exampleNativePluginPageBinding.instanceId,
    protocol: "picode-native-plugin-page",
    sequence: 1,
    type: "hostSettingsEventAck",
    version: 1,
  },
  origin: "null",
  source: exampleNativePluginPageHostSettingsSource,
};

/**
 * 宿主设置服务面示例：Renderer 先订阅再申请租约，交付回调里只同步调用 `port.postMessage`。
 * 真实服务由窗口 Host 提供；两个方法都缺失时不建立租约，页面展示行为不变。
 */
export const exampleNativePluginPageHostSettingsService: NativePluginPageHostSettingsService = {
  onHostSettings: () => () => ({ dispose() {} }),
  requestSettings: async () => {},
};

export const exampleNativePluginPageHostSettingsDelivery: NativePluginPageHostSettingsEvent = {
  payload: {
    changed: ["appearance.theme"],
    contractVersion: 1,
    revision: 1,
    values: {
      "appearance.locale": "system",
      "appearance.theme": "zai-dark",
      "notifications.task.enabled": true,
      "notifications.task.soundEnabled": true,
    },
  },
  sequence: 1,
  status: "delivery",
};

/**
 * 调用方把首个有效 ready 的 `event.ports[0]` 交给桥；重复或迟到端口由桥关闭。
 * 关闭、换代、卸载与传输错误都走同一个幂等 `dispose`。
 */
export function exampleNativePluginPageHostSettingsBridge(
  channel: NativePluginPageChannel,
): ReturnType<typeof createNativePluginPageHostSettingsBridge> {
  return createNativePluginPageHostSettingsBridge({
    channel,
    instanceId: exampleNativePluginPageBinding.instanceId,
    service: exampleNativePluginPageHostSettingsService,
  });
}

export const exampleNativePluginPageApiQuery: NativePluginPageGuiQueryApiMessage = {
  protocol: "picode-native-plugin-page",
  version: 1,
  channel: exampleNativePluginPageHostSettingsToken,
  instanceId: exampleNativePluginPageBinding.instanceId,
  type: "guiQueryApi",
  requestId: "query-1",
  query: { kind: "capability", id: "platform.copy-text", versions: [1] },
};

export const exampleNativePluginPageGuiWorkspaceInvalidatedFrame: NativePluginPageGuiWorkspaceInvalidatedFrame =
  {
    channel: exampleNativePluginPageHostSettingsToken,
    instanceId: exampleNativePluginPageBinding.instanceId,
    protocol: "picode-native-plugin-page",
    revision: 1,
    type: "guiWorkspaceInvalidated",
    version: 1,
  };

export const exampleNativePluginPageGuiJobUpdatedFrame: NativePluginPageGuiJobUpdatedFrame = {
  channel: exampleNativePluginPageHostSettingsToken,
  instanceId: exampleNativePluginPageBinding.instanceId,
  job: {
    jobId: "job:1",
    method: "consolidatePreview",
    pluginId: exampleNativePluginPageBinding.pluginId,
    status: "running",
    updatedAt: 1,
  },
  protocol: "picode-native-plugin-page",
  type: "guiJobUpdated",
  version: 1,
};

export const exampleFileLocator={kind:"file",path:"docs/review.md"} as const;
