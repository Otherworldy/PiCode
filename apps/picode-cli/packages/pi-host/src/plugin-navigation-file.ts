import {createHash} from "node:crypto";
import {assertMatchesAllowedPrefixes,inspectScopedPath,normalizeScopedRelativePath,readTrustedFileSnapshot,resolveTrustedWorkspaceAnchor,type ScopedWorkspaceTarget} from "./scoped-workspace-files-path.js";
/** Same root, prefix and no-symlink reader as scoped files. Never hand a client a path to reopen. */
export async function readPluginNavigationFile(target:ScopedWorkspaceTarget,path:string,prefixes?:readonly string[]){
 const rel=normalizeScopedRelativePath(path);assertMatchesAllowedPrefixes(rel,prefixes);
 const root=await resolveTrustedWorkspaceAnchor(target),entry=await inspectScopedPath(root,rel.split("/"));
 if(!entry.exists||!entry.stat.isFile()||entry.stat.size>131072)return;
 const snap=await readTrustedFileSnapshot(entry.absPath,entry.stat);
 const after=await inspectScopedPath(root,rel.split("/"));
 if(!after.exists||after.stat.dev!==entry.stat.dev||after.stat.ino!==entry.stat.ino||after.stat.ctimeMs!==entry.stat.ctimeMs)return;
 return {content:snap.content,version:createHash("sha256").update(JSON.stringify([root,rel,after.stat.dev,after.stat.ino,after.stat.ctimeMs,snap.sha256])).digest("hex")};
}