import type { ZCodeConfigOption, ZCodeProvider } from "@picode/shared";
import type { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { getConfigOptionEntryLabel } from "@/chat-input-toolbar/display.js";

type ThoughtLevelEntry = NonNullable<ZCodeConfigOption["options"]>[number];

const THOUGHT_LEVELS = [
  [
    "chat.toolbar.thoughtLevel.value.off",
    "关闭",
    "off",
    "disabled",
    "false",
    "no",
    "none",
    "nothink",
    "no-think",
    "no_think",
  ],
  ["chat.toolbar.thoughtLevel.value.on", "开启", "on", "enable", "enabled", "true"],
  ["chat.toolbar.thoughtLevel.value.minimal", "极低", "minimal"],
  ["chat.toolbar.thoughtLevel.value.low", "低", "low"],
  ["chat.toolbar.thoughtLevel.value.medium", "中", "medium"],
  ["chat.toolbar.thoughtLevel.value.high", "高", "high"],
  ["chat.toolbar.thoughtLevel.value.xhigh", "极高", "xhigh", "extra-high", "extra_high"],
  ["chat.toolbar.thoughtLevel.value.max", "最高", "max"],
  ["chat.toolbar.thoughtLevel.value.ultra", "极致", "ultra"],
] as const;

const levelByValue = new Map<string, { rank: number; labelId?: string; englishName?: string }>();
for (const [rank, [labelId, chineseValue, ...values]] of THOUGHT_LEVELS.entries()) {
  // 有些渠道直接返回中文原值；只给聊天控件提供英文显示名，不改用于提交的值。
  levelByValue.set(chineseValue, { rank, englishName: values[0] });
  for (const value of values) levelByValue.set(value, { rank, labelId });
}

function knownThoughtLevel(value: string) {
  return levelByValue.get(value.trim().toLowerCase());
}

export function getComposerThoughtLevelName(value: string): string {
  return knownThoughtLevel(value)?.englishName ?? value;
}

export function thoughtLevelLabelId(value: string): string | undefined {
  return knownThoughtLevel(value)?.labelId;
}

export function isNoThoughtLevel(entry: ThoughtLevelEntry): boolean {
  return thoughtLevelLabelId(entry.value) === "chat.toolbar.thoughtLevel.value.off";
}

export function sortComposerThoughtLevels(
  entries: readonly ThoughtLevelEntry[],
): ThoughtLevelEntry[] {
  // 渠道声明顺序不一定代表强度（如 max 在 xhigh 前）。只重排可识别的槽位，不猜自定义值的强弱。
  const ranked = entries.map((entry) => ({
    entry,
    rank: knownThoughtLevel(entry.value)?.rank ?? -1,
  }));
  const known = ranked.filter(({ rank }) => rank >= 0).sort((a, b) => a.rank - b.rank);
  let next = 0;
  return ranked.map(({ entry, rank }) => (rank < 0 ? entry : known[next++]!.entry));
}

export function getNextThoughtLevelValue(
  option: Pick<ZCodeConfigOption, "type" | "currentValue" | "options">,
): string | null {
  if (option.type !== "select" || !option.options || option.options.length < 2) {
    return null;
  }

  // 循环使用调用方显示的同一份候选，返回渠道原值而不是档位索引。
  const entries = option.options;
  const currentValue = String(option.currentValue);
  const currentIndex = entries.findIndex((candidate) => candidate.value === currentValue);
  const nextIndex = currentIndex === -1 ? 0 : (currentIndex + 1) % entries.length;

  return entries[nextIndex]?.value ?? null;
}

export function getThoughtLevelLabel(
  intl: ReturnType<typeof useZCodeIntl>["intl"],
  provider: ZCodeProvider | undefined,
  option: ZCodeConfigOption,
  entry: ThoughtLevelEntry,
): string {
  const labelId = thoughtLevelLabelId(entry.value);
  if (labelId) {
    return intl.formatMessage({ id: labelId });
  }

  return getConfigOptionEntryLabel(intl, provider, option, entry);
}
