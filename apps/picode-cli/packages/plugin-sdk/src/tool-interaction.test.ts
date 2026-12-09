import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isToolInteractionRequest,
  isToolInteractionAnswer,
  isToolInteractionResult,
  isInteractionDraftImageRef,
  matchesInteractionFields,
  matchesInteractionImages,
  type ToolInteractionRequest,
  type ToolInteractionAnswer,
} from "./tool-interaction.js";
import { parsePluginContributions, PLUGIN_CONTRIBUTION_HOST_READY } from "./contributions/index.js";

const page = {
  id: "form",
  kind: "ui",
  version: 1,
  slot: "session.interaction",
  scope: "session",
  renderer: "page",
  page: { entry: "ui/index.html" },
  capabilities: ["session.toolInteraction.respond"],
};
const binding = { id: "capture", kind: "toolInteraction", version: 1, surfaceId: "form" };
const source = {
  entry: "bin/capture.mjs",
  tool: { name: "evidence", description: "Capture evidence", inputSchema: { type: "object" } },
};
const parse = (...entries: unknown[]) =>
  parsePluginContributions({ raw: { schemaVersion: 1, entries } });
const request = {
  version: 1,
  title: "Evidence",
  fields: [
    {
      id: "patch",
      label: "Evidence",
      accepts: ["choice", "text"],
      multiple: true,
      options: [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
      ],
    },
    { id: "screen", label: "Evidence", accepts: ["image"], required: true },
  ],
} satisfies ToolInteractionRequest;
const image = {
  ref: "ti_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as const,
  mime: "image/png" as const,
  displayName: "screenshot.png",
};
const onlyImage = {
  status: "submitted",
  answers: [{ fieldId: "screen", images: [image] }],
} satisfies ToolInteractionAnswer;
const block = { type: "imageRef", fieldId: "screen", ref: image.ref } as const;
const cancelled = { status: "cancelled" } as const;

describe("toolInteraction v1 manifest", () => {
  it("accepts either source in either order for a supported runtime", () => {
    for (const fields of [source, { registeredTool: "evidence" }]) {
      const out = parse({ ...binding, ...fields }, page);
      assert.deepEqual(out.issues, []);
      assert.equal(out.contributions[0]?.kind, "toolInteraction");
    }
    assert.equal(PLUGIN_CONTRIBUTION_HOST_READY.has("toolInteraction"), true);
  });
  it("reserves write rights for declared answer pages, not a generic GUI action or native view", () => {
    const caps = ["session.toolInteraction.respond", "session.toolInteraction.images"];
    const sourceEntry = { ...binding, ...source };
    assert.deepEqual(parse({ ...page, capabilities: caps }, sourceEntry).issues, []);
    for (const entries of [
      [{ ...page, capabilities: [] }, sourceEntry],
      [page],
      [{ ...page, capabilities: [caps[1]] }, sourceEntry],
      [{ ...page, slot: "session.inline" }, sourceEntry],
      [
        { ...page, capabilities: caps, actions: [{ id: "send", requires: [caps[0]] }] },
        sourceEntry,
      ],
    ]) {
      assert.ok(parse(...entries).issues.some((issue) => issue.severity === "error"));
    }
  });
  it("requires exactly one complete source and a page contribution from this manifest", () => {
    for (const fields of [
      {},
      { entry: source.entry },
      { tool: source.tool },
      { ...source, registeredTool: "evidence" },
      { registeredTool: "evidence", entry: source.entry },
      { ...source, entry: "../capture.mjs" },
      { ...source, surfaceId: "other/form" },
      { registeredTool: "x".repeat(65) },
      { ...source, version: 2 },
    ]) {
      assert.ok(parse(page, { ...binding, ...fields }).issues.length);
    }
    for (const target of [
      [],
      [{ ...page, id: "alias", surfaceId: "form" }],
      [{ ...page, slot: "workspace.sidePane.tab" }],
      [{ ...page, renderer: "native", page: undefined, view: { type: "text", text: "Form" } }],
    ]) {
      const out = parse(...target, { ...binding, ...source });
      assert.ok(out.issues.length);
      assert.ok(!out.contributions.some((c) => c.kind === "toolInteraction"));
    }
  });
});
describe("toolInteraction v1 wire", () => {
  it("supports translated or identical labels, image-only questions and independent answers", () => {
    assert.ok(isToolInteractionRequest(request));
    assert.ok(isToolInteractionAnswer(onlyImage));
    assert.ok(matchesInteractionFields(request, onlyImage));
    assert.ok(matchesInteractionFields(request, cancelled));
    assert.ok(
      matchesInteractionFields(request, {
        status: "submitted",
        answers: [{ fieldId: "patch", selected: ["b", "a"], text: "a, b" }, ...onlyImage.answers],
      }),
    );
    assert.ok(
      matchesInteractionFields(
        { ...request, fields: [request.fields[0]!] },
        { status: "submitted", answers: [] },
      ),
    );
  });
  it("rejects malformed declarations and enforces a UTF-8 budget for all fields including viewData", () => {
    const field = request.fields[1]!;
    for (const fields of [
      [],
      [field, field],
      Array.from({ length: 33 }, (_, i) => ({ ...field, id: `f${i}` })),
      [{ ...field, id: "x".repeat(65) }],
      [{ ...field, id: "a/b" }],
      [{ ...field, accepts: [] }],
      [{ ...field, accepts: ["image", "image"] }],
      [{ ...field, options: [{ id: "x", label: "X" }] }],
      [{ ...field, accepts: ["choice"] }],
      [
        {
          ...field,
          accepts: ["choice"],
          options: [
            { id: "x", label: "A" },
            { id: "x", label: "B" },
          ],
        },
      ],
    ]) {
      assert.equal(isToolInteractionRequest({ ...request, fields }), false);
    }
    for (const viewData of [
      "字".repeat(24_000),
      new Uint8Array(2),
      { n: Infinity },
      { self: undefined },
    ])
      assert.equal(isToolInteractionRequest({ ...request, viewData }), false);
    assert.ok(
      isToolInteractionRequest({ ...request, viewData: { table: [0, false, null, "列"] } }),
    );
    assert.equal(isToolInteractionRequest({ ...request, sessionId: "other" }), false);
  });
  it("requires the declared answers and rejects duplicate fields, images, invalid drafts and choices", () => {
    for (const answers of [
      [],
      [{ fieldId: "screen", text: "not an image" }],
      [{ fieldId: "screen", images: [] }],
      [{ fieldId: "screen", images: [image, image] }],
      [...onlyImage.answers, ...onlyImage.answers],
      [...onlyImage.answers, { fieldId: "patch", selected: ["other"] }],
      [...onlyImage.answers, { fieldId: "other", text: "x" }],
    ]) {
      const answer = { status: "submitted", answers };
      assert.ok(!isToolInteractionAnswer(answer) || !matchesInteractionFields(request, answer));
    }
    assert.ok(isInteractionDraftImageRef("td_" + "0".repeat(32)));
    assert.ok(!isInteractionDraftImageRef(image.ref));
    for (const ref of [
      "td_" + "0".repeat(32),
      "C:/a.png",
      "https://example.invalid/image",
      "zcode-artifact://other",
    ]) {
      assert.ok(
        !isToolInteractionAnswer({
          status: "submitted",
          answers: [{ fieldId: "screen", images: [{ ...image, ref }] }],
        }),
      );
    }
    assert.ok(!isToolInteractionAnswer({ ...cancelled, answers: [] }));
  });
  it("requires exclusive text or ordered blocks; only explicit results must name all confirmed images", () => {
    const text = { type: "result", text: "finished" } as const;
    const result = { type: "result", content: [block, { type: "text", text: "end" }] } as const;
    assert.ok(isToolInteractionResult(text));
    assert.ok(isToolInteractionResult(result));
    assert.ok(matchesInteractionImages(onlyImage, text));
    assert.ok(matchesInteractionImages(onlyImage, result));
    assert.ok(matchesInteractionImages(onlyImage, { type: "result", content: [block] }));
    assert.ok(!isToolInteractionResult({ ...result, text: "ambiguous" }));
    assert.ok(!isToolInteractionResult({ type: "result", content: [] }));
    assert.ok(
      !isToolInteractionResult({ type: "result", content: [{ type: "image", data: "abc" }] }),
    );
    for (const content of [
      [{ type: "text", text: "missing" } as const],
      [block, block],
      [{ ...block, fieldId: "patch" }],
      [{ ...block, ref: "ti_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as const }],
    ]) {
      assert.equal(matchesInteractionImages(onlyImage, { type: "result", content }), false);
    }
  });
});
