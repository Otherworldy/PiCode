/** Portable, closed JSON Schema subset for a single model response. No references or executable validation. */
export const PLUGIN_OBJECT_LIMITS={schemaBytes:8192,outputBytes:16384,depth:5,nodes:64,properties:24,arrayItems:128,maxTokens:4096} as const;
export type PluginValueSchema =
 | {type:"string"|"integer"|"number"|"boolean"|"null"}
 | {type:"array";items:PluginValueSchema}
 | PluginObjectSchema;
export interface PluginObjectSchema {
 type:"object";properties:Record<string,PluginValueSchema>;required:string[];additionalProperties:false;
}
const isMap=(o:unknown):o is Record<string,unknown>=>o!==null && typeof o==="object" && !Array.isArray(o);
const only=(o:Record<string,unknown>,keys:string[])=>Object.keys(o).every(k=>keys.includes(k));
export function isPluginObjectSchema(raw:unknown):raw is PluginObjectSchema{
 let count=0;
 function valid(s:unknown,depth:number):boolean{
  if(!isMap(s)||depth>PLUGIN_OBJECT_LIMITS.depth||++count>PLUGIN_OBJECT_LIMITS.nodes)return false;
  if(s.type==="array")return only(s,["type","items"])&&valid(s.items,depth+1);
  if(s.type!=="object")return only(s,["type"])&&typeof s.type==="string"&&["string","integer","number","boolean","null"].includes(s.type);
  if(!only(s,["type","properties","required","additionalProperties"])||s.additionalProperties!==false||!isMap(s.properties)||!Array.isArray(s.required))return false;
  const props=s.properties,keys=Object.keys(props);
  return keys.length<=PLUGIN_OBJECT_LIMITS.properties&&s.required.length<=keys.length&&new Set(s.required).size===s.required.length&&
   s.required.every(k=>typeof k==="string"&&Object.hasOwn(props,k))&&keys.every(k=>/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(k)&&!["prototype","constructor"].includes(k)&&valid(props[k],depth+1));
 }
 return isMap(raw)&&raw.type==="object"&&valid(raw,1)&&new TextEncoder().encode(JSON.stringify(raw)).length<=PLUGIN_OBJECT_LIMITS.schemaBytes;
}
export function matchesPluginObject(schema:PluginValueSchema,value:unknown):boolean{
 switch(schema.type){
  case "object":return isMap(value)&&schema.required.every(k=>Object.hasOwn(value,k))&&Object.keys(value).every(k=>Object.hasOwn(schema.properties,k)&&matchesPluginObject(schema.properties[k]!,value[k]));
  case "array":return Array.isArray(value)&&value.length<=PLUGIN_OBJECT_LIMITS.arrayItems&&value.every(v=>matchesPluginObject(schema.items,v));
  case "null":return value===null;
  case "integer":return Number.isSafeInteger(value);
  case "number":return typeof value==="number"&&Number.isFinite(value);
  default:return typeof value===schema.type;
 }
}
