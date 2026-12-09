import { commandPayloadSchemas } from "./command.js";
import {
  normalizePluginContextSubmission,
  pluginContextInputText,
} from "./plugin-context-submission.js";

function toWire<T extends { text: string; pluginContextReceipts?: string[] }>(input: T) {
  const { text, pluginContextReceipts, ...rest } = input;
  return { ...rest, text: pluginContextInputText(text, pluginContextReceipts) };
}
// 转发服务也需校验模型/自动化字段，但不能把新格式降成旧 Host 会静默接受的裸字符串。
export function parseForwardedSendText(raw: unknown) {
  return toWire(
    commandPayloadSchemas.sendText.parse(normalizePluginContextSubmission("sendText", raw)),
  );
}
export function parseForwardedCreateSession(raw: unknown) {
  const p = commandPayloadSchemas.createSession.parse(
    normalizePluginContextSubmission("createSession", raw),
  );
  return p.firstInput ? { ...p, firstInput: toWire(p.firstInput) } : p;
}
