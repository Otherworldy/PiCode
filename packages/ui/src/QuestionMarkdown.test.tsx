import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { AskQuestionToolCallBlock } from "./ToolCallBlocks/renderers/ask-question.js";
import type { ToolCallBlockRenderContext } from "./ToolCallBlocks/shared.js";
import { ZCodeIntlProvider } from "./i18n/IntlProvider.js";
vi.mock("./ToolCallBlocks/ToolLayout.js", () => ({
  ToolLayout: ({ renderContent }: { renderContent: () => ReactNode }) => renderContent(),
}));
import { QuestionMarkdown } from "./QuestionMarkdown.js";
import {
  normalizeAskUserQuestionInput,
  getAskUserQuestionAnswerText,
} from "./lib/askUserQuestion.js";

describe("default questionnaire presentation", () => {
  it("renders the same static lists, tables and code without adding interactive or resource elements", () => {
    const content = [
      "**Which?**",
      "",
      "- First",
      "- Second",
      "",
      "| A | B |",
      "|---|---|",
      "| 1 | 2 |",
      "",
      "```html",
      "<button>Example</button>",
      "```",
      "",
      "<button>not an action</button>",
      "![reference](https://example.invalid/screenshot.png)",
      "[workspace](file:///note.txt)",
    ].join("\n");
    const html = renderToStaticMarkup(<QuestionMarkdown>{content}</QuestionMarkdown>);
    for (const tag of ["strong", "ul", "li", "table", "th", "td", "pre", "code"])
      expect(html).toMatch(new RegExp("<" + tag + "[ >]"));
    expect(html).toContain("&lt;button&gt;Example&lt;/button&gt;");
    expect(html).not.toMatch(/<(?:a|button|img|input|iframe|svg|script|link|video|object)[\s>]/i);
    expect(html).not.toMatch(/\s(?:src|href)=/i);
  });
  it("renders stored question details without interpreting a user's answer or option label as Markdown", () => {
    const question = "Compare **approaches**";
    const context = {
      toolCallNode: {
        toolCall: {
          input: {
            questions: [
              {
                question,
                options: [{ label: "**literal**", description: "- Detail", preview: "`example`" }],
              },
            ],
          },
          output: { answers: { [question]: "**user** <button>" } },
          status: "success",
        },
      },
    } as unknown as ToolCallBlockRenderContext;
    const html = renderToStaticMarkup(
      <ZCodeIntlProvider initialLocale="en-US">
        <AskQuestionToolCallBlock {...context} />
      </ZCodeIntlProvider>,
    );
    expect(html).toContain("<strong>approaches</strong>");
    expect(html).toContain("<summary>**literal**</summary>");
    expect(html).toMatch(/<li[^>]*>Detail<\/li>/);
    expect(html).toContain("**user** &lt;button&gt;");
    expect(html).not.toMatch(/<img\b|<button\b/);
  });
  it("retains the original historical answer keys and the selected option's actual preview", () => {
    const question = "Choose **one**",
      label = "**literal**",
      answer = "<image> *user text*";
    const { questions } = normalizeAskUserQuestionInput({
      questions: [
        { question, options: [{ label, description: "- original", preview: "`example`" }] },
      ],
    });
    const field = questions[0]!;
    expect(field.options[0]).toMatchObject({
      label,
      description: "- original",
      preview: "`example`",
    });
    expect(getAskUserQuestionAnswerText(field, { [question]: answer }, "missing")).toBe(answer);
  });
});
