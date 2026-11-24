import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parsePluginUiContribution } from "./parse.js";
import { resolvePluginUiContribution } from "./resolve.js";

function contribution(raw: Record<string, unknown>, declaredVersion = 1) {
  const parsed = parsePluginUiContribution({
    declaredVersion,
    hostVersion: 1,
    raw: { id: "panel", kind: "ui", version: declaredVersion, ...raw },
  });
  assert.ok(parsed.contribution, JSON.stringify(parsed.issues));
  return parsed.contribution;
}

const pagePrimary = {
  fallback: { renderer: "native", view: { text: "fallback", type: "text" } },
  page: { entry: "pages/panel.html" },
  renderer: "page",
  scope: "session",
  slot: "session.panel",
};

const nativeOnly = {
  renderer: "native",
  scope: "session",
  slot: "session.capsule.body",
  view: { text: "native", type: "text" },
};

describe("native plugin ui resolution", () => {
  it("uses the primary renderer when the host supports version and renderer", () => {
    const resolved = resolvePluginUiContribution({
      contribution: contribution(pagePrimary),
      host: { kindVersion: 1, renderers: ["native", "page"] },
    });
    assert.equal(resolved.status, "ready");
    assert.equal(resolved.status === "ready" ? resolved.declaration.renderer : "", "page");
  });

  it("falls back only to the declared renderer", () => {
    const resolved = resolvePluginUiContribution({
      contribution: contribution(pagePrimary),
      host: { kindVersion: 1, renderers: ["native"] },
    });
    assert.equal(resolved.status, "fallback");
    assert.equal(resolved.status === "fallback" ? resolved.reason : "", "unsupported_renderer");
    assert.equal(resolved.status === "fallback" ? resolved.declaration.renderer : "", "native");
  });

  it("falls back when the declared version is newer than the host", () => {
    const resolved = resolvePluginUiContribution({
      contribution: contribution(pagePrimary, 2),
      host: { kindVersion: 1, renderers: ["native", "page"] },
    });
    assert.equal(resolved.status, "fallback");
    assert.equal(resolved.status === "fallback" ? resolved.reason : "", "unsupported_version");
  });

  it("reports unsupported instead of guessing a downgrade", () => {
    const noFallback = resolvePluginUiContribution({
      contribution: contribution(nativeOnly),
      host: { kindVersion: 1, renderers: ["page"] },
    });
    assert.equal(noFallback.status, "unsupported");
    assert.equal(
      noFallback.status === "unsupported" ? noFallback.reason : "",
      "unsupported_renderer",
    );

    const noRenderer = resolvePluginUiContribution({
      contribution: contribution(pagePrimary),
      host: { kindVersion: 1, renderers: [] },
    });
    assert.equal(noRenderer.status, "unsupported");
    assert.equal(noRenderer.status === "unsupported" ? noRenderer.reason : "", "missing_fallback");

    const oldHost = resolvePluginUiContribution({
      contribution: contribution(pagePrimary, 2),
      host: { kindVersion: 1, renderers: ["native", "page"] },
    });
    // 版本超出但降级项可用：继续用降级项，不返回不可用。
    assert.equal(oldHost.status, "fallback");
  });

  it("reports unsupported_version when no declaration matches the host version", () => {
    const resolved = resolvePluginUiContribution({
      contribution: contribution(nativeOnly),
      host: { kindVersion: 0, renderers: ["native"] },
    });
    assert.equal(resolved.status, "unsupported");
    assert.equal(resolved.status === "unsupported" ? resolved.reason : "", "unsupported_version");
  });
});
