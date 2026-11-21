export const PICODE_PLUGIN_MANIFEST_PATH = ".picode-plugin/plugin.json";
export const ZCODE_PLUGIN_MANIFEST_PATH = ".zcode-plugin/plugin.json";
export const PLUGIN_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/;

/** 按优先级查找：旧格式只在 PiCode 清单缺席时使用。 */
export const PLUGIN_MANIFEST_PATHS = [
  PICODE_PLUGIN_MANIFEST_PATH,
  ZCODE_PLUGIN_MANIFEST_PATH,
  ".claude-plugin/plugin.json",
  ".codex-plugin/plugin.json",
] as const;
