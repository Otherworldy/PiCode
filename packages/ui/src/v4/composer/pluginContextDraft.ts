import type { V4ComposerDraft } from "./composerDraftStore.js";
export type SubmittedPluginContextDraft = { text: string; revision: number };
/** Only a positive receipt settles the submitted revision, even after navigation or A→B→A edits. */
export function settleSubmittedPluginContexts(
  current: V4ComposerDraft,
  receipts: readonly string[],
  sent?: SubmittedPluginContextDraft,
): V4ComposerDraft {
  const selected = current.pluginContexts;
  if (!selected?.some((c) => receipts.includes(c.receipt))) return current;
  const rest = selected.filter((c) => !receipts.includes(c.receipt));
  const same = sent && current.text === sent.text && (current.textRevision ?? 0) === sent.revision;
  return {
    ...current,
    ...(same
      ? {
          text: "",
          textRevision: sent.revision + 1,
          editorStateJson: undefined,
          mention: undefined,
        }
      : {}),
    pluginContexts: rest.length ? rest : undefined,
  };
}
