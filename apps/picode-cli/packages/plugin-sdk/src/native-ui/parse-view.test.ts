import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePluginUiView } from "./parse-view.js";

test("validates a transported view using the same node and action-reference rules as the manifest", () => {
  const view = { type: "button", title: "Apply", action: "apply" };
  assert.deepEqual(parsePluginUiView(view, ["apply"]), view);
  assert.equal(parsePluginUiView(view, []), null);
  assert.equal(parsePluginUiView({ type: "html", html: "<b>Text</b>" }, []), null);
});

test("supports dynamic state bindings, row/column layouts, badge, stream log, and openSurface", () => {
  const view = {
    type: "column",
    gap: "sm",
    children: [
      {
        type: "row",
        gap: "xs",
        children: [
          { type: "badge", label: { $bind: "runningCount", fallback: "0" }, tone: "info" },
          { type: "text", text: { $bind: "summary" }, tone: "mono" },
        ],
      },
      {
        type: "list",
        each: { $bind: "processes" },
        emptyText: "No running processes",
        template: {
          type: "row",
          children: [
            { type: "status", label: { $bind: "$item.status" }, tone: { $bind: "$item.tone" } },
            { type: "text", text: { $bind: "$item.command" } },
            {
              type: "button",
              title: "Logs",
              action: "openLogs",
              openSurface: { surfaceId: "process-logs", params: { processId: { $bind: "$item.id" } } },
            },
            {
              type: "button",
              title: "Stop",
              action: "kill",
              tone: "destructive",
              disabled: { $bind: "$item.stopping", fallback: false },
              params: { id: { $bind: "$item.id" } },
            },
          ],
        },
      },
      { type: "log", streamId: { $bind: "activeStreamId" }, maxLines: 500 },
    ],
  };
  assert.ok(parsePluginUiView(view, ["openLogs", "kill"]));
});

test("rejects prototype-pollution binding paths", () => {
  for (const path of ["__proto__.polluted", "a.constructor.b", "prototype", "1bad", "a..b"]) {
    assert.equal(
      parsePluginUiView({ type: "text", text: { $bind: path } }, []),
      null,
      path,
    );
  }
});

test("rejects over-deep views and invalid or repeated declaration ids", () => {
  let view: unknown = { type: "text", text: "Hello" };
  for (let i = 0; i < 10; i++) view = { type: "list", items: [view] };
  assert.equal(parsePluginUiView(view, []), null);
  const text = { type: "text", text: "Hello" };
  assert.equal(parsePluginUiView(text, ["one", "one"]), null);
  assert.equal(parsePluginUiView(text, ["bad id"]), null);
});

test("parses static and bound select fields with localized cancel labels", () => {
  const form = {
    type: "form",
    fields: [
      { id: "message", title: "Message", defaultValue: "existing default" },
      {
        id: "model",
        title: "Model",
        type: "select",
        options: { $bind: "$item.models", fallback: [{ value: "a", label: "Model A" }] },
        defaultValue: { $bind: "$state.defaultModel", fallback: "a" },
        required: true,
      },
      {
        id: "size",
        title: "Size",
        type: "select",
        options: [{ value: "small", label: "Small" }],
        defaultValue: "small",
      },
    ],
    submitAction: "apply",
    cancelTitle: { $i18n: { "en-US": "Cancel" } },
  };
  assert.deepEqual(parsePluginUiView(form, ["apply"]), form);
  const routed = { ...form, submits: "session-input", textField: "message" };
  assert.deepEqual(parsePluginUiView(routed, ["apply"]), routed);
  assert.equal(parsePluginUiView({ ...routed, textField: "model" }, ["apply"]), null);
  assert.equal(parsePluginUiView({ ...form, cancelTitle: 1 }, ["apply"]), null);
});

test("select options can depend on an earlier independent select", () => {
  const model = { id: "model", title: "Model", type: "select", options: [{ value: "a", label: "A" }] };
  const thought = { id: "thought", title: "Thought", type: "select", optionsBy: "model", options: { $bind: "$state.thoughtByModel" } };
  const form = { type: "form", submitAction: "apply", fields: [model, thought] };
  assert.deepEqual(parsePluginUiView(form, ["apply"]), form);
  for (const fields of [[thought, model], [model, { ...thought, optionsBy: "thought" }], [model, thought, { ...thought, id: "other", optionsBy: "thought" }]]) {
    assert.equal(parsePluginUiView({ ...form, fields }, ["apply"]), null);
  }
});

test("rejects malformed select declarations and binding fallbacks", () => {
  const form = (field: Record<string, unknown>) => ({
    type: "form",
    submitAction: "apply",
    fields: [{ id: "mode", title: "Mode", type: "select", ...field }],
  });
  const valid = [{ value: "a", label: "A" }];
  for (const options of [undefined, [{ value: "", label: "A" }], [{ value: "a", label: 1 }], [...valid, ...valid], { $bind: "options", fallback: ["a"] }]) {
    assert.equal(parsePluginUiView(form({ options }), ["apply"]), null);
  }
  for (const defaultValue of [1, { $bind: "default", fallback: true }]) {
    assert.equal(parsePluginUiView(form({ options: valid, defaultValue }), ["apply"]), null);
  }
  assert.equal(parsePluginUiView(form({ options: valid, required: false }), ["apply"]), null);
});

test("preserves the declared session-input and composer-context routes on buttons and forms", () => {
  const button = { type: "button", title: "Ask agent", action: "ask", submits: "session-input", text: "Summarize this session" };
  assert.deepEqual(parsePluginUiView(button, ["ask"]), button);
  const ctxBtn = {
    type: "button",
    title: "Add conventions",
    action: "add-conventions",
    adds: "composer-context",
    text: "Follow the repository conventions.",
  };
  assert.deepEqual(parsePluginUiView(ctxBtn, ["add-conventions"]), ctxBtn);
});

test("validates icon nodes, compact row/button options, elapsedSince, and panel logs", () => {
  const view = {
    type: "column",
    gap: "xs",
    when: { $bind: "hasRunning" },
    children: [
      {
        type: "row",
        density: "header",
        justify: "between",
        children: [
          { type: "text", text: "Processes", tone: "subtle", size: "base" },
          { type: "text", text: { $bind: "summary" }, tone: "subtlest", size: "sm" },
        ],
      },
      {
        type: "list",
        gap: "none",
        each: { $bind: "processes" },
        template: {
          type: "row",
          density: "item",
          align: "start",
          action: "selectProcess",
          openSurface: { surfaceId: "process-logs", params: { id: { $bind: "$item.id" } } },
          params: { id: { $bind: "$item.id" } },
          children: [
            { type: "icon", name: "terminal", tone: "subtle" },
            {
              type: "column",
              gap: "xs",
              grow: true,
              children: [
                { type: "text", text: { $bind: "$item.command" }, clamp: 2 },
                {
                  type: "row",
                  justify: "between",
                  children: [
                    { type: "text", elapsedSince: { $bind: "$item.startedAt" }, tone: "subtle" },
                    {
                      type: "button",
                      title: "Stop",
                      action: "stop",
                      tone: "ghost",
                      size: "xs",
                      icon: "stop",
                      params: { id: { $bind: "$item.id" } },
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
      {
        type: "log",
        presentation: "panel",
        running: { $bind: "activeRunning" },
        streamId: { $bind: "activeStreamId" },
        maxLines: 2000,
      },
    ],
  };
  assert.ok(parsePluginUiView(view, ["selectProcess", "stop"]));
  assert.equal(parsePluginUiView({ type: "icon", name: "bad_icon" }, []), null);
  assert.equal(parsePluginUiView({ type: "text", text: "x", clamp: 9 }, []), null);
  assert.equal(parsePluginUiView({ type: "row", action: "missing", children: [] }, []), null);
});

test("supports declarative $i18n expressions with bound params and localized fallback", () => {
  const view = {
    type: "column",
    children: [
      {
        type: "text",
        text: {
          $i18n: { "en-US": "{count} running", "zh-CN": "{count} 个运行中" },
          params: { count: { $bind: "runningCount", fallback: 0 } },
        },
      },
      {
        type: "text",
        text: {
          $bind: "activeTitle",
          fallback: { $i18n: { "en-US": "Processes", "zh-CN": "进程" } },
        },
      },
      {
        type: "button",
        title: { $i18n: { "en-US": "Stop", "zh-CN": "停止" } },
        action: "stop",
      },
    ],
  };
  assert.ok(parsePluginUiView(view, ["stop"]));
  assert.equal(parsePluginUiView({ type: "text", text: { $i18n: {} } }, []), null);
  assert.equal(parsePluginUiView({ type: "text", text: { $i18n: { __proto__: "bad" } } }, []), null);
});

test("supports bindable active state on button nodes and rejects invalid values", () => {
  const view = {
    type: "button",
    title: "tick-clock",
    action: "selectProcess",
    tone: "ghost",
    size: "xs",
    active: { $bind: "$item.selected", fallback: false },
  };
  assert.deepEqual(parsePluginUiView(view, ["selectProcess"]), view);
  assert.equal(
    parsePluginUiView({ type: "button", title: "x", action: "selectProcess", active: "yes" }, ["selectProcess"]),
    null,
  );
});

test("validates opt-in collapsible persistence keys", () => {
  const view = {
    type: "collapsible",
    header: { type: "text", text: "Progress" },
    body: { type: "text", text: "Steps" },
    persistKey: "plan-progress",
  };
  assert.deepEqual(parsePluginUiView(view, []), view);
  for (const persistKey of ["", " ", "x".repeat(129), true, { $bind: "key" }]) {
    assert.equal(parsePluginUiView({ ...view, persistKey }, []), null);
  }
});

test("supports stepGlyph, text.strikethrough, and collapsible (section/composerDrawer)", () => {
  const view = {
    type: "collapsible",
    variant: "composerDrawer",
    defaultOpen: false,
    when: { $bind: "hasPendingSteps", fallback: false },
    header: {
      type: "row",
      gap: "sm",
      align: "center",
      children: [
        { type: "stepGlyph", status: { $bind: "activeStepStatus", fallback: "pending" } },
        { type: "text", text: { $bind: "activeStepTitle", fallback: "" }, clamp: 1 },
      ],
    },
    body: {
      type: "list",
      gap: "none",
      each: { $bind: "steps" },
      template: {
        type: "row",
        gap: "sm",
        align: "start",
        children: [
          { type: "stepGlyph", status: { $bind: "$item.status", fallback: "pending" } },
          {
            type: "text",
            text: { $bind: "$item.title", fallback: "" },
            strikethrough: { $bind: "$item.isCompleted", fallback: false },
          },
        ],
      },
    },
  };
  assert.deepEqual(parsePluginUiView(view, []), view);
  assert.equal(parsePluginUiView({ type: "stepGlyph", status: "unknown" }, []), null);
  assert.equal(parsePluginUiView({ type: "text", text: "x", strikethrough: "yes" }, []), null);
  assert.equal(
    parsePluginUiView(
      {
        type: "collapsible",
        variant: "invalid",
        header: { type: "text", text: "a" },
        body: { type: "text", text: "b" },
      },
      [],
    ),
    null,
  );
  // Reject interactive descendants inside collapsible.header (nested buttons break a11y)
  assert.equal(
    parsePluginUiView(
      {
        type: "collapsible",
        header: {
          type: "row",
          children: [{ type: "button", title: "Bad", action: "act" }],
        },
        body: { type: "text", text: "b" },
      },
      ["act"],
    ),
    null,
  );
  assert.equal(
    parsePluginUiView(
      {
        type: "collapsible",
        header: {
          type: "row",
          openSurface: { surfaceId: "panel" },
          children: [{ type: "text", text: "Bad" }],
        },
        body: { type: "text", text: "b" },
      },
      [],
    ),
    null,
  );
});
