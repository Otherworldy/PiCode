import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePluginUiView } from "./parse-view.js";

test("validates a transported view using the same node and action-reference rules as the manifest", () => {
  const view = { type: "button", title: "Apply", action: "apply" };
  assert.deepEqual(parsePluginUiView(view, ["apply"]), view);
  assert.equal(parsePluginUiView(view, []), null);
  assert.equal(parsePluginUiView({ type: "html", html: "<b>Text</b>" }, []), null);
});

test("rejects over-deep views and invalid or repeated declaration ids", () => {
  let view: unknown = { type: "text", text: "Hello" };
  for (let i = 0; i < 6; i++) view = { type: "list", items: [view] };
  assert.equal(parsePluginUiView(view, []), null);
  const text = { type: "text", text: "Hello" };
  assert.equal(parsePluginUiView(text, ["one", "one"]), null);
  assert.equal(parsePluginUiView(text, ["bad id"]), null);
});

test("preserves the declared session-input route on buttons and forms", () => {
  const button = { type: "button", title: "Ask agent", action: "ask", submits: "session-input", text: "Summarize this session" };
  assert.deepEqual(parsePluginUiView(button, ["ask"]), button);
  const form = {
    type: "form",
    fields: [
      { id: "question", title: "Question" },
      { id: "count", title: "Count", type: "number" },
    ],
    submitAction: "ask",
    submits: "session-input",
    textField: "question",
  };
  assert.deepEqual(parsePluginUiView(form, ["ask"]), form);
  // 未声明输入路由的连接点不带任何正文：声明里多出的 key 不能悄悄变成载荷。
  assert.deepEqual(parsePluginUiView({ type: "button", title: "Apply", action: "apply" }, ["apply"]), {
    action: "apply",
    title: "Apply",
    type: "button",
  });
});

test("rejects session-input declarations that cannot produce bounded text", () => {
  const actions = ["ask"];
  // 未知路由标记：不静默降级成普通 runner 动作，也不当成已声明的输入。
  assert.equal(
    parsePluginUiView({ type: "button", title: "Ask", action: "ask", submits: "session" }, actions),
    null,
  );
  // 按钮缺固定正文、正文为空或超长都拒绝。
  assert.equal(
    parsePluginUiView({ type: "button", title: "Ask", action: "ask", submits: "session-input" }, actions),
    null,
  );
  assert.equal(
    parsePluginUiView(
      { type: "button", title: "Ask", action: "ask", submits: "session-input", text: "   " },
      actions,
    ),
    null,
  );
  assert.equal(
    parsePluginUiView(
      {
        type: "button",
        title: "Ask",
        action: "ask",
        submits: "session-input",
        text: "x".repeat(501),
      },
      actions,
    ),
    null,
  );
  // 没有输入路由却声明正文：语义不成立，整树拒绝而不是丢弃该字段。
  assert.equal(
    parsePluginUiView(
      { type: "button", title: "Ask", action: "ask", text: "Summarize" },
      actions,
    ),
    null,
  );
});

test("preserves the declared composer-context route on buttons", () => {
  const button = {
    type: "button",
    title: "Add conventions",
    action: "add-conventions",
    adds: "composer-context",
    text: "Follow the repository conventions.",
  };
  assert.deepEqual(parsePluginUiView(button, ["add-conventions"]), button);
  // 未知标记、两种本地路由并存、缺固定正文、超长正文、未声明动作都整树拒绝。
  assert.equal(
    parsePluginUiView({ ...button, adds: "composer" }, ["add-conventions"]),
    null,
  );
  assert.equal(
    parsePluginUiView({ ...button, submits: "session-input" }, ["add-conventions"]),
    null,
  );
  assert.equal(
    parsePluginUiView({ type: "button", title: "Add", action: "add-conventions", adds: "composer-context" }, ["add-conventions"]),
    null,
  );
  assert.equal(parsePluginUiView({ ...button, text: "x".repeat(501) }, ["add-conventions"]), null);
  assert.equal(parsePluginUiView(button, []), null);
});

test("rejects mixed routes or different local text for the same composer-context action ID", () => {
  const local = { action: "add", adds: "composer-context", text: "Team rules", title: "Add", type: "button" };
  const view = (items: unknown[]) => ({ items, type: "list" });
  const conflicts = [
    { action: "add", title: "Run", type: "button" },
    { action: "add", submits: "session-input", text: "Send now", title: "Send", type: "button" },
    { fields: [], submitAction: "add", type: "form" },
    { ...local, text: "Other rules" },
  ];
  for (const conflict of conflicts) {
    assert.equal(parsePluginUiView(view([local, view([conflict])]), ["add"]), null);
    assert.equal(parsePluginUiView(view([view([conflict]), local]), ["add"]), null);
  }
  assert.ok(parsePluginUiView(view([local, { ...local, text: " Team rules " }]), ["add"]));
});

test("requires the form text field to be a declared text field", () => {
  const actions = ["ask"];
  const base = {
    type: "form",
    fields: [
      { id: "question", title: "Question" },
      { id: "flag", title: "Flag", type: "boolean" },
    ],
    submitAction: "ask",
    submits: "session-input",
  };
  assert.equal(parsePluginUiView(base, actions), null);
  assert.equal(parsePluginUiView({ ...base, textField: "missing" }, actions), null);
  // 布尔/数字字段不能当正文：不把 `true` 或数字当成用户写的消息。
  assert.equal(parsePluginUiView({ ...base, textField: "flag" }, actions), null);
  assert.deepEqual(parsePluginUiView({ ...base, textField: "question" }, actions), {
    ...base,
    textField: "question",
  });
  assert.equal(
    parsePluginUiView({ ...base, textField: "question", submits: "runner" }, actions),
    null,
  );
});
