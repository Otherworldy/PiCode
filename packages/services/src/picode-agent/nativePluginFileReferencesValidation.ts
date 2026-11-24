/**
 * 受管文件引用的输入校验与归一（OpenSpec task 4.6 Host 半段）。
 *
 * 只有纯函数，没有状态：作用域/实例身份的形状判定、展示名归一与上限解析。
 * 引用所有者（`nativePluginFileReferences.ts`）是唯一调用方，语义与拆分前逐字一致。
 */
import {
  PLUGIN_SCOPED_PLATFORM_DISPLAY_NAME_MAX_CHARS,
  type PluginScopedPlatformClientKind,
} from "@picode/shared";
import {
  PLUGIN_FILE_REFERENCE_LIMITS,
  PLUGIN_FILE_REFERENCE_SURFACES,
  type PluginFileReferenceInstance,
  type PluginFileReferenceLimits,
  type PluginFileReferenceScope,
} from "./nativePluginFileReferencesContract.js";

const CLIENT_KINDS: readonly PluginScopedPlatformClientKind[] = ["desktop", "mobile", "web"];

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function isValidScope(scope: PluginFileReferenceScope): boolean {
  return (
    isNonEmptyString(scope.hostId) &&
    isNonEmptyString(scope.attachmentId) &&
    Number.isSafeInteger(scope.connectionGeneration) &&
    scope.connectionGeneration > 0 &&
    CLIENT_KINDS.includes(scope.clientKind) &&
    isNonEmptyString(scope.workspaceKey)
  );
}

export function sameScope(
  left: PluginFileReferenceScope,
  right: PluginFileReferenceScope,
): boolean {
  return (
    left.hostId === right.hostId &&
    left.attachmentId === right.attachmentId &&
    left.connectionGeneration === right.connectionGeneration &&
    left.clientKind === right.clientKind &&
    left.workspaceKey === right.workspaceKey
  );
}

/** 实例身份只由 CLI 在签发时解析；打开时只能比对，不接受客户端自报的绑定与代次。 */
export function isValidInstance(instance: PluginFileReferenceInstance): boolean {
  return (
    isNonEmptyString(instance.pluginId) &&
    isNonEmptyString(instance.instanceId) &&
    PLUGIN_FILE_REFERENCE_SURFACES.includes(instance.surface) &&
    isNonEmptyString(instance.bindingId) &&
    Number.isSafeInteger(instance.bindingGeneration) &&
    instance.bindingGeneration > 0
  );
}

/** 逐字符去掉控制字符：展示名里的换行/制表符不能伪装成别的形状。 */
function stripControlCharacters(value: string): string {
  let result = "";
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) continue;
    result += character;
  }
  return result;
}

/** 展示名只用于文案：取 basename、去控制字符、截断；空名回落固定文案。 */
export function normalizeDisplayName(value: unknown): string {
  const raw = typeof value === "string" ? value : "";
  const basename = raw.split(/[\\/]/u).at(-1) ?? "";
  const cleaned = stripControlCharacters(basename)
    .trim()
    .slice(0, PLUGIN_SCOPED_PLATFORM_DISPLAY_NAME_MAX_CHARS);
  return cleaned.length > 0 ? cleaned : "selected-file";
}

export function resolveLimits(
  overrides?: Partial<PluginFileReferenceLimits>,
): PluginFileReferenceLimits {
  const limits: PluginFileReferenceLimits = { ...PLUGIN_FILE_REFERENCE_LIMITS, ...overrides };
  for (const value of Object.values(limits)) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new Error("Plugin file reference limits must be positive safe integers");
    }
  }
  return limits;
}
