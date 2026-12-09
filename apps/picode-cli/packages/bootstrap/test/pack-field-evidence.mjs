import {createWriteStream} from "node:fs";
import {dirname,resolve,join} from "node:path";
import {mkdir} from "node:fs/promises";
import {fileURLToPath,pathToFileURL} from "node:url";
import {pipeline} from "node:stream/promises";
import {build} from "esbuild";
import yazl from "yazl";
export async function packEvidenceZip(out){
 const root=fileURLToPath(new URL("../../plugin-sdk/examples/field-evidence/",import.meta.url));
 const built=await build({entryPoints:[join(root,"ui/page.mjs")],bundle:true,platform:"browser",format:"esm",write:false});
 const zip=new yazl.ZipFile();await mkdir(dirname(out),{recursive:true});
 const written=pipeline(zip.outputStream,createWriteStream(out));
 for(const file of [".picode-plugin/plugin.json","tool.mjs","ui/index.html","README.md"])zip.addFile(join(root,file),file);
 zip.addBuffer(Buffer.from(built.outputFiles[0].contents),"ui/page.js");zip.end();await written;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 if(!process.argv[2])throw Error("Specify output ZIP filename");
 await packEvidenceZip(resolve(process.argv[2]));
}
