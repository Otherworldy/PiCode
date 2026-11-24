import type { V4ComposerDraft } from "./composerDraftStore.js";
import {
  buildPromptWithCodeComments,
  parsePromptCodeComments,
  type CodeCommentComposerAttachment,
} from "@/lib/codeCommentContext.js";
import { stripGenUiModelContext } from "@picode/shared/gen-ui";
import {
  buildPromptWithConversationSelections,
  parsePromptConversationSelections,
  type ConversationSelectionDisplayReference,
} from "@/lib/conversationSelectionReference.js";
import {
  buildPromptWithWebElementContexts,
  parsePromptWebElementContexts,
  type WebElementContextComposerAttachment,
} from "@/lib/webElementContext.js";
import {
  buildPromptWithPptxElementReferences,
  parsePromptPptxElementReferences,
  type PptxElementReference,
} from "@/lib/pptxElementReference.js";
import {
  buildPromptWithPluginUiContexts,
  parsePromptPluginUiContexts,
  type PluginUiModelContext,
} from "@/plugin-ui/index.js";

interface ComposerPromptContexts {
  codeComments: readonly CodeCommentComposerAttachment[];
  conversationSelections: readonly ConversationSelectionDisplayReference[];
  webElements: readonly WebElementContextComposerAttachment[];
  pptxElements: readonly PptxElementReference[];
  /** 插件 UI 经 ui/update-model-context 附加；缺省视为空。 */
  pluginUiContexts?: readonly PluginUiModelContext[];
}

export function countComposerPromptContexts(contexts: {
  codeComments: readonly unknown[];
  conversationSelections: readonly unknown[];
  webElements: readonly unknown[];
  pptxElements: readonly unknown[];
  pluginUiContexts?: readonly unknown[];
}) {
  return (
    contexts.codeComments.length +
    contexts.conversationSelections.length +
    contexts.webElements.length +
    contexts.pptxElements.length +
    (contexts.pluginUiContexts?.length ?? 0)
  );
}

/**
 * 五类 context parser 都只识别 prompt 尾块，因此序列化顺序和解析顺序必须严格相反。
 * Host 只从正文尾部读取用户交付的选区，混合上下文时选区必须最后序列化。
 */
export function serializeComposerPromptContexts(
  text: string,
  contexts: ComposerPromptContexts,
): string {
  const withCodeComments = buildPromptWithCodeComments(text, contexts.codeComments);
  const withWebElements = buildPromptWithWebElementContexts(withCodeComments, contexts.webElements);
  const withPptx = buildPromptWithPptxElementReferences(withWebElements, contexts.pptxElements);
  const withPlugin = buildPromptWithPluginUiContexts(withPptx, contexts.pluginUiContexts ?? []);
  return buildPromptWithConversationSelections(withPlugin, contexts.conversationSelections);
}

type ParsedComposerPromptContexts = {
  visibleContent: string;
  codeComments: CodeCommentComposerAttachment[];
  conversationSelections: readonly ConversationSelectionDisplayReference[];
  webElements: WebElementContextComposerAttachment[];
  pptxElements: PptxElementReference[];
  pluginUiContexts: PluginUiModelContext[];
};

function parseComposerPromptGroup(
  content: string,
  workspace: { workspacePath: string; workspaceIdentity?: string },
): ParsedComposerPromptContexts {
  const tailSelection = parsePromptConversationSelections(stripGenUiModelContext(content));
  const plugin = parsePromptPluginUiContexts(tailSelection.visibleContent);
  const pptx = parsePromptPptxElementReferences(plugin.visibleContent);
  const web = parsePromptWebElementContexts(pptx.visibleContent, workspace);
  const code = parsePromptCodeComments(web.visibleContent, workspace);
  // 历史消息把选区放在其他上下文之前，剥离其他尾块后再尝试读取旧选区位置。
  const selections =
    tailSelection.references.length > 0
      ? { visibleContent: code.visibleContent, references: tailSelection.references }
      : parsePromptConversationSelections(code.visibleContent);
  return {
    visibleContent: selections.visibleContent,
    codeComments: code.codeCommentAttachments,
    conversationSelections: selections.references,
    webElements: web.webElementContexts,
    pptxElements: pptx.pptxElementReferences,
    pluginUiContexts: plugin.pluginUiContexts,
  };
}

export function parseComposerPromptContexts(
  content: string,
  workspace: { workspacePath: string; workspaceIdentity?: string },
): ParsedComposerPromptContexts {
  const pending = [content];
  const groups: ParsedComposerPromptContexts[] = [];
  while (pending.length > 0) {
    const part = pending.pop()!;
    // 原解析器从第一个标题读到末尾；必须先按长度隔开组，不能直接循环它们。
    const boundary = [...part.matchAll(/\n\n<!-- picode:composer-context-length=(\d+) -->/gu)].find(
      (match) => match.index + match[0].length + Number(match[1]) === part.length,
    );
    if (boundary) {
      pending.push(part.slice(boundary.index + boundary[0].length), part.slice(0, boundary.index));
    } else {
      groups.push(parseComposerPromptGroup(part, workspace));
    }
  }
  if (groups.length === 1) return groups[0]!;
  // 标记出现在普通正文或上下文原文中时，不能把真实正文当成隐藏组丢弃。
  if (
    groups
      .slice(1)
      .some((group) => group.visibleContent.trim() || countComposerPromptContexts(group) === 0)
  ) {
    return parseComposerPromptGroup(content, workspace);
  }
  return {
    visibleContent: groups[0]!.visibleContent,
    codeComments: groups.flatMap((group, index) =>
      group.codeComments.map((context) => ({ ...context, id: `${context.id}:group-${index}` })),
    ),
    conversationSelections: groups.flatMap((group) => group.conversationSelections),
    webElements: groups.flatMap((group, index) =>
      group.webElements.map((context) => ({ ...context, id: `${context.id}:group-${index}` })),
    ),
    pptxElements: groups.flatMap((group) => group.pptxElements),
    pluginUiContexts: groups.flatMap((group, index) =>
      group.pluginUiContexts.map((context) => ({ ...context, id: `${context.id}:group-${index}` })),
    ),
  };
}

/** 可见目标与隐藏上下文在 Composer 提交边界分开冻结。 */
export function buildComposerGoalInput(
  text: string,
  contexts: ComposerPromptContexts,
  restored?: V4ComposerDraft["restoredGoalInput"],
) {
  const goalObjective = text.trim();
  // 撤回时上下文只剩序列化展示引用，重建会丢失来源身份；尾块原样保留且只附加一次。
  const parsed = restored
    ? parseComposerPromptContexts(restored.initialInputText, { workspacePath: "" })
    : undefined;
  const restoredVisible = parsed?.visibleContent ?? "";
  const suffix = restored ? restored.initialInputText.slice(restoredVisible.length) : "";
  // 独立的首发正文不是 objective 的副本，编辑目标不能顺带改写这部分原始输入。
  const inputBody =
    restored && restoredVisible.trim() !== restored.objective ? restoredVisible : goalObjective;
  const addedCount = countComposerPromptContexts(contexts);
  const boundary =
    addedCount > 0 && suffix ? `\n\n<!-- picode:composer-context-length=${suffix.length} -->` : "";
  return {
    goalObjective,
    initialInputText:
      restored && addedCount === 0 && goalObjective === restored.objective
        ? restored.initialInputText
        : serializeComposerPromptContexts(inputBody, contexts) + boundary + suffix,
    contextAttachmentCount: addedCount + (parsed ? countComposerPromptContexts(parsed) : 0),
  };
}
