import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createSystemPromptCoalesceExtension } from "./system-prompt-coalesce.js";

const piCodingEntry = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"));
const systemPromptMod = (await import(
  pathToFileURL(resolve(dirname(piCodingEntry), "core/system-prompt.js")).href
)) as {
  buildSystemPrompt: (options: Record<string, unknown>) => string;
  normalizeBuildSystemPromptOptions: (options: Record<string, unknown>) => {
    forceSystemPrompt?: string;
    sections: Record<string, string | undefined>;
  };
};

function createTestHarness() {
  const handlers: Array<(event: any) => Promise<unknown> | unknown> = [];
  const fakePi = {
    on(eventName: string, handler: (event: any) => unknown) {
      if (eventName === "before_agent_start") handlers.push(handler);
    },
  } as unknown as ExtensionAPI;

  const coalesce = createSystemPromptCoalesceExtension();
  coalesce.factory(fakePi);
  assert.equal(handlers.length, 1);

  const emitTurn = async (
    earlierHandlers: Array<(event: any) => void>,
    initialForced?: string,
  ) => {
    const options = systemPromptMod.normalizeBuildSystemPromptOptions({
      cwd: "/repo",
      ...(initialForced !== undefined ? { forceSystemPrompt: initialForced } : {}),
    });
    const makeEvent = () => ({
      type: "before_agent_start" as const,
      get systemPrompt() {
        return systemPromptMod.buildSystemPrompt(options);
      },
      systemPromptOptions: options,
    });
    for (const h of earlierHandlers) {
      await h(makeEvent());
    }
    await handlers[0]!(makeEvent());
    return options;
  };

  return { emitTurn };
}

describe("picode-system-prompt-coalesce", () => {
  it("leaves forceSystemPrompt unset when no dynamic plugin sections exist", async () => {
    const { emitTurn } = createTestHarness();
    const options = await emitTurn([]);
    assert.equal(options.forceSystemPrompt, undefined);
    assert.deepEqual(options.sections, {});
  });

  it("coalesces multiple plugin sections in deterministic order and clears when disabled on next turn", async () => {
    const { emitTurn } = createTestHarness();
    let memoryEnabled = true;

    const modeHandler = (event: any) => {
      event.systemPromptOptions.sections.plugin_mode = "Plan mode rules";
    };
    const memoryHandler = (event: any) => {
      if (memoryEnabled) {
        event.systemPromptOptions.sections.workspace_memory = "Remember conventions";
      }
    };
    const thirdHandler = (event: any) => {
      event.systemPromptOptions.sections.alpha_plugin = "Alpha note";
    };

    const turn1 = await emitTurn([memoryHandler, thirdHandler, modeHandler]);
    assert.ok(turn1.forceSystemPrompt);
    const modeIdx = turn1.forceSystemPrompt.indexOf("<plugin_mode>\nPlan mode rules\n</plugin_mode>");
    const alphaIdx = turn1.forceSystemPrompt.indexOf("<alpha_plugin>\nAlpha note\n</alpha_plugin>");
    const memIdx = turn1.forceSystemPrompt.indexOf("<workspace_memory>\nRemember conventions\n</workspace_memory>");
    assert.ok(modeIdx > 0);
    assert.ok(alphaIdx > modeIdx);
    assert.ok(memIdx > alphaIdx);

    // Turn 2: dynamic sections removed -> forceSystemPrompt stays unset
    memoryEnabled = false;
    const turn2 = await emitTurn([memoryHandler]);
    assert.equal(turn2.forceSystemPrompt, undefined);
  });

  it("appends dynamic plugin sections without duplication when an earlier handler sets forceSystemPrompt", async () => {
    const { emitTurn } = createTestHarness();
    const customForcedHandler = (event: any) => {
      event.systemPromptOptions.forceSystemPrompt = "CUSTOM SYSTEM PROMPT";
    };
    const memoryHandler = (event: any) => {
      event.systemPromptOptions.sections.workspace_memory = "Memory entries";
    };

    const opts = await emitTurn([customForcedHandler, memoryHandler]);
    assert.ok(opts.forceSystemPrompt?.startsWith("CUSTOM SYSTEM PROMPT"));
    assert.ok(opts.forceSystemPrompt?.includes("<workspace_memory>\nMemory entries\n</workspace_memory>"));

    // Re-running with already-coalesced prompt does not duplicate the section
    const optsRepeat = await emitTurn([
      (event: any) => {
        event.systemPromptOptions.forceSystemPrompt = opts.forceSystemPrompt;
      },
      memoryHandler,
    ]);
    const matches = optsRepeat.forceSystemPrompt?.match(/<workspace_memory>/g) ?? [];
    assert.equal(matches.length, 1);
  });
});
