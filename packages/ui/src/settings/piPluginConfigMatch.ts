import type { ZCodePiPluginsResult } from "@picode/shared";

export type PiPlugin = ZCodePiPluginsResult["plugins"][number];
export type PiPluginConfig = NonNullable<ZCodePiPluginsResult["configs"]>[number];
export type PiPluginConfigValue = PiPluginConfig["fields"][number]["value"];

export function draftOf(config: PiPluginConfig): Record<string, PiPluginConfigValue> {
  return Object.fromEntries(config.fields.map((field) => [field.key, field.value]));
}

function namesOf(plugin: PiPlugin): Set<string> {
  const keys = new Set<string>();
  const push = (value: string) => {
    const lower = value.trim().toLowerCase();
    if (!lower) return;
    keys.add(lower);
    const bare = lower.replace(/^pi-/u, "");
    keys.add(bare);
    if (bare.endsWith("s")) keys.add(bare.slice(0, -1));
  };
  push(plugin.name);
  push(
    plugin.detail
      .split(/[\\/:@]/u)
      .filter(Boolean)
      .at(-1) ?? "",
  );
  return keys;
}

function editDistance(left: string, right: string): number {
  if (Math.abs(left.length - right.length) > 1) return 2;
  let changes = 0;
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      i += 1;
      j += 1;
      continue;
    }
    changes += 1;
    if (changes > 1) return 2;
    if (left.length > right.length) i += 1;
    else if (right.length > left.length) j += 1;
    else {
      i += 1;
      j += 1;
    }
  }
  return changes + (left.length - i) + (right.length - j);
}

export function configFor(plugin: PiPlugin, configs: PiPluginConfig[]): PiPluginConfig | undefined {
  const keys = namesOf(plugin);
  const exact = configs.filter((config) => {
    const id = config.id.toLowerCase();
    const bare = id.replace(/^pi-/u, "");
    return keys.has(id) || keys.has(bare) || (bare.endsWith("s") && keys.has(bare.slice(0, -1)));
  });
  if (exact.length > 0) {
    return (
      exact.find((config) => config.id.toLowerCase() === plugin.name.toLowerCase()) ?? exact[0]
    );
  }
  const near = configs.filter(
    (config) => editDistance(plugin.name.toLowerCase(), config.id.toLowerCase()) === 1,
  );
  return near.length === 1 ? near[0] : undefined;
}
