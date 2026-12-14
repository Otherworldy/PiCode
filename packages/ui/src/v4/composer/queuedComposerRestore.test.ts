import assert from "node:assert/strict";
import test from "node:test";
import { seedImportedSessionDraft } from "./newTaskDraft.js";
import { parseDeliveredConversationSelections } from "@picode/shared";
import {
  queueItemSchema,
  type ConversationSnapshot,
} from "@picode/shared/picode-protocol-v4";
import {
  parseComposerPromptContexts,
  serializeComposerPromptContexts,
} from "./composerPromptContexts.js";
import { persistV4ComposerDraft, readV4ComposerDraft, V4_DRAFT_SCOPE_ROOT } from "./composerDraftStore.js";
import {
  applyComposerRestoreRequestToComposer,
  resolveQueuedComposerRestore,
  shouldRestoreQueuedComposerFromAck,
  type ComposerRestoreRequest,
} from "./queuedComposerRestore.js";
import { buildSessionOwnedComposerAttachments } from "./sessionOwnedComposerAttachments.js";

function contexts(prefix: string): Parameters<typeof serializeComposerPromptContexts>[1] {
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

const workspace = { workspacePath: "/workspace" };

function fixture(ref = "artifact://ready") {
  const item = queueItemSchema.parse({
    kind: "sendText",
    sourceCommandId: "old-command",
    queueItemId: "queued-item",
    clientId: "desktop",
    text: "queued follow-up text",
    attachments: [{ ref, fileName: "photo.png", mime: "image/png", bytes: 12 }],
    mode: "yolo",
    planEnabled: false,
    modelSelection: { providerId: "test", modelId: "model", options: { reasoningLevel: "high", fastMode: true } },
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

test("a withdrawn SSH attachment remains the same session-owned ref without a second upload", () => {
  const ref = "ssh-chat:" + "d".repeat(32);
  const { request } = fixture(ref);
  const h = restoreHarness(request);
  assert.equal(applyComposerRestoreRequestToComposer({ ...h.options, currentSessionId: "other" }), null);
  assert.deepEqual(h.events, []);
  assert.equal(applyComposerRestoreRequestToComposer(h.options), request.requestId);
  assert.equal(h.items[0]?.attachmentRef?.ref, ref);
  assert.equal(h.items[0]?.referenceOwnership, "session");
  assert.equal(h.items[0]?.uploadStatus, "ready");
  assert.equal(h.items[0]?.adopted, true);
});

test("places the delivered selection after every other composer context", () => {
  const serialized = serializeComposerPromptContexts("hello", contexts("mixed"));
  const delivered = parseDeliveredConversationSelections(serialized);
  assert.equal(delivered.status, "delivered");
  assert.deepEqual(delivered.selections, [{ text: "mixed conversation" }]);
  const displayed = parsedFacts(serialized);
  assert.equal(displayed.visibleContent, "hello");
  assert.deepEqual(displayed.conversation, ["mixed conversation"]);
  assert.deepEqual(displayed.plugin, [["mixed-plugin", "mixed-tool", "mixed plugin context"]]);
});

test("queued text withdrawal freezes text, attachments, and config independently of later projection mutations", () => {
  const { item, target, request } = fixture();
  assert.equal(target.baseRevision, 7);
  assert.equal(target.sourceCommandId, "old-command");
  assert.equal(target.inputKind, "sendText");
  assert.equal(target.text, "queued follow-up text");
  assert.notEqual(target.attachments[0], item.attachments[0]);
  const h = restoreHarness(request);
  assert.equal(applyComposerRestoreRequestToComposer(h.options), request.requestId);
  assert.deepEqual(h.content, { text: item.text });
  assert.deepEqual(h.events, [
    "attachments",
    "editor:queued follow-up text",
    "text:queued follow-up text",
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
  assert.equal(target.text, "queued follow-up text");
  assert.equal(target.attachments[0]?.fileName, "photo.png");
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
  assert.equal(h.content?.text, "queued follow-up text");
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

test("missing and compact queue items cannot restore; ordinary text retains its kind", () => {
  const { item, snapshot } = fixture();
  assert.equal(resolveQueuedComposerRestore(snapshot, "missing"), null);
  item.kind = "compact";
  assert.equal(resolveQueuedComposerRestore(snapshot, item.queueItemId), null);
  item.kind = "sendText";
  const plain = resolveQueuedComposerRestore(snapshot, item.queueItemId);
  assert.equal(plain?.inputKind, "sendText");
});

test("existing per-scope draft storage persists restored content and keeps config after text is consumed", () => {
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
    assert.equal(saved?.text, "queued follow-up text");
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
    assert.equal(consumed?.mode, request.config?.mode);
    assert.deepEqual(consumed?.modelSelection, request.config?.modelSelection);
    assert.equal(consumed?.modelSelection?.options?.fastMode, true);
    persistV4ComposerDraft("/workspace", undefined, V4_DRAFT_SCOPE_ROOT, { ...consumed, text: "" });
    seedImportedSessionDraft({ workspacePath: "/workspace", sessionId: "import", reused: false });
    const imported = readV4ComposerDraft("/workspace", undefined, "import");
    assert.deepEqual(imported?.modelSelection?.options, { reasoningLevel: "high" });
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

test("legacy goalModeEnabled and restoredGoalInput fields in stored V4 composer draft are silently stripped on read", () => {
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
          goalModeEnabled: true,
          restoredGoalInput: {
            objective: "legacy objective",
            initialInputText: "legacy objective",
            sharedContextRefs: [{ kind: "shared_context_import", context_id: "shared-1" }],
          },
          updatedAt: 456,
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
    assert.equal("goalModeEnabled" in draft, false);
    assert.equal("restoredGoalInput" in draft, false);
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
