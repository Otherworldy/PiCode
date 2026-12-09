import assert from "node:assert/strict";
import { createWriteStream } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import yazl from "yazl";
import {computePluginInstallDigest, grantPluginCapabilities, installLocalPlugin, resolvePluginInstallIdentity} from "@picode/adapters/plugins";
import {getPluginUiCapability,ZCODE_OFFICIAL_PLUGIN_MARKETPLACE} from "@picode/contracts";

/** Pack the published example, install it through the ZIP installer, then approve its declared capabilities in the fixture workspace. */
export async function stagePublicApiZip({root,storageRoot,workspacePath,bundle}) {
  const src=new URL("../../plugin-sdk/examples/review-run/",import.meta.url);
  const zip=new yazl.ZipFile(),archive=join(root,"review-run.zip");
  const written=pipeline(zip.outputStream,createWriteStream(archive));
  for(const file of [".picode-plugin/plugin.json","runner.mjs","index.mjs","ui/index.html","ui/message.html"]) zip.addFile(fileURLToPath(new URL(file,src)),file);
  const built=await bundle({entryPoints:[fileURLToPath(new URL("ui/page.mjs",src))],platform:"browser",bundle:true,write:false});
  zip.addBuffer(Buffer.from(built.outputFiles[0].contents),"ui/page.js");zip.end();await written;
  const {installed:[record]}=await installLocalPlugin({path:archive,storageRoot});
  assert.ok(record);
  const manifest=JSON.parse(await readFile(new URL(".picode-plugin/plugin.json",src),"utf8"));
  const caps=new Map(manifest.contributions.entries.flatMap(e=>e.capabilities??[]).map(c=>typeof c==="string"?[c,{id:c}]:[c.id,c]));
  await grantPluginCapabilities({storageRoot,target:{record,rootPath:record.installPath,officialMarketplace:ZCODE_OFFICIAL_PLUGIN_MARKETPLACE},
    ui:{workspaceKey:workspacePath,capabilities:[...caps.values()].map(c=>({...c,scope:getPluginUiCapability(c.id).scope,version:1})),expectedInstallDigest:computePluginInstallDigest(record.installPath),expectedInstallIdentity:resolvePluginInstallIdentity(record)}});
  const config=join(workspacePath,".PiCode","config.json"),data=JSON.parse(await readFile(config,"utf8"));
  data.plugins.enabledPlugins[record.id]=true;await writeFile(config,JSON.stringify(data));
  return record.id;
}
