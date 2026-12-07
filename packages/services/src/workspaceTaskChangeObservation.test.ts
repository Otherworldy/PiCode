import { describe, expect, it, vi } from "vitest";
import { createWorkspaceChangeObservation } from "./fileWatcher/workspaceChangeObservation.js";
import { createWorkspaceTaskChangeDomainHubs } from "./workspaceTaskChangeBridge.js";

const WORKSPACE_PATH = "/projects/shared";
const ALPHA = "remote:alpha";
const BETA = "remote:beta";
const AUTOMATIONS_CHANGED = "workspace.automations.changed";

describe("workspace task change observation wiring", () => {
  it("isolates automation revisions by identity across local commits, remote delivery and release", async () => {
    const hubs = createWorkspaceTaskChangeDomainHubs();
    const watcher = {
      watch: vi.fn(async () => {
        throw new Error("automation events must not open a file watcher");
      }),
      unwatch: vi.fn(async () => undefined),
      onDynamicChange: vi.fn(),
    };
    const observation = createWorkspaceChangeObservation({
      watcher,
      feeds: () => ({ [AUTOMATIONS_CHANGED]: hubs.automations }),
    });
    try {
      const alpha = await observation.subscribe({
        workspacePath: WORKSPACE_PATH,
        workspaceIdentity: ` ${ALPHA} `,
        instance: {},
        event: AUTOMATIONS_CHANGED,
      });
      const beta = await observation.subscribe({
        workspacePath: WORKSPACE_PATH,
        workspaceIdentity: BETA,
        instance: {},
        event: AUTOMATIONS_CHANGED,
      });
      if (!alpha || !beta) throw new Error("expected both automation subscriptions");
      expect(watcher.watch).not.toHaveBeenCalled();

      hubs.automationSource.emit(ALPHA);
      expect(await alpha.receive(0)).toEqual({ kind: "changed", revision: 1 });
      expect(await beta.receive(0)).toEqual({ kind: "idle" });

      hubs.deliver({ domain: "automations", workspaceKey: BETA });
      expect(await alpha.receive(0)).toEqual({ kind: "idle" });
      expect(await beta.receive(0)).toEqual({ kind: "changed", revision: 1 });

      alpha.release();
      hubs.deliver({ domain: "automations", workspaceKey: ALPHA });
      expect(await alpha.receive(0)).toEqual({ kind: "released" });
      expect(await beta.receive(0)).toEqual({ kind: "idle" });
    } finally {
      observation.dispose();
      hubs.dispose();
    }
  });
});
