/** 插件名去掉 scope 与 `pi-` 前缀后取两位字母，作为行首的字母头像。 */
export function pluginInitialsOf(name: string): string {
  const clean = name.replace(/^@[^/]+\//u, "").replace(/^pi-/u, "");
  return clean.slice(0, 2).toUpperCase() || "PI";
}
