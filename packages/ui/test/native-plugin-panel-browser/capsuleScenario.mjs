import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compile } from "tailwindcss";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../../..");

/**
 * 状态胶囊正文的浏览器回归（task 2.2 切片，见 docs/specs/picode-native-plugin-session-capsule.md）。
 *
 * 覆盖真实组件上的真实交互：入口与正文由真实 `NativePluginCapsuleEntryItems` /
 * `NativePluginCapsuleBody` 挂载，Tab 能聚焦入口与正文控件，Enter 只产生一次调用，
 * 错误回执可见且不重放，明暗主题只改语义令牌而不改结构或调用记录。
 * 夹具只换 Agent 服务端口（同一份受控桩），不替身组件、hook 或样式。
 *
 * 不覆盖也不声称：真实配对手机、ZIP 安装与 Host 侧授权/动作通道。
 */

/** 正文覆盖全部获批节点类型：文本、状态、表格、日志、表单与按钮。 */
const capsuleView = (text) => ({
  items: [
    { text, type: "text" },
    { label: "healthy", tone: "warning", type: "status" },
    { columns: ["step", "duration"], rows: [["install", "3s"]], type: "table" },
    { lines: ["line one", "line two"], type: "log" },
    {
      fields: [
        { id: "branch", title: "Branch" },
        { id: "retries", title: "Retries", type: "number" },
      ],
      submitAction: "deploy",
      type: "form",
    },
    { action: "deploy", title: "Deploy", type: "button" },
    { action: "refresh", title: "Refresh", type: "button" },
  ],
  type: "list",
});

/** `refresh` 只被声明、未被授权：正文里保留文案但必须禁用并给出可见原因。 */
const capsuleSnapshot = (text) => ({
  actionIds: ["deploy", "refresh"],
  runner: { enabledActionIds: ["deploy"], instanceId: "inst-capsule" },
  view: capsuleView(text),
});

const alphaEntry = {
  bodyContributionId: "capsule-body",
  contributionId: "capsule-entry",
  pluginId: "alpha.plugin",
  slot: "session.capsule.entry",
  title: "Alpha capsule",
};
const zetaEntry = {
  bodyContributionId: "zeta-body",
  contributionId: "zeta-entry",
  pluginId: "zeta.plugin",
  slot: "session.capsule.entry",
  title: "Zeta capsule",
};
const alphaBody = {
  contributionId: "capsule-body",
  pluginId: "alpha.plugin",
  title: "Alpha capsule",
};
const entryId = (entry) => `native-plugin-capsule:${entry.pluginId}/${entry.contributionId}`;

/** 用仓库已安装的 tailwindcss 现场编译 styles.css；只去掉测试环境无法解析的入口指令。 */
async function compileThemeStyles(candidates) {
  const themeCss = await readFile(
    fileURLToPath(import.meta.resolve("tailwindcss/theme.css")),
    "utf8",
  );
  const appCss = (await readFile(resolve(root, "packages/ui/src/styles.css"), "utf8"))
    .replace(/@import[^;]+;/gu, "")
    .replace(/@plugin[^;]+;/gu, "")
    .replace(/@source[^;]+;/gu, "");
  const compiler = await compile(`@tailwind utilities;\n${themeCss}\n${appCss}`, { base: root });
  return compiler.build(candidates);
}

export async function runCapsuleScenario(api) {
  const {
    calls,
    fixtureUrl,
    page,
    resolveInvoke,
    resolveList,
    resolveOpen,
    setPhase,
    settle,
    waitForCall,
  } = api;

  setPhase("capsule scenario");
  await page.setViewportSize({ height: 820, width: 1180 });
  await page.goto(`${fixtureUrl}?capsule=1&layout=desktop&locale=en-US`);
  await page.getByTestId("fixture").waitFor();
  assert.equal(await page.getByTestId("active-session").textContent(), "session-a");

  const invokes = async () => (await calls()).filter((call) => call.kind === "invoke");
  const body = page.getByTestId("native-plugin-capsule-body");
  const entries = page.locator("[data-capsule-entry]");
  const deploy = page.getByRole("button", { exact: true, name: "Deploy" });
  const focus = () =>
    page.evaluate(() => {
      const element = document.activeElement;
      if (!(element instanceof HTMLElement)) return null;
      return {
        capsuleEntry: element.getAttribute("data-capsule-entry"),
        insideCapsuleBody: Boolean(element.closest('[data-testid="native-plugin-capsule-body"]')),
        label: (element.textContent ?? "").trim(),
        tag: element.tagName.toLowerCase(),
      };
    });
  const tabUntil = async (matches, label, limit = 24) => {
    for (let index = 0; index <= limit; index += 1) {
      const current = await focus();
      if (matches(current)) return current;
      await page.keyboard.press("Tab");
    }
    assert.fail(`Tab never focused ${label}; last focus ${JSON.stringify(await focus())}`);
  };
  const waitForBodyText = (text) =>
    page.waitForFunction(
      (value) =>
        (
          document.querySelector('[data-testid="native-plugin-capsule-body"]')?.textContent ?? ""
        ).includes(value),
      text,
    );

  // 1) 入口列举显式选择胶囊扩展点；回执倒序，渲染顺序仍由客户端确定性排序决定。
  await waitForCall({ gen: 1, kind: "list", sessionId: "session-a", state: "pending" });
  const listCall = (await calls()).find((call) => call.kind === "list");
  assert.equal(listCall.slot, "session.capsule.entry");
  assert.equal(listCall.pluginId, undefined, "列举不带插件身份，只有本次扩展点");
  assert.equal(await entries.count(), 0, "no capsule entry before the host lists them");
  assert.equal(await resolveList(1, "session-a", [zetaEntry, alphaEntry]), true);
  await entries.first().waitFor();
  assert.deepEqual(
    await entries.evaluateAll((elements) =>
      elements.map((element) => element.getAttribute("data-capsule-entry")),
    ),
    [entryId(alphaEntry), entryId(zetaEntry)],
    "multiple plugins render in the deterministic client order, not the reply order",
  );
  assert.equal(
    await page.locator(`[data-capsule-entry="${entryId(alphaEntry)}"]`).getAttribute("aria-label"),
    "Open Alpha capsule from alpha.plugin in the session status panel",
  );

  // 2) 真实键盘手势：Tab 聚焦入口，Enter 只切换本端选中并打开正文快照。
  const entryFocus = await tabUntil(
    (current) => current?.capsuleEntry === entryId(alphaEntry),
    "the first capsule entry",
  );
  assert.equal(entryFocus.tag, "button");
  assert.equal(entryFocus.insideCapsuleBody, false);
  await page.keyboard.press("Enter");
  await waitForCall({
    contributionId: "capsule-body",
    gen: 1,
    kind: "open",
    pluginId: "alpha.plugin",
    sessionId: "session-a",
    state: "pending",
  });
  const openCall = (await calls()).find((call) => call.kind === "open");
  assert.equal(openCall.slot, "session.capsule.body", "the body opens only through the body slot");
  assert.equal(
    (await invokes()).length,
    0,
    "expanding a capsule body is a client-side selection, not an action call",
  );
  assert.equal(
    await page
      .locator(`[data-capsule-entry="${entryId(alphaEntry)}"]`)
      .getAttribute("aria-pressed"),
    "true",
  );
  await body.waitFor();
  assert.equal(
    await body.getAttribute("data-capsule-contribution"),
    "native-plugin-capsule:alpha.plugin/capsule-body",
  );
  assert.equal(await body.getAttribute("aria-label"), "Plugin content in the session status panel");
  await waitForBodyText("Loading plugin panel");

  // 3) 正文渲染全部获批节点类型，未授权动作保留文案并给出可见原因。
  assert.equal(
    await resolveOpen(1, "session-a", alphaBody, capsuleSnapshot("Capsule ready")),
    true,
  );
  await waitForBodyText("Capsule ready");
  const rendered = await body.evaluate((element) => ({
    blocked: [...element.querySelectorAll('[data-testid="native-plugin-ui-button-blocked"]')].map(
      (node) => node.textContent,
    ),
    buttons: [...element.querySelectorAll("button")].map((node) => ({
      disabled: node.disabled,
      text: (node.textContent ?? "").trim(),
    })),
    from: element
      .querySelector('[data-testid="native-plugin-ui-view"]')
      ?.getAttribute("aria-label"),
    headers: [...element.querySelectorAll("th")].map((node) => ({
      scope: node.getAttribute("scope"),
      text: node.textContent,
    })),
    log: element.querySelector('[role="log"]')?.textContent ?? "",
    paragraphs: [...element.querySelectorAll("p")].map((node) => node.textContent),
    statuses: [...element.querySelectorAll("span")].map((node) => (node.textContent ?? "").trim()),
    tableCells: [...element.querySelectorAll("td")].map((node) => node.textContent),
  }));
  assert.equal(rendered.from, "From plugin alpha.plugin");
  assert.deepEqual(rendered.paragraphs, ["Capsule ready"], "text node");
  assert.ok(rendered.statuses.includes("healthy"), "status node keeps its declared tone label");
  assert.deepEqual(
    rendered.headers,
    [
      { scope: "col", text: "step" },
      { scope: "col", text: "duration" },
    ],
    "table headers carry scope=col",
  );
  assert.deepEqual(rendered.tableCells, ["install", "3s"]);
  assert.match(rendered.log, /line one[\s\S]*line two/u, "log lines render in one live region");
  assert.ok(
    rendered.buttons.some((button) => button.text === "Submit"),
    "form renders its submit control",
  );
  assert.deepEqual(
    rendered.buttons.filter((button) => button.text === "Deploy"),
    [{ disabled: false, text: "Deploy" }],
    "the authorized action is triggerable",
  );
  assert.deepEqual(
    rendered.buttons.filter((button) => button.text === "Refresh"),
    [{ disabled: true, text: "Refresh" }],
    "a declared but unauthorized action stays disabled",
  );
  assert.deepEqual(rendered.blocked, ["Not authorized in this view"]);

  // 4) 正文可键盘到达；Enter 是唯一一次调用，重复手势不再写入。
  const bodyFocus = await tabUntil(
    (current) => current?.insideCapsuleBody === true,
    "a control inside the expanded capsule body",
  );
  assert.equal(
    bodyFocus.insideCapsuleBody,
    true,
    "the expanded capsule body is reachable with Tab",
  );
  const deployFocus = await tabUntil(
    (current) =>
      current?.insideCapsuleBody === true && current.label === "Deploy" && current.tag === "button",
    'the capsule body "Deploy" button',
  );
  assert.equal(deployFocus.insideCapsuleBody, true);
  await page.keyboard.press("Enter");
  await waitForCall({ actionId: "deploy", gen: 1, kind: "invoke", state: "pending" });
  const [firstInvoke] = await invokes();
  assert.equal(firstInvoke.instanceId, "inst-capsule");
  assert.equal(firstInvoke.slot, undefined, "invoke never re-declares an extension point");
  assert.ok(
    typeof firstInvoke.commandId === "string" && firstInvoke.commandId.length > 0,
    "every gesture gets its own command id",
  );
  assert.equal(firstInvoke.input, undefined, "a button action carries no payload");
  assert.equal(
    await page.getByTestId("native-plugin-ui-view").getAttribute("data-phase"),
    "pending",
  );
  await page.keyboard.press("Enter");
  await deploy.dispatchEvent("click");
  await settle();
  assert.equal((await invokes()).length, 1, "a pending capsule action accepts no second invoke");
  assert.equal(
    await page.getByTestId("native-plugin-ui-button-blocked").first().textContent(),
    "Another request is still running",
  );

  // 5) 错误回执可见：文案 + 稳定码，动作恢复可触发，且不重放、不重试。
  assert.equal(
    await resolveInvoke(1, firstInvoke.commandId, {
      code: "plugin_runner_exited",
      outcome: "error",
    }),
    true,
  );
  const alert = page.getByRole("alert");
  await alert.waitFor();
  assert.match(await alert.innerText(), /The plugin action failed\./u);
  assert.equal(
    await page.getByTestId("native-plugin-ui-error-code").textContent(),
    "plugin_runner_exited",
  );
  assert.equal(
    await page.getByTestId("native-plugin-ui-view").getAttribute("data-phase"),
    "failed",
  );
  assert.equal(
    await deploy.isEnabled(),
    true,
    "a reported failure is not retried and blocks nothing",
  );
  await settle();
  assert.equal((await invokes()).length, 1, "a failed capsule invoke is not replayed");
  assert.equal(
    await page.getByTestId("native-plugin-ui-button-blocked").first().textContent(),
    "Not authorized in this view",
    "only the unauthorized action stays blocked after the failure is reported",
  );

  // 6) 明暗主题：真实 Tailwind + 真实令牌，只改计算样式，不改结构、相位或调用记录。
  setPhase("capsule theme tokens");
  const callCountBeforeTheme = (await calls()).length;
  const markupBeforeTheme = await body.evaluate((element) => element.innerHTML);
  const candidates = await body.evaluate((element) => {
    const names = new Set();
    const collect = (value) => {
      for (const name of value.split(/\s+/u)) if (name) names.add(name);
    };
    collect(element.className);
    for (const node of element.querySelectorAll("*")) collect(node.getAttribute("class") ?? "");
    return [...names];
  });
  const themeCss = await compileThemeStyles(candidates);
  assert.match(
    themeCss,
    /\.text-foreground\s*\{/u,
    "the real stylesheet compiles the used utilities",
  );
  await page.addStyleTag({ content: themeCss });

  const readTheme = () =>
    page.evaluate(() => {
      const html = document.documentElement;
      const view = document.querySelector('[data-testid="native-plugin-ui-view"]');
      const alertElement = document.querySelector(
        '[data-testid="native-plugin-ui-view"] [role="alert"]',
      );
      const token = (name) => getComputedStyle(html).getPropertyValue(name).trim();
      return {
        alertColor: alertElement ? getComputedStyle(alertElement).color : null,
        border: token("--color-border"),
        foreground: token("--color-foreground"),
        phase: view?.getAttribute("data-phase") ?? null,
        surface: token("--color-surface"),
        textColor: view ? getComputedStyle(view).color : null,
      };
    });
  const applyTheme = (className) =>
    page.evaluate((value) => {
      document.documentElement.className = value;
    }, className);

  await applyTheme("theme-zai-light");
  const light = await readTheme();
  await applyTheme("dark theme-zai-dark");
  const dark = await readTheme();

  for (const [name, value] of Object.entries(light)) {
    if (name === "phase") continue;
    assert.ok(typeof value === "string" && value.length > 0, `light theme resolves ${name}`);
  }
  assert.match(
    light.textColor,
    /^(?:oklch|oklab|rgb|color\()/u,
    "the view text resolves to a color",
  );
  assert.match(dark.textColor, /^(?:oklch|oklab|rgb|color\()/u);
  assert.notEqual(light.foreground, dark.foreground, "--color-foreground flips with the theme");
  assert.notEqual(light.surface, dark.surface, "--color-surface flips with the theme");
  assert.notEqual(light.border, dark.border, "--color-border flips with the theme");
  assert.notEqual(light.textColor, dark.textColor, "rendered text color follows the token");
  assert.notEqual(light.alertColor, dark.alertColor, "the error receipt follows the token");
  assert.equal(light.phase, "failed");
  assert.equal(dark.phase, "failed");
  assert.equal(
    await body.evaluate((element) => element.innerHTML),
    markupBeforeTheme,
    "a theme switch changes tokens only, not the rendered tree",
  );
  assert.equal(
    (await calls()).length,
    callCountBeforeTheme,
    "a theme switch is not a gesture: no read, no invoke, no close",
  );

  // 7) 整个场景只打开一次正文，从不改投扩展点，也没有凭空关闭实例。
  assert.deepEqual(
    (await calls()).filter((call) => call.kind === "open").map((call) => call.slot),
    ["session.capsule.body"],
  );
  assert.equal((await calls()).filter((call) => call.kind === "close").length, 0);
  assert.deepEqual([...new Set((await calls()).map((call) => call.gen))], [1]);
  console.log("PASS native plugin panel browser: capsule body keyboard/invoke/error/theme");
}
