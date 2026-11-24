import { realpath } from "node:fs/promises";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

/**
 * One runner shared by the three native contributions in this ZIP.
 *
 * It only speaks the published runner v1 JSONL protocol. It never writes to the
 * repository or the host: hostRead/result frames are the only output, and the
 * Host keeps ownership of history, projects and shared preferences.
 */

const VERSION = 1;
const HISTORY_ACTION = "read-history";
const PROJECTS_ACTION = "read-projects";
const PREFERENCES_ACTION = "read-preferences";
const READ_CAPABILITY = {
  [HISTORY_ACTION]: "session.read",
  [PROJECTS_ACTION]: "projects.read",
  [PREFERENCES_ACTION]: "app.settings.read",
};

const send = (frame) => process.stdout.write(JSON.stringify({ version: VERSION, ...frame }) + "\n");

function summarizeRead(action, result) {
  const output = result.output;
  if (result.status !== "ok" || output === null || typeof output !== "object") {
    return { action, status: result.status };
  }
  if (action === HISTORY_ACTION) {
    const entries = Array.isArray(output.entries) ? output.entries : [];
    return {
      action,
      count: entries.length,
      kind: output.kind ?? null,
      status: result.status,
      totalEntries: output.totalEntries ?? null,
    };
  }
  if (action === PROJECTS_ACTION) {
    const projects = Array.isArray(output.projects) ? output.projects : [];
    return {
      action,
      count: projects.length,
      revision: output.revision ?? null,
      status: result.status,
      truncated: output.truncated === true,
    };
  }
  return {
    action,
    keys: Object.keys(output.values ?? {}).length,
    revision: output.revision ?? null,
    status: result.status,
  };
}

export async function main() {
  send({ type: "ready", hostSettingsEvents: true });

  /** In-flight actions keyed by the Host frame id. */
  const pending = new Map();

  const lines = createInterface({ input: process.stdin });
  for await (const line of lines) {
    if (line.trim().length === 0) continue;
    let frame;
    try {
      frame = JSON.parse(line);
    } catch {
      send({
        type: "error",
        id: "invalid-frame",
        code: "fixture_invalid_frame",
        message: "Runner received a non-JSON frame",
      });
      continue;
    }

    if (frame.type === "shutdown") {
      lines.close();
      return;
    }

    if (frame.type === "hostSettingsEvent") {
      send({
        type: "hostSettingsEventAck",
        id: frame.id,
        sequence: frame.sequence,
      });
      continue;
    }

    if (frame.type === "hostReadResult") {
      const action = pending.get(frame.id);
      if (!action) continue;
      pending.delete(frame.id);
      send({
        type: "result",
        id: frame.id,
        output: summarizeRead(action, frame),
      });
      continue;
    }

    if (frame.type !== "call") continue;

    if (frame.action === "record") {
      send({
        type: "result",
        id: frame.id,
        output: { recorded: true },
      });
      continue;
    }

    const capability = READ_CAPABILITY[frame.action];
    if (!capability) {
      send({
        type: "error",
        id: frame.id,
        code: "fixture_unknown_action",
        message: "Unknown fixture action",
      });
      continue;
    }
    if (frame.hostRead !== true) {
      send({
        type: "error",
        id: frame.id,
        code: "fixture_host_read_required",
        message: "Host did not authorize the bounded read for this action",
      });
      continue;
    }
    pending.set(frame.id, frame.action);
    send({
      type: "hostRead",
      id: frame.id,
      sequence: 1,
      capability,
      input: frame.action === HISTORY_ACTION ? { kind: "page", limit: 5 } : {},
    });
  }
}

const entry = process.argv[1];
if (
  entry !== undefined &&
  entry.endsWith(".mjs") &&
  (await realpath(entry)) === (await realpath(fileURLToPath(import.meta.url)))
) {
  await main();
}
