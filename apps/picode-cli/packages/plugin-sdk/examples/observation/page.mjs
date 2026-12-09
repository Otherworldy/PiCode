import { connectPage } from "@picode/plugin-sdk/page";

const output = document.querySelector("output");
async function start() {
  const page = await connectPage();
  // The same query on another attachment may give another answer. Never probe by selecting a file.
  const answer = await page.queryApi({ kind:"capability",id:"platform.select-file",versions:[1] });
  output.textContent = answer.status;
}
start().catch(error => { output.textContent = error.code ?? "disconnected"; });
