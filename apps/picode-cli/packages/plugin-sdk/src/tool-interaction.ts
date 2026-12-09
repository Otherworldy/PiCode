export * from "./tool-interaction-ids.js";
import type { PluginSnapshotJson } from "./branch-state.js";
import { CONTRIBUTION_ID_PATTERN, isRecord } from "./validation.js";

/** Transport checks only. Reference shape, field membership and a manifest are not grants. */
export const TOOL_INTERACTION_LIMITS = Object.freeze({
  fields: 32,
  options: 32,
  images: 8,
  jsonBytes: 65_536,
});
export type InteractionInputKind = "choice" | "text" | "image";
export interface ToolInteractionField {
  id: string;
  label: string;
  accepts: readonly InteractionInputKind[];
  options?: readonly { id: string; label: string }[];
  multiple?: boolean;
  required?: boolean;
}
export interface ToolInteractionRequest {
  version: 1;
  title: string;
  fields: readonly ToolInteractionField[];
  viewData?: PluginSnapshotJson;
}
export type InteractionImageMime = "image/png" | "image/jpeg" | "image/webp";
export type InteractionDraftImageRef = `td_${string}`;
export type InteractionAnswerImageRef = `ti_${string}`;
export interface InteractionAnswerImage {
  ref: InteractionAnswerImageRef;
  mime: InteractionImageMime;
  displayName: string;
}
export interface InteractionFieldAnswer {
  fieldId: string;
  selected?: readonly string[];
  text?: string;
  images?: readonly InteractionAnswerImage[];
}
export type ToolInteractionAnswer =
  | { status: "submitted"; answers: readonly InteractionFieldAnswer[] }
  | { status: "cancelled" };
/** Present only on the context of a tool execute callback in its declaring package. */
export interface ToolInteractionHandle {
  request(declaration: ToolInteractionRequest): Promise<ToolInteractionAnswer>;
}
export const TOOL_INTERACTION_HANDLE = Symbol.for("picode.plugin.toolInteraction.execute.v1");
export function getToolInteraction(context: unknown): ToolInteractionHandle | undefined {
  if (!context || typeof context !== "object") return;
  const handle = (context as Record<PropertyKey, unknown>)[TOOL_INTERACTION_HANDLE];
  return isRecord(handle) && typeof handle.request === "function"
    ? (handle as unknown as ToolInteractionHandle)
    : undefined;
}
export type ToolInteractionBlock =
  | { type: "text"; text: string }
  | { type: "imageRef"; fieldId: string; ref: InteractionAnswerImageRef };
export type ToolInteractionResult =
  | { type: "result"; text: string; content?: never }
  | { type: "result"; content: readonly ToolInteractionBlock[]; text?: never };

/** Return from a package Pi tool's own execute; only the Host resolves the references. */
export function interactionToolResult(result:ToolInteractionResult) {
  if(!isToolInteractionResult(result))throw new TypeError("Invalid tool interaction result");
  return {content: [{type:"text" as const,text:result.text??""}],details:{toolInteractionResult:result}};
}

const encoder = new TextEncoder();
const keys = (record: Record<string, unknown>, allowed: readonly string[]) =>
  Object.keys(record).every((key) => allowed.includes(key));
const id = (value: unknown): value is string =>
  typeof value === "string" && CONTRIBUTION_ID_PATTERN.test(value);
const label = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;
const unique = (values: readonly unknown[]) => new Set(values).size === values.length;
const list = (v: unknown, max: number): v is unknown[] =>
  Array.isArray(v) && v.length > 0 && v.length <= max;
export const isInteractionDraftImageRef = (v: unknown): v is InteractionDraftImageRef =>
  typeof v === "string" && /^td_[a-f0-9]{32}$/u.test(v);
export const isInteractionAnswerImageRef = (v: unknown): v is InteractionAnswerImageRef =>
  typeof v === "string" && /^ti_[a-f0-9]{32}$/u.test(v);

function boundedWire(value: unknown): boolean {
  // Limit depth and total visited input before serialization (including repeated/cyclic objects).
  let left = TOOL_INTERACTION_LIMITS.jsonBytes as number;
  function visit(v: unknown, depth: number): boolean {
    if (--left < 0 || depth > 32) return false;
    if (v === null || typeof v === "boolean") return true;
    if (typeof v === "number") return Number.isFinite(v);
    if (typeof v === "string") return (left -= v.length) >= 0;
    if (!v || typeof v !== "object") return false;
    if (Array.isArray(v)) {
      if (v.length > left) return false;
      for (let i = 0; i < v.length; i++) if (!visit(v[i], depth + 1)) return false;
      return true;
    }
    const proto: unknown = Object.getPrototypeOf(v);
    if (proto !== null && proto !== Object.prototype) return false;
    for (const k of Object.keys(v)) {
      if ((left -= k.length) < 0 || !visit((v as Record<string, unknown>)[k], depth + 1))
        return false;
    }
    return true;
  }
  return (
    visit(value, 0) &&
    encoder.encode(JSON.stringify(value)).length <= TOOL_INTERACTION_LIMITS.jsonBytes
  );
}

function field(v: unknown): v is ToolInteractionField {
  if (
    !isRecord(v) ||
    !keys(v, ["id", "label", "accepts", "options", "multiple", "required"]) ||
    !id(v.id) ||
    !label(v.label) ||
    !list(v.accepts, 3) ||
    !unique(v.accepts) ||
    !v.accepts.every((k) => k === "text" || k === "image" || k === "choice") ||
    (v.required !== undefined && typeof v.required !== "boolean") ||
    (v.multiple !== undefined && typeof v.multiple !== "boolean")
  )
    return false;
  if (!v.accepts.includes("choice")) return v.options === undefined && v.multiple === undefined;
  return (
    list(v.options, TOOL_INTERACTION_LIMITS.options) &&
    v.options.every((o) => isRecord(o) && keys(o, ["id", "label"]) && id(o.id) && label(o.label)) &&
    unique(v.options.map((o) => (o as { id: string }).id))
  );
}
export function isToolInteractionRequest(v: unknown): v is ToolInteractionRequest {
  return (
    boundedWire(v) &&
    isRecord(v) &&
    keys(v, ["version", "title", "fields", "viewData"]) &&
    v.version === 1 &&
    label(v.title) &&
    list(v.fields, TOOL_INTERACTION_LIMITS.fields) &&
    v.fields.every(field) &&
    unique(v.fields.map((f) => f.id))
  );
}
function answerImage(v: unknown): v is InteractionAnswerImage {
  return (
    isRecord(v) &&
    keys(v, ["ref", "mime", "displayName"]) &&
    isInteractionAnswerImageRef(v.ref) &&
    (v.mime === "image/png" || v.mime === "image/jpeg" || v.mime === "image/webp") &&
    label(v.displayName) &&
    v.displayName.length <= 200 &&
    !/[\\/\p{Cc}]/u.test(v.displayName)
  );
}
function fieldAnswer(v: unknown): v is InteractionFieldAnswer {
  return (
    isRecord(v) &&
    keys(v, ["fieldId", "selected", "text", "images"]) &&
    id(v.fieldId) &&
    (v.selected !== undefined || v.text !== undefined || v.images !== undefined) &&
    (v.text === undefined || label(v.text)) &&
    (v.selected === undefined ||
      (list(v.selected, TOOL_INTERACTION_LIMITS.options) &&
        v.selected.every(id) &&
        unique(v.selected))) &&
    (v.images === undefined ||
      (list(v.images, TOOL_INTERACTION_LIMITS.images) && v.images.every(answerImage)))
  );
}
export function isToolInteractionAnswer(v: unknown): v is ToolInteractionAnswer {
  if (!boundedWire(v) || !isRecord(v)) return false;
  if (v.status === "cancelled") return keys(v, ["status"]);
  if (
    v.status !== "submitted" ||
    !keys(v, ["status", "answers"]) ||
    !Array.isArray(v.answers) ||
    v.answers.length > TOOL_INTERACTION_LIMITS.fields ||
    !v.answers.every(fieldAnswer) ||
    !unique(v.answers.map((a) => a.fieldId))
  )
    return false;
  const refs = v.answers.flatMap((a) => (a.images ?? []).map((image) => image.ref));
  return refs.length <= TOOL_INTERACTION_LIMITS.images && unique(refs);
}
export function matchesInteractionFields(
  request: ToolInteractionRequest,
  answer: ToolInteractionAnswer,
): boolean {
  if (!isToolInteractionRequest(request) || !isToolInteractionAnswer(answer)) return false;
  if (answer.status === "cancelled") return true;
  let i = 0;
  for (const f of request.fields) {
    const a = answer.answers[i];
    if (!a || a.fieldId !== f.id) {
      if (f.required) return false;
      continue;
    }
    if (
      (a.text !== undefined && !f.accepts.includes("text")) ||
      (a.images && !f.accepts.includes("image")) ||
      (a.selected &&
        (!f.accepts.includes("choice") ||
          (!f.multiple && a.selected.length > 1) ||
          !a.selected.every((s) => f.options?.some((o) => o.id === s))))
    )
      return false;
    i++;
  }
  return i === answer.answers.length;
}
function block(v: unknown): v is ToolInteractionBlock {
  if (!isRecord(v)) return false;
  if (v.type === "text") return keys(v, ["type", "text"]) && typeof v.text === "string";
  return (
    v.type === "imageRef" &&
    keys(v, ["type", "fieldId", "ref"]) &&
    id(v.fieldId) &&
    isInteractionAnswerImageRef(v.ref)
  );
}
export function isToolInteractionResult(v: unknown): v is ToolInteractionResult {
  return (
    boundedWire(v) &&
    isRecord(v) &&
    v.type === "result" &&
    ((keys(v, ["type", "text"]) && typeof v.text === "string") ||
      (keys(v, ["type", "content"]) &&
        Array.isArray(v.content) &&
        v.content.length > 0 &&
        v.content.every(block)))
  );
}
export function matchesInteractionImages(
  answer: ToolInteractionAnswer,
  result: ToolInteractionResult,
): boolean {
  if (!isToolInteractionAnswer(answer) || !isToolInteractionResult(result)) return false;
  if (result.content === undefined) return true;
  const remaining = new Map<string, string>();
  if (answer.status === "submitted") {
    for (const a of answer.answers)
      for (const img of a.images ?? []) remaining.set(img.ref, a.fieldId);
  }
  for (const b of result.content) {
    if (b.type !== "imageRef") continue;
    if (remaining.get(b.ref) !== b.fieldId) return false;
    remaining.delete(b.ref);
  }
  return !remaining.size;
}
