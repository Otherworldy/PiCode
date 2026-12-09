import { randomUUID } from "node:crypto";
import type { NativePluginToolBinding } from "@picode/contracts";
import type { UserInputQuestionPayload } from "@picode/shared/picode-protocol-v4";
import type { ExtensionUiHost } from "./extension-ui-host.js";
import { invokeNativePluginTool } from "./native-plugin-tool-process.js";
import type { HostAskQuestion } from "./types.js";

const AUTHORITY_CHECK_MS = 1_000;
export function nativePluginRevoked(): Error {
  return Object.assign(new Error("plugin_capability_revoked"), {
    code: "plugin_capability_revoked",
  });
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown, limit: number, required = false): boolean {
  return typeof value === "string"
    ? value.length <= limit && (!required || !!value.trim())
    : value === undefined && !required;
}

function isQuestionnaire(questions: unknown): questions is HostAskQuestion[] {
  return (
    Array.isArray(questions) &&
    questions.length >= 1 &&
    questions.length <= 4 &&
    questions.every(
      (question: unknown) =>
        record(question) &&
        text(question.question, 4000, true) &&
        text(question.header, 64) &&
        (question.multiSelect === undefined || typeof question.multiSelect === "boolean") &&
        Array.isArray(question.options) &&
        question.options.length >= 2 &&
        question.options.length <= 4 &&
        question.options.every(
          (option: unknown) =>
            record(option) &&
            text(option.label, 200, true) &&
            text(option.description, 4000) &&
            text(option.preview, 16_000),
        ),
    )
  );
}

export async function runHostNativePluginTool(input: {
  binding: NativePluginToolBinding;
  args: unknown;
  sessionContext?: Parameters<typeof invokeNativePluginTool>[0]["sessionContext"];
  toolCallId?: string;
  ui: Pick<ExtensionUiHost, "wait" | "handle" | "cancel">;
  publish: () => void;
  onAskPublished?: (questions: UserInputQuestionPayload[]) => void;
  status?: (key: string, text: string) => void;
  verify: (binding: NativePluginToolBinding) => boolean;
  verifyInstall?: (binding: NativePluginToolBinding) => Promise<boolean>;
  signal?: AbortSignal;
  invoke?: typeof invokeNativePluginTool;
}): Promise<string> {
  const { kind } = input.binding;
  if(kind==="toolInteraction")throw new Error("A dedicated interaction binding is required");
  const { status } = input;
  const controller = new AbortController();
  const signal = input.signal
    ? AbortSignal.any([input.signal, controller.signal])
    : controller.signal;
  const isAuthorized = () => {
    try {
      return input.verify(input.binding);
    } catch {
      return false;
    }
  };
  const assertAuthorized = () => {
    signal.throwIfAborted();
    if (!isAuthorized()) throw nativePluginRevoked();
  };
  const assertKind = (expected: NativePluginToolBinding["kind"]) => {
    if (kind !== expected) {
      throw Object.assign(new Error(`Native plugin notification requires a ${expected} binding`), {
        code: "plugin_tool_protocol_error",
      });
    }
  };
  assertAuthorized();
  if (input.verifyInstall) {
    const valid = await input.verifyInstall(input.binding);
    assertAuthorized();
    if (!valid) {
      throw Object.assign(new Error("plugin_capability_stale_install"), {
        code: "plugin_capability_stale_install",
      });
    }
  }
  // 授权管理面可能在另一个 app-server 进程；运行期间核对持久化授权，终止旧代次调用。
  const watch = setInterval(() => {
    if (!isAuthorized()) controller.abort(nativePluginRevoked());
  }, AUTHORITY_CHECK_MS);
  watch.unref();
  try {
    const result = await (input.invoke ?? invokeNativePluginTool)({
      entryPath: input.binding.entryPath,
      rootPath: input.binding.rootPath,
      args: input.args,
      ...(input.sessionContext ? { sessionContext: input.sessionContext } : {}),
      kind,
      signal,
      status: status
        ? (key, text) => {
            assertAuthorized();
            assertKind("status");
            status(key, text);
          }
        : undefined,
      ask: async (questions, requestSignal) => {
        assertAuthorized();
        assertKind("ask");
        requestSignal.throwIfAborted();
        if (!isQuestionnaire(questions)) throw new Error("Invalid questions from native plugin");
        const id = randomUUID();
        const pending = input.ui.wait(id);
        const cancel = () => {
          if (input.ui.cancel(id)) input.publish();
        };
        requestSignal.addEventListener("abort", cancel, { once: true });
        try {
          const { pending: interactions } = input.ui.handle({
            id,
            type: "extension_ui_request",
            method: "ask",
            questions,
            ...(input.toolCallId ? { toolCallId: input.toolCallId } : {}),
          });
          const payload = interactions.find((item) => item.interactionId === id)?.payload;
          input.publish();
          // 使用 UI 已发布的规范化题目，保留后续取消或失败的问卷。
          if (payload?.kind === "userInput" && payload.questions?.length) {
            input.onAskPublished?.(payload.questions);
          }
          const response = await pending;
          assertAuthorized();
          requestSignal.throwIfAborted();
          if ("content" in response && response.content) return { answers: response.content };
          if ("confirmed" in response && response.confirmed) return { answers: { answers: {} } };
          if ("value" in response && response.value && questions.length === 1) {
            return { answers: { answer_0: response.value } };
          }
          return { cancelled: true };
        } finally {
          requestSignal.removeEventListener("abort", cancel);
          cancel();
        }
      },
    });
    assertAuthorized();
    return result;
  } finally {
    clearInterval(watch);
  }
}
