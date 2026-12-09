import assert from "node:assert/strict";
import { cp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { probeSurfaces } from "../../../apps/picode-cli/packages/plugin-sdk/examples/observation/manifest.mjs";

export { probeSurfaces };
export async function stagePageProbes(root) {
  const sdk = join(root,"sdk");
  await mkdir(sdk,{recursive:true});
  const page = fileURLToPath(new URL("../../../apps/picode-cli/packages/plugin-sdk/examples/observation/page.mjs",import.meta.url));
  await build({entryPoints:[page],bundle:true,platform:"browser",outfile:join(sdk,"page.js")});
  await writeFile(join(sdk,"index.html"),'<!doctype html><meta charset=utf-8><title>SDK availability</title><output></output><script src="./page.js" defer></script>');
  // 旧页面不引入新 SDK，不改握手和 MessageChannel；按原文件复制后与新版在一个 Host 打开。
  await cp(new URL("../../../openspec/changes/add-native-plugin-platform/fixtures/native-workspace-file-open/ui/",import.meta.url),join(root,"legacy"),{recursive:true});
}
export async function verifyPageProbes(page,addTab) {
  for (const title of ["SDK availability","Legacy page"]) {
    await addTab.click();
    await page.getByRole("menuitem",{name:title,exact:true}).click();
    const frame=page.frameLocator(`iframe[title="${title}"]`);
    if (title==="SDK availability") await frame.getByText("not_granted",{exact:true}).waitFor();
    else {
      await frame.getByRole("button",{name:"Request open"}).click();
      const receipt=frame.locator("output").filter({hasText:"viaWindow"});
      await receipt.waitFor();
      const result=JSON.parse(await receipt.textContent());
      assert.equal(result.valid,true); assert.equal(result.viaWindow,false);
      assert.notEqual(result.status,"completed");
    }
    await page.getByRole("button",{name:new RegExp(`^(关闭|Close) ${title}$`,"i")}).click();
  }
}
