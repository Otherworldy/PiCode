import { createInterface } from "node:readline";
const send = (frame) => process.stdout.write(JSON.stringify({ version: 1, ...frame }) + "\n");
send({ type: "ready" });
for await (const line of createInterface({ input: process.stdin })) {
  const f = JSON.parse(line);
  if (f.type === "shutdown") break;
  if (f.type !== "call") continue;
  const p = f.input?.params ?? {};
  let output;
  if (f.action === "searchReferences")
    output = {
      items: "ticket t-42".includes(
        String(p.query ?? "")
          .trim()
          .toLowerCase(),
      )
        ? [{ id: "T-42", label: "Ticket 42", description: "Acceptance criteria" }]
        : [],
    };
  if (f.action === "previewReference" && p.id === "T-42")
    output = {
      id: "T-42",
      label: "Ticket 42",
      version: "v2",
      content: "Use the approved drawing.",
    };
  send({ type: "result", id: f.id, output });
}
