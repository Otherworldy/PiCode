import { describe, expect, it } from "vitest";
import {
  formatDeliveredConversationSelectionsBlock,
  parseDeliveredConversationSelections,
} from "./conversation-selection-delivery.js";

describe("delivered conversation selections", () => {
  it("round-trips visible content and text-only selections", () => {
    const block = formatDeliveredConversationSelectionsBlock([
      { text: "first paragraph" },
      { text: "second paragraph\nwith two lines" },
    ]);
    const text = `please explain this\n\n${block}`;
    const parsed = parseDeliveredConversationSelections(text);
    expect(parsed.status).toBe("delivered");
    if (parsed.status !== "delivered") return;
    expect(parsed.visibleContent).toBe("please explain this");
    expect(parsed.selections).toEqual([
      { text: "first paragraph" },
      { text: "second paragraph\nwith two lines" },
    ]);
  });

  it("keeps file selections distinguishable from conversation text", () => {
    const block = formatDeliveredConversationSelectionsBlock([
      { path: "src/index.ts", text: "export const x = 1;" },
      { text: "plain body" },
    ]);
    const parsed = parseDeliveredConversationSelections(block);
    expect(parsed.status).toBe("delivered");
    if (parsed.status !== "delivered") return;
    expect(parsed.selections).toEqual([
      { path: "src/index.ts", text: "export const x = 1;" },
      { text: "plain body" },
    ]);
    // 块就是整段正文时，可见正文为空，不残留块头。
    expect(parsed.visibleContent).toBe("");
  });

  it("reports absence instead of guessing when no block is present", () => {
    expect(parseDeliveredConversationSelections("just a question")).toEqual({
      status: "absent",
      visibleContent: "just a question",
    });
    // 块必须收尾：正文中间的块不是交付事实。
    const inline = `# userselect:\n\`\`\`userselect\n[{"text":"a"}]\n\`\`\`\ntail`;
    expect(parseDeliveredConversationSelections(inline)).toEqual({
      status: "absent",
      visibleContent: inline,
    });
  });

  it("treats an unreadable block as no delivery at all", () => {
    for (const body of ["not json", '"a string"', '{"text":"object"}']) {
      const text = `question\n\n# userselect:\n\`\`\`userselect\n${body}\n\`\`\``;
      const parsed = parseDeliveredConversationSelections(text);
      expect(parsed.status).toBe("absent");
      expect(parsed.visibleContent).toBe(text);
    }
  });

  it("drops only the malformed items, keeping the rest in order", () => {
    const text = [
      "question",
      "",
      "# userselect:",
      "```userselect",
      JSON.stringify([
        { text: "kept" },
        { text: 42 },
        { path: "   ", text: "blank path" },
        { text: "unknown key", rowId: 3 },
        ["nested"],
        { text: "also kept" },
      ]),
      "```",
    ].join("\n");
    const parsed = parseDeliveredConversationSelections(text);
    expect(parsed.status).toBe("delivered");
    if (parsed.status !== "delivered") return;
    expect(parsed.selections).toEqual([{ text: "kept" }, { text: "also kept" }]);
    expect(parsed.visibleContent).toBe("question");
  });

  it("never emits a path field for conversation text", () => {
    const block = formatDeliveredConversationSelectionsBlock([{ text: "no file here" }]);
    expect(block).toContain('[{"text":"no file here"}]');
  });
});
