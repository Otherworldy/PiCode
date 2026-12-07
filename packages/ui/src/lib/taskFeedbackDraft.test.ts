import { describe, expect, it } from "vitest";
import { buildTaskFeedbackDescription } from "./taskFeedbackDraft.js";

describe("buildTaskFeedbackDescription session paths", () => {
  const formatMessage = (id: string, values?: Record<string, string>) =>
    `${id}${values ? `:${Object.values(values).join("|")}` : ""}`;

  it("includes the Pi session JSONL path when available and keeps the log path separate", () => {
    const description = buildTaskFeedbackDescription({
      taskTitle: "Task",
      workspacePath: "D:/work",
      taskSessionPath: "C:/Users/test/.pi/agent/sessions/work/session.jsonl",
      taskLogPath: "C:/Users/test/.PiCode/logs/agent.jsonl",
      formatMessage,
    });

    expect(description).toContain("feedback.submit.template.section.taskSessionPath:C:[USER_PATH]");
    expect(description).toContain("feedback.submit.template.section.taskLogPath:C:[USER_PATH]");
  });

  it("omits the session path when Host cannot resolve a Pi JSONL file", () => {
    const description = buildTaskFeedbackDescription({
      taskTitle: "Task",
      workspacePath: "D:/work",
      taskSessionPath: null,
      taskLogPath: "C:/Users/test/.PiCode/logs/agent.jsonl",
      formatMessage,
    });

    expect(description).not.toContain("feedback.submit.template.section.taskSessionPath");
    expect(description).toContain("feedback.submit.template.section.taskLogPath");
  });
});
