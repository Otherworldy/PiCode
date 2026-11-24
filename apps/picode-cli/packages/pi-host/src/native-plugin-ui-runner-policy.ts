import type { PluginUiActionDeclaration } from "@picode/contracts";
import {
  pluginRunnerError,
  type NativePluginUiRunnerBinding,
  type NativePluginUiRunnerError,
  type NativePluginUiRunnerIssue,
} from "./native-plugin-ui-runner-types.js";

/**
 * runner 的纯校验：清单声明、已授予能力、输入与超时预算。
 *
 * 这些判定全部在产生任何子进程 I/O 之前完成，只读宿主装配时签发的绑定快照，
 * 不看插件请求里的任何自报字段（插件也拿不到身份字段）。失败同时返回结构化诊断与错误：
 * 调用方负责记录诊断并抛出错误，判定本身没有副作用。
 */

export interface NativePluginUiRunnerRejection {
  ok: false;
  issue: NativePluginUiRunnerIssue;
  error: NativePluginUiRunnerError;
}

export type NativePluginUiRunnerActionGate =
  | { action: PluginUiActionDeclaration; ok: true }
  | NativePluginUiRunnerRejection;

export type NativePluginUiRunnerGate = { ok: true } | NativePluginUiRunnerRejection;

function reject(issue: NativePluginUiRunnerIssue, message: string): NativePluginUiRunnerRejection {
  return { error: pluginRunnerError(issue.code, message), issue, ok: false };
}

function entryMissing(): NativePluginUiRunnerRejection {
  return reject(
    {
      category: "declaration",
      code: "plugin_runner_entry_missing",
      message: "Contribution declares no runner entry",
      retryable: false,
    },
    "Native plugin UI contribution declares no runner entry",
  );
}

/** 动作必须由该绑定对应的 `kind: "ui"` 条目显式声明。 */
export function checkAction(
  binding: NativePluginUiRunnerBinding,
  actionId: string,
): NativePluginUiRunnerActionGate {
  if (!binding.contribution.runner) return entryMissing();
  const action = binding.contribution.actions.find((candidate) => candidate.id === actionId);
  if (action) return { action, ok: true };
  return reject(
    {
      actionId,
      category: "declaration",
      code: "plugin_runner_undeclared_action",
      message: "Action is not declared by this contribution",
      retryable: false,
    },
    `Native plugin UI action is not declared: ${actionId}`,
  );
}

/** 动作声明的能力必须同时出现在贡献声明与该绑定的已授予集合里。 */
export function checkCapabilities(
  binding: NativePluginUiRunnerBinding,
  action: PluginUiActionDeclaration,
): NativePluginUiRunnerGate {
  for (const capabilityId of action.requires) {
    if (
      binding.contribution.capabilities.includes(capabilityId) &&
      binding.grantedCapabilities.includes(capabilityId)
    ) {
      continue;
    }
    return reject(
      {
        actionId: action.id,
        capabilityId,
        category: "declaration",
        code: "plugin_runner_capability_not_granted",
        message: "Action requires a capability this binding does not cover",
        retryable: false,
      },
      `Native plugin UI action requires an ungranted capability: ${capabilityId}`,
    );
  }
  return { ok: true };
}

/** 订阅只认该条目声明的 `subscriptions`，事件 ID 不能由页面或子进程追加。 */
export function checkSubscription(
  binding: NativePluginUiRunnerBinding,
  eventId: string,
): NativePluginUiRunnerGate {
  if (!binding.contribution.runner) return entryMissing();
  if (binding.contribution.subscriptions.includes(eventId)) return { ok: true };
  return reject(
    {
      category: "declaration",
      code: "plugin_runner_undeclared_subscription",
      eventId,
      message: "Subscription is not declared by this contribution",
      retryable: false,
    },
    `Native plugin UI subscription is not declared: ${eventId}`,
  );
}

export type NativePluginUiRunnerInputGate =
  | { ok: true; present: boolean }
  | NativePluginUiRunnerRejection;

/** 动作输入必须有界且可 JSON 序列化；`undefined` 表示不带输入。 */
export function checkInput(input: unknown, maxInputBytes: number): NativePluginUiRunnerInputGate {
  if (input === undefined) return { ok: true, present: false };
  let json: string | undefined;
  try {
    json = JSON.stringify(input);
  } catch {
    return reject(
      {
        category: "limits",
        code: "plugin_runner_invalid_input",
        message: "Action input is not JSON-serializable",
        retryable: false,
      },
      "Native plugin UI action input must be JSON-serializable",
    );
  }
  if (json === undefined) return { ok: true, present: false };
  if (Buffer.byteLength(json) > maxInputBytes) {
    return reject(
      {
        category: "limits",
        code: "plugin_runner_invalid_input",
        message: `Action input exceeds ${maxInputBytes} bytes`,
        retryable: false,
      },
      `Native plugin UI action input exceeds ${maxInputBytes} bytes`,
    );
  }
  return { ok: true, present: true };
}

export type NativePluginUiRunnerTimeoutGate =
  | { ok: true; timeoutMs: number }
  | NativePluginUiRunnerRejection;

export function resolveTimeout(
  value: number | undefined,
  fallback: number,
): NativePluginUiRunnerTimeoutGate {
  const timeoutMs = value ?? fallback;
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) return { ok: true, timeoutMs };
  return reject(
    {
      category: "limits",
      code: "plugin_runner_invalid_input",
      message: "timeoutMs must be a finite positive number",
      retryable: false,
    },
    "timeoutMs must be a finite positive number",
  );
}
