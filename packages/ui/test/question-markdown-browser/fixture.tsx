import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ElicitationDialog } from "../../src/ElicitationDialog.js";
import { ZCodeIntlProvider } from "../../src/i18n/IntlProvider.js";
import type { ZCodeElicitationRequest } from "@picode/shared";

const question = "Compare **strategies**\n\n- First\n- Second";
const request: ZCodeElicitationRequest = {
  type: "elicitation_request",
  requestId: "ask",
  traceId: "trace",
  taskId: "task",
  message: question,
  options: [],
  questions: [
    {
      question,
      header: "**Scope**",
      options: [
        {
          value: "original-value",
          label: "**literal**",
          description:
            "Example:\n\n```js\nconst rendered = true;\n```\n\n![external](https://example.invalid/disabled.png)",
          preview: "| Choice | Cost |\n| --- | --- |\n| " + "wide".repeat(70) + " | 2 |",
        },
        { value: "other-value", label: "Alternative" },
      ],
    },
    {
      question: "What else?",
      header: "Notes",
      options: [
        { value: "one", label: "One" },
        { value: "two", label: "Two" },
      ],
    },
  ],
};
function Fixture() {
  const [result, setResult] = useState<unknown>();
  return result ? (
    <output data-testid="submitted">{JSON.stringify(result)}</output>
  ) : (
    <ElicitationDialog
      request={request}
      onRespond={(_id, action, content) => setResult({ action, content })}
    />
  );
}
createRoot(document.getElementById("root")!).render(
  <ZCodeIntlProvider initialLocale="en-US">
    <Fixture />
  </ZCodeIntlProvider>,
);
