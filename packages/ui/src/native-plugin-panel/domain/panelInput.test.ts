import type { ZCodeNativePluginPanelResult, ZCodeNativePluginPanelTarget } from "@picode/shared";
import { describe, expect, it } from "vitest";
import type { NativePluginUiNode } from "@/native-plugin-ui/index.js";
import {
  collectNativePluginPanelInputRoutes,
  NATIVE_PLUGIN_PANEL_INPUT_CODES,
  resolveNativePluginPanelInputRoute,
  submitNativePluginPanelInput,
} from "./panelInput.js";
import {
  NATIVE_PLUGIN_PANEL_STALE_INVOKE,
  type NativePluginPanelRunnerInstance,
  type NativePluginPanelRunnerPort,
} from "./panelRunner.js";

const openTarget: ZCodeNativePluginPanelTarget = {
  sessionId: "session-a",
  operation: { contributionId: "panel", kind: "open", pluginId: "sample" },
  workspacePath: "/work/panel",
};

const view: NativePluginUiNode = {
  items: [
    { text: "Deployment panel", type: "text" },
    {
      action: "summarize",
      submits: "session-input",
      text: "Summarize this session",
      title: "Summarize",
      type: "button",
    },
    {
      fields: [{ id: "question", title: "Question" }],
      submitAction: "ask",
      submits: "session-input",
      textField: "question",
      type: "form",
    },
    { action: "refresh", title: "Refresh", type: "button" },
  ],
  type: "list",
};

const routes = collectNativePluginPanelInputRoutes(view);
const allowedActionIds = new Set(["summarize", "ask", "refresh"]);

function createPort(
  handler: (target: ZCodeNativePluginPanelTarget) => Promise<ZCodeNativePluginPanelResult>,
): { calls: ZCodeNativePluginPanelTarget[]; port: NativePluginPanelRunnerPort } {
  const calls: ZCodeNativePluginPanelTarget[] = [];
  return {
    calls,
    port: {
      zcodeAgentService: {
        requestNativePluginSessionPanel: (target) => {
          calls.push(target);
          return handler(target);
        },
      },
    },
  };
}

function createInstance(port: NativePluginPanelRunnerPort): NativePluginPanelRunnerInstance {
  return { instanceId: "instance-1", port, target: openTarget };
}

/** 宿主的回执带本次命令的 ID；只有对得上的回执才能交付。 */
function replyWith(
  outcome: "error" | "ok" | "rejected",
  code?: string,
): (target: ZCodeNativePluginPanelTarget) => Promise<ZCodeNativePluginPanelResult> {
  return (target) =>
    Promise.resolve({
      ...(code === undefined ? {} : { code }),
      commandId: target.operation.kind === "invoke" ? target.operation.commandId : "command",
      outcome,
      status: "invoked",
    });
}

function submit(
  overrides: Partial<Parameters<typeof submitNativePluginPanelInput>[0]> = {},
): ReturnType<typeof submitNativePluginPanelInput> {
  return submitNativePluginPanelInput({
    actionId: "summarize",
    allowedActionIds,
    instance: createInstance(createPort(replyWith("ok")).port),
    isCurrent: () => true,
    routes,
    ...overrides,
  });
}

describe("会话面板的输入路由声明", () => {
  it("只把声明为 session-input 的按钮与表单收成输入路由", () => {
    expect([...routes.keys()]).toEqual(["summarize", "ask"]);
    expect(routes.get("summarize")).toEqual({ kind: "declared", text: "Summarize this session" });
    expect(routes.get("ask")).toEqual({ fieldId: "question", kind: "field" });
    // 未声明输入路由的动作照旧走 runner，不能被当成输入。
    expect(
      resolveNativePluginPanelInputRoute({ actionId: "refresh", allowedActionIds, routes }),
    ).toBeUndefined();
  });

  it("未在本次快照授权的动作即使声明了输入也不提交", () => {
    // 撤权或实例换代后 `enabledActionIds` 会少掉该动作：这里不能只信声明。
    expect(
      resolveNativePluginPanelInputRoute({
        actionId: "ask",
        allowedActionIds: new Set(["refresh"]),
        routes,
      }),
    ).toBeUndefined();
  });

  it("同一动作被多处引用时以第一次声明为准", () => {
    const duplicated = collectNativePluginPanelInputRoutes({
      items: [
        { action: "ask", submits: "session-input", text: "first", title: "One", type: "button" },
        { action: "ask", submits: "session-input", text: "second", title: "Two", type: "button" },
      ],
      type: "list",
    });
    expect(duplicated.get("ask")).toEqual({ kind: "declared", text: "first" });
  });
});

describe("会话面板的会话输入提交", () => {
  it("声明为会话输入的动作只发起一次实例调用，不构造命令", async () => {
    const { calls, port } = createPort(replyWith("ok"));
    const result = await submit({
      input: { question: "  这版改了什么？" },
      instance: createInstance(port),
      routes: collectNativePluginPanelInputRoutes(view),
    });
    expect(result).toEqual({ retryable: false, status: "ok" });
    expect(calls).toHaveLength(1);
    const operation = calls[0]?.operation;
    // 客户端只转发手势：实例、动作与取值由 Host 换成该会话的一条输入。
    expect(operation).toMatchObject({
      actionId: "summarize",
      instanceId: "instance-1",
      input: { question: "  这版改了什么？" },
      kind: "invoke",
    });
    expect(calls[0]?.sessionId).toBe("session-a");
  });

  it("未声明输入路由的动作交回 runner 路径", async () => {
    const { calls, port } = createPort(replyWith("ok"));
    expect(await submit({ actionId: "refresh", instance: createInstance(port) })).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it("句柄已失效时不发请求，按输入稳定码结束", async () => {
    const { calls } = createPort(replyWith("ok"));
    expect(await submit({ instance: null })).toEqual({
      code: NATIVE_PLUGIN_PANEL_INPUT_CODES.detached,
      retryable: false,
      status: "rejected",
    });
    expect(calls).toHaveLength(0);
    const detached = createInstantPort();
    expect(
      await submit({ instance: createInstance(detached.port), isCurrent: () => false }),
    ).toEqual(NATIVE_PLUGIN_PANEL_STALE_INVOKE);
    expect(detached.calls).toHaveLength(1);
  });

  it("Host 的稳定码原样交付，不重试", async () => {
    expect(
      await submit({
        instance: createInstance(
          createPort(replyWith("rejected", "native_panel_input_invalid")).port,
        ),
      }),
    ).toEqual({ code: "native_panel_input_invalid", retryable: false, status: "rejected" });
    expect(
      await submit({
        instance: createInstance(
          createPort(replyWith("rejected", "native_panel_input_confirmation_required")).port,
        ),
      }),
    ).toEqual({
      code: "native_panel_input_confirmation_required",
      retryable: false,
      status: "rejected",
    });
    expect(
      await submit({
        instance: createInstance(createPort(replyWith("error", "native_panel_input_failed")).port),
      }),
    ).toEqual({ code: "native_panel_input_failed", retryable: false, status: "error" });
  });

  it("端口失败只交付稳定码", async () => {
    const failing = createPort(() => Promise.reject(new Error("socket closed")));
    expect(await submit({ instance: createInstance(failing.port) })).toEqual({
      code: "native_panel_invoke_failed",
      retryable: false,
      status: "error",
    });
    expect(failing.calls).toHaveLength(1);
  });
});

/** 只用于确认「句柄失效」那条路径确实发出了一次调用。 */
function createInstantPort(): {
  calls: ZCodeNativePluginPanelTarget[];
  port: NativePluginPanelRunnerPort;
} {
  return createPort(replyWith("ok"));
}
