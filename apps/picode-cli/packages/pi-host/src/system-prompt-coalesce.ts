import type { InlineExtension } from "@earendil-works/pi-coding-agent";

export const PICODE_COALESCED_SECTIONS_MARKER = "<!-- picode:coalesced-sections -->";

function sortSectionEntries(sections: Record<string, string | undefined>): Array<[string, string]> {
  return Object.entries(sections)
    .filter((entry): entry is [string, string] =>
      typeof entry[1] === "string" && entry[1].trim().length > 0,
    )
    .sort(([left], [right]) => {
      if (left === right) return 0;
      if (left === "plugin_mode") return -1;
      if (right === "plugin_mode") return 1;
      return left < right ? -1 : 1;
    });
}

function stripCoalescedMarker(prompt: string): string {
  const idx = prompt.indexOf(PICODE_COALESCED_SECTIONS_MARKER);
  if (idx === -1) return prompt;
  return prompt.slice(0, idx).replace(/\n+$/u, "");
}

/**
 * 尾端 System Prompt 合并扩展：
 * 在所有同包 `piExtensions`、内置模式和第三方扩展执行 `before_agent_start` 后运行：
 * - 若没有任何动态命名段落（`sections`），保持 `forceSystemPrompt` 原样（未设时不强制折叠，保留原生增量与前缀缓存）；
 * - 若存在动态段落且上游未设 `forceSystemPrompt`，将整份合并提示词折叠进 `forceSystemPrompt`，保证只发单条头部 system 消息（避免部分 provider 丢弃追加消息）；
 * - 若上游已显式设定 `forceSystemPrompt`，将未包含的动态段落按确定性顺序追加，不重复也不静默丢弃。
 */
export function createSystemPromptCoalesceExtension(): InlineExtension {
  return {
    name: "picode-system-prompt-coalesce",
    hidden: true,
    factory: (pi) => {
      pi.on("before_agent_start", (event) => {
        const options = event.systemPromptOptions;
        if (!options) return;
        const sections = options.sections;
        const dynamicEntries = sections ? sortSectionEntries(sections) : [];

        if (dynamicEntries.length === 0) {
          if (typeof options.forceSystemPrompt === "string") {
            const stripped = stripCoalescedMarker(options.forceSystemPrompt);
            if (stripped !== options.forceSystemPrompt) {
              options.forceSystemPrompt = stripped;
            }
          }
          return;
        }

        if (sections) {
          for (const key of Object.keys(sections)) delete sections[key];
          for (const [key, value] of dynamicEntries) sections[key] = value;
        }

        if (options.forceSystemPrompt === undefined) {
          options.forceSystemPrompt = event.systemPrompt;
          return;
        }

        const baseForced = stripCoalescedMarker(options.forceSystemPrompt);
        const missingBlocks = dynamicEntries
          .map(([name, content]) => `<${name}>\n${content}\n</${name}>`)
          .filter((block) => !baseForced.includes(block));

        options.forceSystemPrompt =
          missingBlocks.length > 0
            ? `${baseForced}\n\n${PICODE_COALESCED_SECTIONS_MARKER}\n\n${missingBlocks.join("\n\n")}`
            : baseForced;
      });
    },
  };
}
