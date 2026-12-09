import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { launchNativePluginPanelFixture } from "./native-plugin-panel-browser/harness.mjs";

const fixture = await launchNativePluginPanelFixture({
  entryPoint: fileURLToPath(new URL("./question-markdown-browser/fixture.tsx", import.meta.url)),
  withStyles: true,
});
const { page } = fixture;
try {
  const requests = [],
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("https://example.invalid/**", (route) => {
    requests.push(route.request().url());
    return route.abort();
  });
  for (const [width, height, dark] of [
    [1024, 740, false],
    [375, 640, true],
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto(fixture.fixtureUrl);
    await page.evaluate((value) => {
      const root = document.documentElement.classList;
      root.toggle("dark", value);
      root.toggle("theme-zai-dark", value);
      root.toggle("theme-zai-light", !value);
    }, dark);
    const card = page.locator("[data-elicitation-dialog-card]"),
      option = page.getByRole("option").first();
    await card.waitFor();
    assert.equal(await card.locator("strong").first().textContent(), "strategies");
    assert.equal(await card.locator("ul li").count(), 2);
    assert.ok((await option.innerText()).includes("**literal**"));
    await option.focus();
    await card.locator("table").waitFor();
    assert.equal(await card.locator("pre code").textContent(), "const rendered = true;\n");
    assert.equal(await card.locator("img, a[href]").count(), 0);
    assert.ok(
      await card
        .locator("table")
        .evaluate((el) => el.scrollWidth > 0 && getComputedStyle(el).overflowX === "auto"),
    );
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    const footer = await page.locator("[data-elicitation-dialog-footer]").boundingBox();
    assert.ok(footer && footer.y >= 0 && footer.y + footer.height <= height + 1);
    await option.press("Enter");
    const input = card.locator("textarea");
    await input.fill("*literal user answer*");
    await input.press("Enter");
    const result = JSON.parse(await page.getByTestId("submitted").innerText());
    assert.equal(result.action, "accept");
    assert.deepEqual(result.content.answers, {
      "Compare **strategies**\n\n- First\n- Second": "original-value",
      "What else?": "*literal user answer*",
    });
  }
  assert.deepEqual(requests, []);
  assert.deepEqual(errors, []);
  console.log(
    "Questionnaire Markdown: desktop and narrow layouts, keyboard receipts and no image fetch verified.",
  );
} finally {
  await fixture.dispose();
}
