import type { PluginApiAvailability, PluginApiQuery } from "./availability.js";

/** Same isolated-page envelope on Desktop and paired Web. */
export const NATIVE_PLUGIN_PAGE_PROTOCOL = "picode-native-plugin-page" as const;
export const NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION = 1;

export type PluginPageJson = null | boolean | number | string | PluginPageJson[] | { [key: string]: PluginPageJson };
export type PluginPageParams = Record<string, PluginPageJson>;

export interface PluginPageState {
  surfaceId: string;
  revision: number;
  value: unknown;
}

export interface PluginPageAppearance {
  theme: "light" | "dark";
  locale: string;
}

export interface PluginPageJob {
  jobId: string;
  pluginId: string;
  method: string;
  status: "running" | "completed" | "failed" | "cancelled";
  updatedAt: number;
  data?: unknown;
  code?: string;
  message?: string;
}

export type PluginPageEvent =
  | ({ type: "state" } & PluginPageState)
  | ({ type: "appearance" } & PluginPageAppearance)
  | { type: "stream"; streamId: string; watermark: string; reset: boolean; text: string }
  | { type: "job"; job: PluginPageJob }
  | { type: "workspaceInvalidated"; revision: number };

export interface ConnectPageOptions {
  onEvent?: (event: PluginPageEvent) => void;
  /** A Host-issued opaque cursor, not a durable journal offset. */
  sinceStreamWatermark?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type PluginResourceSelection = {kind:"file";path:string}|{kind:"diff";path:string;staged:boolean}|{kind:"session"}|{kind:"message";messageId?:string}|{kind:"automation";automationId:string};
export interface PluginResourceUse {resourceRef:string;startLine?:number;endLine?:number;actionKey?:string}
export type PluginResourceResult={kind:"located"|"stale"|"unavailable"|"denied"}|{kind:"reference";resourceRef:string}|{kind:"receipt";receipt:{status:"accepted";runRef:string;expiresAt:number}|{status:"conflict"|"unavailable"|"pending_verification"}};
export type InteractionPageAction =
  | {op:"read"} | {op:"draft";fieldId:string;selected?:string[];text?:string}
  | {op:"focusImage";fieldId:string} | {op:"review"};
export type FieldDraft={fieldId:string;selected?:string[];text?:string;imageCount?:number};
export type InteractionPageResponse = {kind:"draft";request:import("../tool-interaction.js").ToolInteractionRequest;fields:FieldDraft[];revision:number}
  | {kind:"ok"} | {kind:"unavailable";code:string};
export interface PluginPageConnection {
  readonly interaction:{
    read():Promise<InteractionPageResponse>;
    setField(field:Omit<FieldDraft,"imageCount">):Promise<InteractionPageResponse>;
    focusImage(fieldId:string):Promise<InteractionPageResponse>;
    review():Promise<InteractionPageResponse>;
  };
  issueResource(selection:PluginResourceSelection):Promise<PluginResourceResult>;
  openResource(use:PluginResourceUse):Promise<PluginResourceResult>;
  lookupAutomation(use:PluginResourceUse):Promise<PluginResourceResult>;
  readonly state: PluginPageState;
  readonly appearance: PluginPageAppearance | undefined;
  /** True if the page bridge handles job frames; not a grant for any action. */
  readonly supportsJobs: boolean;
  queryApi(query: PluginApiQuery): Promise<PluginApiAvailability>;
  call(method: string, params?: PluginPageParams): Promise<unknown>;
  startJob(method: string, params?: PluginPageParams): Promise<PluginPageJob>;
  getJob(jobId: string): Promise<PluginPageJob>;
  cancelJob(jobId: string): Promise<PluginPageJob>;
  dispose(): void;
}

export class PluginPageError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "PluginPageError";
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function isJob(value: unknown): value is PluginPageJob {
  return isRecord(value) && typeof value.jobId === "string" && typeof value.pluginId === "string" &&
    typeof value.method === "string" && isRevision(value.updatedAt) &&
    (value.status === "running" || value.status === "completed" || value.status === "failed" || value.status === "cancelled") &&
    (value.code === undefined || typeof value.code === "string") &&
    (value.message === undefined || typeof value.message === "string");
}

export function streamEvent(frame: unknown, payload: "text" | "chunk"): Extract<PluginPageEvent, { type: "stream" }> | undefined {
  if (!isRecord(frame)) return;
  const { streamId, watermark, reset } = frame;
  const text = frame[payload];
  if (typeof streamId === "string" && typeof watermark === "string" && typeof reset === "boolean" && typeof text === "string") {
    return { type: "stream", streamId, watermark, reset, text };
  }
}
