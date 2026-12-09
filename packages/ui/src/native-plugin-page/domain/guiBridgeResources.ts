import {resourceSelection,resourceUse,type ResourceUse,type ResourceSelection} from "@picode/shared";

export type PageResourceRequest={op:"issue";selection:ResourceSelection}|{op:"open"|"lookup";use:ResourceUse};
export type PageResourceAction=(intent:PageResourceRequest)=>Promise<Record<string,unknown>>;

/** Pages cannot request confirmation directly nor see Host destinations, labels or contents. */
export function dispatchPageResources(data:Record<string,unknown>,act:PageResourceAction|undefined,post:(packet:Record<string,unknown>)=>void){
  if(data.type!=="guiResource")return false;
  const id=data.requestId;
  if(typeof id!=="string"||!id||id.length>256)return true;
  const done=(result:Record<string,unknown>)=>post({type:"guiResourceResult",requestId:id,result});
  let intent:PageResourceRequest|undefined;
  if(data.op==="issue"){const p=resourceSelection.safeParse(data.selection);if(p.success)intent={op:"issue",selection:p.data};}
  else if(data.op==="open"||data.op==="lookup"){const p=resourceUse.safeParse(data.use);if(p.success)intent={op:data.op,use:p.data};}
  if(!intent||!act)done({kind:act?"denied":"unavailable"});
  else void act(intent).then(done,()=>done({kind:"unavailable"}));
  return true;
}
