import { describe, expect, it } from "vitest";
import {
  buildPromptWithConversationSelections,
  parsePromptConversationSelections,
  type ConversationSelectionReference,
} from "./conversationSelectionReference.js";

/**
 * composer 的选段交付：块语法与上限都来自 `@picode/shared`，这里只验证 UI 侧两种条目
 * （会话正文 / 带路径的文件选段）与旧的内部身份块仍能互相恢复。
 */
function messageSelection(text: string): ConversationSelectionReference {
  return {
    contentType: "assistant",
    id: "reference-1",
    sourceRowId: 3,
    sourceSessionId: "session-1",
    text,
  };
}

describe("conversation selection prompt block", () => {
  it("round-trips visible text and keeps internal identities out of the prompt", () => {
    const prompt = buildPromptWithConversationSelections("explain this", [
      messageSelection("chosen text"),
    ]);
    // 交付块只有正文：会话、行号与内容类型都不发出去。
    expect(prompt).toContain('{"text":"chosen text"}');
    expect(prompt).not.toContain("sourceRowId");
    const parsed = parsePromptConversationSelections(prompt);
    expect(parsed.visibleContent).toBe("explain this");
    expect(parsed.references).toEqual([{ text: "chosen text" }]);
  });

  it("keeps file paths for file selections only", () => {
    const prompt = buildPromptWithConversationSelections("", [
      { path: "src/index.ts", text: "export const x = 1;" },
      { text: "plain body" },
    ]);
    expect(parsePromptConversationSelections(prompt).references).toEqual([
      { path: "src/index.ts", text: "export const x = 1;" },
      { text: "plain body" },
    ]);
  });

  it("leaves a prompt without selections untouched", () => {
    expect(buildPromptWithConversationSelections("only text", [])).toBe("only text");
    expect(parsePromptConversationSelections("only text")).toEqual({
      visibleContent: "only text",
      references: [],
    });
  });

  it("still restores the legacy identity block for history rendering", () => {
    const legacy = {
      contentType: "user",
      id: "reference-2",
      sourceRowId: 7,
      sourceSessionId: "session-1",
      text: "older selection",
    };
    const prompt = `question\n\n# Conversation selections:\n\`\`\`zcode-conversation-selections\n${JSON.stringify([legacy])}\n\`\`\``;
    const parsed = parsePromptConversationSelections(prompt);
    expect(parsed.visibleContent).toBe("question");
    expect(parsed.references).toEqual([legacy]);
  });
});
