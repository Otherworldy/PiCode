import assert from "node:assert/strict";
import test from "node:test";
import { parseDeliveredConversationSelections } from "@picode/shared";
import {
  parseCommandEnvelope,
  queueItemSchema,
  type CommandAck,
  type ConversationSnapshot,
} from "@picode/shared/picode-protocol-v4";
import { buildComposerGoalInput, parseComposerPromptContexts } from "./composerPromptContexts.js";
import { persistV4ComposerDraft, readV4ComposerDraft } from "./composerDraftStore.js";
import { dispatchGoalSubmission } from "./goalModeSubmission.js";
import {
  applyComposerRestoreRequestToComposer,
  resolveQueuedComposerRestore,
  shouldRestoreQueuedComposerFromAck,
  type ComposerRestoreRequest,
} from "./queuedComposerRestore.js";
import { buildSessionOwnedComposerAttachments } from "./sessionOwnedComposerAttachments.js";

function contexts(prefix: string): Parameters<typeof buildComposerGoalInput>[1] {
  return {
    codeComments: [
      {
        id: `${prefix}-code`,
        workspacePath: "/workspace",
        sourceTitle: `${prefix}.ts`,
        selectedText: `${prefix} code`,
        comment: `${prefix} comment`,
        startLine: 1,
        endLine: 1,
      },
    ],
    conversationSelections: [{ text: `${prefix} conversation` }],
    webElements: [
      {
        id: `${prefix}-web`,
        workspacePath: "/workspace",
        pageUrl: `https://example.test/${prefix}`,
        pageTitle: `${prefix} page`,
        tagName: "button",
        text: `${prefix} button`,
        capturedAt: 1,
      },
    ],
    pptxElements: [
      {
        id: `${prefix}-pptx`,
        workspacePath: "/workspace",
        sourcePath: `${prefix}.pptx`,
        sourceTitle: `${prefix} slides`,
        sourceFingerprint: `sha256:${"a".repeat(64)}`,
        slideIndex: 0,
        slidePart: "ppt/slides/slide1.xml",
        nodeId: `${prefix}-shape`,
        nodeName: `${prefix} title`,
        nodeType: "shape",
        bounds: { x: 0, y: 0, width: 1, height: 1 },
        zIndex: 0,
        capturedAt: 1,
        comment: `${prefix} slide comment`,
      },
    ],
    pluginUiContexts: [
      {
        id: `${prefix}-plugin`,
        sessionId: "session",
        pluginId: `${prefix}-plugin`,
        toolCallId: `${prefix}-tool`,
        text: `${prefix} plugin context`,
      },
    ],
  };
}

const emptyContexts = {
  codeComments: [],
  conversationSelections: [],
  webElements: [],
  pptxElements: [],
  pluginUiContexts: [],
};
const workspace = { workspacePath: "/workspace" };

function fixture() {
  const input = buildComposerGoalInput("canonical objective", contexts("old"));
  const item = queueItemSchema.parse({
    kind: "sendGoalCommand",
    sourceCommandId: "old-command",
    queueItemId: "queued-goal",
    clientId: "desktop",
    text: input.goalObjective,
    initialInputText: input.initialInputText,
    attachments: [{ ref: "artifact://ready", fileName: "photo.png", mime: "image/png", bytes: 12 }],
    sharedContextRefs: [{ kind: "shared_context_import", context_id: "shared-1" }],
    mode: "yolo",
    planEnabled: false,
    modelSelection: { providerId: "test", modelId: "model" },
    delivery: { requested: "queue", admitted: "queue" },
    order: { admissionSeq: 1, queuePosition: 0 },
    steer: { state: "notRequested" },
    dispatch: { state: "queued" },
    admittedAt: 1,
  });
  const snapshot = {
    revision: 7,
    queue: { items: [item], autoDrain: false },
  } as ConversationSnapshot;
  const target = resolveQueuedComposerRestore(snapshot, item.queueItemId);
  assert.ok(target);
  const request: ComposerRestoreRequest = {
    ...target,
    requestId: 11,
    sessionId: "session",
    workspaceKey: "remote-workspace",
    attachmentPreviewUrls: ["blob:restored-preview"],
  };
  return { item, snapshot, target, request };
}

function restoreHarness(request: ComposerRestoreRequest) {
  const events: string[] = [];
  let restoredItems: ReturnType<typeof buildSessionOwnedComposerAttachments> = [];
  let content:
    | Parameters<
        NonNullable<
          Parameters<typeof applyComposerRestoreRequestToComposer>[0]["restoreDraftConfig"]
        >
      >[1]
    | undefined;
  const options: Parameters<typeof applyComposerRestoreRequestToComposer>[0] = {
    request,
    appliedRequestId: null,
    currentSessionId: "session",
    currentWorkspaceKey: "remote-workspace",
    hasDraftContent: false,
    inputApi: {
      setText: (text) => {
        events.push(`editor:${text}`);
      },
    },
    restoreSessionOwnedAttachments: (refs, previews) => {
      events.push("attachments");
      restoredItems = buildSessionOwnedComposerAttachments(refs, previews);
      return true;
    },
    updateText: (text) => {
      events.push(`text:${text}`);
    },
    restoreDraftConfig: (config, restoredContent) => {
      events.push("draft");
      assert.deepEqual(config, request.config ?? {});
      content = restoredContent;
    },
    scheduleDraftPersist: () => {
      events.push("persist");
    },
    requestFocus: () => {
      events.push("focus");
    },
  };
  return {
    options,
    events,
    get items() {
      return restoredItems;
    },
    get content() {
      return content;
    },
  };
}

function parsedFacts(text: string) {
  const parsed = parseComposerPromptContexts(text, workspace);
  return {
    visibleContent: parsed.visibleContent,
    code: parsed.codeComments.map((context) => [
      context.sourceTitle,
      context.selectedText,
      context.comment,
    ]),
    conversation: parsed.conversationSelections.map((context) => context.text),
    web: parsed.webElements.map((context) => [context.pageUrl, context.pageTitle, context.text]),
    pptx: parsed.pptxElements.map((context) => [
      context.sourcePath,
      context.nodeId,
      context.comment,
    ]),
    plugin: parsed.pluginUiContexts.map((context) => [
      context.pluginId,
      context.toolCallId,
      context.text,
    ]),
  };
}

test("places the delivered selection after every other composer context", () => {
  const { initialInputText } = buildComposerGoalInput("目标", contexts("mixed"));
  const delivered = parseDeliveredConversationSelections(initialInputText);
  assert.equal(delivered.status, "delivered");
  assert.deepEqual(delivered.selections, [{ text: "mixed conversation" }]);
  const displayed = parsedFacts(initialInputText);
  assert.equal(displayed.visibleContent, "目标");
  assert.deepEqual(displayed.conversation, ["mixed conversation"]);
  assert.deepEqual(displayed.plugin, [["mixed-plugin", "mixed-tool", "mixed plugin context"]]);
});

test("queued Goal withdrawal freezes objective separately from intact first input and shared refs", () => {
  const { item, target, request } = fixture();
  assert.equal(target.baseRevision, 7);
  assert.equal(target.sourceCommandId, "old-command");
  assert.equal(target.inputKind, "sendGoalCommand");
  assert.equal(target.text, "canonical objective");
  assert.deepEqual(target.restoredGoalInput, {
    objective: item.text,
    initialInputText: item.initialInputText,
    sharedContextRefs: item.sharedContextRefs,
  });
  assert.notEqual(target.restoredGoalInput?.sharedContextRefs, item.sharedContextRefs);
  assert.notEqual(target.restoredGoalInput?.sharedContextRefs[0], item.sharedContextRefs?.[0]);
  assert.notEqual(target.attachments[0], item.attachments[0]);
  const h = restoreHarness(request);
  assert.equal(applyComposerRestoreRequestToComposer(h.options), request.requestId);
  assert.deepEqual(h.content, { text: item.text, restoredGoalInput: target.restoredGoalInput });
  assert.deepEqual(h.events, [
    "attachments",
    "editor:canonical objective",
    "text:canonical objective",
    "draft",
    "persist",
    "focus",
  ]);
  assert.equal(h.items.length, 1);
  assert.deepEqual(h.items[0]?.attachmentRef, item.attachments[0]);
  assert.equal(h.items[0]?.referenceOwnership, "session");
  assert.equal(h.items[0]?.uploadStatus, "ready");
  assert.equal(h.items[0]?.adopted, true);
  assert.equal(h.items[0]?.staged, false);
  assert.equal(h.items[0]?.objectUrl, "blob:restored-preview");
  item.text = "changed projection";
  item.attachments[0]!.fileName = "changed.png";
  item.sharedContextRefs![0]!.context_id = "changed-ref";
  assert.equal(target.text, "canonical objective");
  assert.equal(target.attachments[0]?.fileName, "photo.png");
  assert.equal(target.restoredGoalInput?.sharedContextRefs[0]?.context_id, "shared-1");
});

test("repeated selections and new Plugin over old selection keep each payload in its own group", () => {
  const oldContexts = { ...emptyContexts, conversationSelections: [{ text: "old selection" }] };
  const old = buildComposerGoalInput("目标 🐎", oldContexts);
  const restored = {
    objective: old.goalObjective,
    initialInputText: old.initialInputText,
    sharedContextRefs: [],
  };
  const withSelection = buildComposerGoalInput(
    "新目标",
    {
      ...emptyContexts,
      conversationSelections: [{ text: "new selection" }],
    },
    restored,
  );
  const parsedSelections = parseComposerPromptContexts(withSelection.initialInputText, workspace);
  assert.equal(parsedSelections.visibleContent, "新目标");
  assert.deepEqual(
    parsedSelections.conversationSelections.map((ref) => ref.text),
    ["new selection", "old selection"],
  );
  const withPlugin = buildComposerGoalInput(
    "新目标",
    {
      ...emptyContexts,
      pluginUiContexts: contexts("new").pluginUiContexts,
    },
    restored,
  );
  const parsed = parseComposerPromptContexts(withPlugin.initialInputText, workspace);
  assert.equal(parsed.visibleContent, "新目标");
  assert.deepEqual(
    parsed.conversationSelections.map((ref) => ref.text),
    ["old selection"],
  );
  assert.equal(parsed.pluginUiContexts[0]?.text, "new plugin context");
});

test("nested withdrawal groups preserve order and distinct derived IDs for individual removal", () => {
  const old = buildComposerGoalInput("objective", contexts("old"));
  const next = buildComposerGoalInput("second", contexts("new"), {
    objective: old.goalObjective,
    initialInputText: old.initialInputText,
    sharedContextRefs: [],
  });
  const third = buildComposerGoalInput("third", contexts("third"), {
    objective: next.goalObjective,
    initialInputText: next.initialInputText,
    sharedContextRefs: [],
  });
  const parsed = parseComposerPromptContexts(third.initialInputText, workspace);
  assert.equal(parsed.visibleContent, "third");
  assert.deepEqual(
    parsed.webElements.map((ref) => ref.pageTitle),
    ["third page", "new page", "old page"],
  );
  for (const refs of [parsed.codeComments, parsed.webElements, parsed.pluginUiContexts]) {
    assert.equal(new Set(refs.map((ref) => ref.id)).size, 3);
  }
  const removedId = parsed.webElements[1]!.id;
  assert.deepEqual(
    parsed.webElements.filter((ref) => ref.id !== removedId).map((ref) => ref.pageTitle),
    ["third page", "old page"],
  );
});

test("literal or invalid group markers cannot discard ordinary input", () => {
  for (const text of [
    "literal\n\n<!-- picode:composer-context-length=0 -->",
    "literal\n\n<!-- picode:composer-context-length=4 -->body",
    "literal\n\n<!-- picode:composer-context-length=900 -->body",
  ]) {
    assert.equal(parseComposerPromptContexts(text, workspace).visibleContent, text);
  }
});

test("independent first input survives objective edits and unchanged withdrawal preserves exact text", () => {
  const first = buildComposerGoalInput("separate initial facts", contexts("old"));
  const restored = {
    objective: "canonical objective",
    initialInputText: first.initialInputText,
    sharedContextRefs: [],
  };
  assert.equal(
    buildComposerGoalInput("canonical objective", emptyContexts, restored).initialInputText,
    first.initialInputText,
  );
  const edited = buildComposerGoalInput("edited goal", emptyContexts, restored);
  assert.equal(edited.goalObjective, "edited goal");
  assert.equal(edited.initialInputText, first.initialInputText);
  const added = buildComposerGoalInput("edited goal", contexts("new"), restored);
  const parsed = parseComposerPromptContexts(added.initialInputText, workspace);
  assert.equal(parsed.visibleContent, "separate initial facts");
  assert.equal(parsed.codeComments.length, 2);
  assert.equal(parsed.pluginUiContexts.length, 2);
});

test("withdrawal and explicit resend preserve all five old context kinds exactly once", async () => {
  const { item, request } = fixture();
  const before = structuredClone(item);
  const h = restoreHarness(request);
  let calls = 0;
  applyComposerRestoreRequestToComposer(h.options);
  assert.equal(calls, 0);
  const input = buildComposerGoalInput(
    "edited objective",
    emptyContexts,
    h.content?.restoredGoalInput,
  );
  assert.equal(input.goalObjective, "edited objective");
  assert.equal(
    input.initialInputText,
    "edited objective" + before.initialInputText!.slice(before.text.length),
  );
  assert.equal(input.contextAttachmentCount, 5);
  assert.deepEqual(parsedFacts(input.initialInputText), {
    ...parsedFacts(before.initialInputText!),
    visibleContent: "edited objective",
  });
  const ack: CommandAck = { commandId: "fresh-command", status: "accepted", revisionAtDecision: 8 };
  await dispatchGoalSubmission(
    async (type, payload, sessionId) => {
      calls++;
      const command = parseCommandEnvelope({
        type,
        payload,
        sessionId,
        commandId: ack.commandId,
        clientId: "desktop",
        issuedAt: 2,
      });
      assert.equal(command.ok, true);
      assert.notEqual(ack.commandId, before.sourceCommandId);
      assert.equal(payload.text, "edited objective");
      assert.equal(payload.initialInputText, input.initialInputText);
      assert.deepEqual(payload.context_refs, before.sharedContextRefs);
      assert.deepEqual(payload.attachments, before.attachments);
      return ack;
    },
    "session",
    input.goalObjective,
    input.initialInputText,
    {
      attachments: h.items.map((attachment) => attachment.attachmentRef!),
      context_refs: h.content?.restoredGoalInput?.sharedContextRefs,
      mode: request.config?.mode,
      modelSelection: request.config?.modelSelection,
    },
  );
  assert.equal(calls, 1);
  assert.deepEqual(item, before);
});

test("newly attached context groups precede the intact old suffix and all facts parse exactly once", () => {
  const { target, item } = fixture();
  const next = buildComposerGoalInput(
    "edited objective",
    contexts("new"),
    target.restoredGoalInput,
  );
  const suffix = item.initialInputText!.slice(item.text.length);
  assert.equal(
    next.initialInputText,
    buildComposerGoalInput("edited objective", contexts("new")).initialInputText +
      `\n\n<!-- picode:composer-context-length=${suffix.length} -->` +
      suffix,
  );
  assert.equal(next.contextAttachmentCount, 10);
  const actual = parsedFacts(next.initialInputText);
  const old = parsedFacts(item.initialInputText!);
  const added = parsedFacts(
    buildComposerGoalInput("edited objective", contexts("new")).initialInputText,
  );
  assert.equal(actual.visibleContent, "edited objective");
  for (const key of ["code", "conversation", "web", "pptx", "plugin"] as const) {
    assert.equal(actual[key].length, 2, key);
    assert.deepEqual([...actual[key]].sort(), [...old[key], ...added[key]].sort(), key);
  }
  const again = buildComposerGoalInput("third objective", emptyContexts, {
    objective: next.goalObjective,
    initialInputText: next.initialInputText,
    sharedContextRefs: target.restoredGoalInput!.sharedContextRefs,
  });
  assert.equal(again.contextAttachmentCount, 10);
  assert.deepEqual(parsedFacts(again.initialInputText), {
    ...actual,
    visibleContent: "third objective",
  });
});

test("restoring the same request twice is idempotent", () => {
  const { request } = fixture();
  const h = restoreHarness(request);
  const appliedRequestId = applyComposerRestoreRequestToComposer(h.options);
  const events = [...h.events];
  const items = h.items;
  assert.equal(
    applyComposerRestoreRequestToComposer({ ...h.options, appliedRequestId }),
    request.requestId,
  );
  assert.deepEqual(h.events, events);
  assert.equal(h.items, items);
});

for (const guard of ["session", "workspace", "conflict", "editor", "absent"] as const) {
  test(`restore guard ${guard} leaves the draft and applied identity unchanged`, () => {
    const h = restoreHarness(fixture().request);
    const options = { ...h.options, appliedRequestId: 4 };
    if (guard === "session") options.currentSessionId = "other-session";
    if (guard === "workspace") options.currentWorkspaceKey = "other-workspace";
    if (guard === "conflict") options.hasDraftContent = true;
    if (guard === "editor") options.inputApi = null;
    if (guard === "absent") options.request = null;
    assert.equal(applyComposerRestoreRequestToComposer(options), 4);
    assert.deepEqual(h.events, []);
  });
}

test("failed attachment restoration is retryable and never writes partial draft content", () => {
  const h = restoreHarness(fixture().request);
  let attempts = 0;
  const applied = applyComposerRestoreRequestToComposer({
    ...h.options,
    restoreSessionOwnedAttachments: () => {
      attempts++;
      return false;
    },
  });
  assert.equal(applied, null);
  assert.equal(attempts, 1);
  assert.deepEqual(h.events, []);
  assert.equal(
    applyComposerRestoreRequestToComposer({ ...h.options, appliedRequestId: applied }),
    11,
  );
});

test("explicit replacement restores over a conflicting draft", () => {
  const h = restoreHarness({ ...fixture().request, replaceDraft: true });
  assert.equal(applyComposerRestoreRequestToComposer({ ...h.options, hasDraftContent: true }), 11);
  assert.equal(h.content?.text, "canonical objective");
});

test("only accepted and duplicate withdrawal acknowledgements permit restore", () => {
  for (const status of ["accepted", "duplicate", "noop", "failed", "rejected"] as const) {
    assert.equal(
      shouldRestoreQueuedComposerFromAck({ status }),
      status === "accepted" || status === "duplicate",
    );
  }
});

test("a replayed missing or rejected withdrawal cannot restore already consumed input", () => {
  for (const reasonCode of ["queue.itemMissing", "guard.queueItemReserved"]) {
    assert.equal(shouldRestoreQueuedComposerFromAck({ status: "duplicate", reasonCode }), false);
  }
});

test("missing and compact queue items cannot restore; legacy Goal and ordinary text retain their kinds", () => {
  const { item, snapshot } = fixture();
  assert.equal(resolveQueuedComposerRestore(snapshot, "missing"), null);
  item.kind = "compact";
  assert.equal(resolveQueuedComposerRestore(snapshot, item.queueItemId), null);
  item.kind = "sendGoalCommand";
  delete item.initialInputText;
  delete item.sharedContextRefs;
  assert.deepEqual(resolveQueuedComposerRestore(snapshot, item.queueItemId)?.restoredGoalInput, {
    objective: item.text,
    initialInputText: item.text,
    sharedContextRefs: [],
  });
  item.kind = "sendText";
  const plain = resolveQueuedComposerRestore(snapshot, item.queueItemId);
  assert.equal(plain?.inputKind, "sendText");
  assert.equal(plain?.restoredGoalInput, undefined);
});

for (const failure of ["transport", "failed", "rejected"] as const) {
  test(`restored Goal ${failure} dispatch retains content, ready refs and Goal metadata for explicit retry`, async () => {
    const { request, item } = fixture();
    const before = structuredClone(item);
    const h = restoreHarness(request);
    applyComposerRestoreRequestToComposer(h.options);
    const content = structuredClone(h.content);
    const items = structuredClone(h.items);
    const input = buildComposerGoalInput(
      h.content!.text,
      emptyContexts,
      h.content!.restoredGoalInput,
    );
    let calls = 0;
    await assert.rejects(
      dispatchGoalSubmission(
        async () => {
          calls++;
          if (failure === "transport") throw new Error("offline");
          return {
            commandId: "fresh-failed-command",
            status: failure,
            revisionAtDecision: 8,
            reasonCode: "not-admitted",
          };
        },
        "session",
        input.goalObjective,
        input.initialInputText,
        {
          attachments: h.items.map((attachment) => attachment.attachmentRef!),
          context_refs: h.content!.restoredGoalInput!.sharedContextRefs,
        },
      ),
    );
    assert.equal(calls, 1);
    assert.deepEqual(h.content, content);
    assert.deepEqual(h.items, items);
    assert.deepEqual(item, before);
  });
}

test("existing per-scope draft storage retains restored Goal metadata and clears it when consumed content is persisted", () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => {
          values.set(key, value);
        },
        removeItem: (key: string) => {
          values.delete(key);
        },
      },
    },
  });
  try {
    const { request } = fixture();
    const h = restoreHarness(request);
    h.options.restoreDraftConfig = (config, content) => {
      assert.equal(
        persistV4ComposerDraft("/workspace", "remote-workspace", "session", {
          ...config,
          ...content,
        }),
        true,
      );
    };
    applyComposerRestoreRequestToComposer(h.options);
    const saved = readV4ComposerDraft("/workspace", "remote-workspace", "session");
    assert.equal(saved?.text, "canonical objective");
    assert.deepEqual(saved?.restoredGoalInput, request.restoredGoalInput);
    assert.equal(readV4ComposerDraft("/workspace", "remote-workspace", "other-session"), null);
    assert.equal(readV4ComposerDraft("/workspace", "other-workspace", "session"), null);
    assert.equal(values.size, 1);
    assert.equal(
      persistV4ComposerDraft("/workspace", "remote-workspace", "session", {
        ...request.config,
        text: "",
      }),
      true,
    );
    const consumed = readV4ComposerDraft("/workspace", "remote-workspace", "session");
    assert.equal(consumed?.text, "");
    assert.equal(consumed?.restoredGoalInput, undefined);
    assert.equal(consumed?.mode, request.config?.mode);
    assert.deepEqual(consumed?.modelSelection, request.config?.modelSelection);
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("legacy uiDesignEnabled field in stored V4 composer draft is silently stripped on read", () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const values = new Map<string, string>();
  const storageKey = `zcode-v4-composer-drafts:v1:${encodeURIComponent("/workspace")}`;
  values.set(
    storageKey,
    JSON.stringify({
      version: 1,
      scopes: {
        __draft__: {
          text: "保留用户输入",
          mode: "build",
          uiDesignEnabled: true,
          updatedAt: 123,
        },
      },
    }),
  );
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
      },
    },
  });
  try {
    const draft = readV4ComposerDraft("/workspace", undefined, "__draft__");
    assert.ok(draft);
    assert.equal(draft.text, "保留用户输入");
    assert.equal(draft.mode, "build");
    assert.equal("uiDesignEnabled" in draft, false);
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
