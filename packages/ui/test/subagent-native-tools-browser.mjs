import assert from "node:assert/strict";
import { launchPluginStoreFixture } from "./picode-plugin-store-browser/launch.mjs";

const fixture = await launchPluginStoreFixture();
try {
  const page = await fixture.app.firstWindow({ timeout: 15_000 });
  page.setDefaultTimeout(5_000);
  await page.goto(`${fixture.pageUrl}?locale=en-US&subagent-tools=1`);
  const row = page.getByTestId("subagent-row-scout");
  await row.press("Enter");
  const native = page.getByRole("checkbox", { name: /native_probe.*PiCode plugin/ });
  await native.waitFor();
  await page.getByRole("checkbox", { name: /pi_probe.*Pi extension/ }).waitFor();
  await page.getByRole("checkbox", { name: /Read.*Built-in/i }).waitFor();
  assert.equal(await native.getAttribute("aria-checked"), "false");
  await native.click();
  assert.equal(await native.getAttribute("aria-checked"), "true");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await row.waitFor();
  const [write] = await page.evaluate(() => window.subagentToolWrites);
  assert.equal(write.agentName, "scout");
  assert.ok(write.tools.includes("native_probe"));
  assert.ok(!write.tools.includes("pi_probe"));
  console.log("PASS subagent native tool label, selection and settings save");
} finally {
  await fixture.close();
}
