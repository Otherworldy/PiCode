import type { NativePluginPageCspIssue } from "../contract.js";
import { parseBareOrigin } from "./origin.js";

/**
 * 隔离页面的 CSP：默认拒绝一切，只放行包内 origin 自身的脚本与样式。
 *
 * 不放行 `'unsafe-inline'`、`'unsafe-eval'`、`'wasm-unsafe-eval'`、`data:` / `blob:` 脚本、
 * 网络连接或子框架。插件要内联脚本就得放宽整条指令，这里明确不接受：放宽一次就等于给页面
 * 加了一条不经过宿主校验的执行路径。
 */

/** 除 `'self'` 外允许出现在资源类指令里的值（内嵌图片与字体不构成执行或网络能力）。 */
const RESOURCE_EXTRAS = new Set(["data:"]);

/**
 * 打包 Electron 的宿主应用没有可比对的 origin：窗口文档是 `file:`，浏览器把它的 origin 报成 `"null"`。
 * 因此 `frame-ancestors` 只能用 `file:` 这个 scheme 源码，且只有调用方显式传入时才被接受。
 */
const PACKAGED_FILE_ANCESTOR = "file:";

/** 只解析 frame 祖先：普通 origin 走既有解析，`file:` 单独承认，其余（含 `"null"`、`*`）一律拒绝。 */
function parseFrameAncestor(value: unknown): string | null {
  if (typeof value === "string" && value.trim().toLowerCase() === PACKAGED_FILE_ANCESTOR) {
    return PACKAGED_FILE_ANCESTOR;
  }
  return parseBareOrigin(value)?.origin ?? null;
}

/** 永远必须显式收紧为 `'none'` 的指令。 */
const STRICT_DENY_DIRECTIVES = ["connect-src", "worker-src", "object-src"] as const;
/** 缺省为 `'none'`，仅在显式提供受控第三方预览 origin 时精确收窄为该 origin。 */
const FRAME_CHILD_DIRECTIVES = ["frame-src", "child-src"] as const;

function parseHttpPreviewOrigin(value: unknown): string | null {
  const parsed = parseBareOrigin(value);
  if (!parsed) return null;
  return parsed.scheme === "http" || parsed.scheme === "https" ? parsed.origin : null;
}

export interface NativePluginPageCspInput {
  /** 交付文档的隔离 origin；脚本与样式只允许它自身。 */
  frameOrigin: string;
  /** 允许嵌入该文档的宿主应用 origin；必须至少有一个，否则页面根本无法嵌入。 */
  appOrigins: readonly string[];
  /** 可选独立第三 HTTP 预览 origin；仅当页面实例获授 `platform.untrusted-html-preview` 时允许。 */
  previewOrigin?: string;
}

/** 生成宿主必须随文档响应发送的 CSP。 */
export function buildNativePluginPageCsp(input: NativePluginPageCspInput): string {
  const frame = parseBareOrigin(input.frameOrigin)?.origin;
  const ancestors = input.appOrigins
    .map((origin) => parseFrameAncestor(origin))
    .filter((origin): origin is string => Boolean(origin));
  // 空祖先列表只能写成 'none'，而 'none' 会让宿主自己也无法嵌入：直接拒绝，不产出不可用文档。
  if (ancestors.length === 0) {
    throw new Error("native plugin page csp requires at least one app origin for frame-ancestors");
  }
  const parsedPreview = parseHttpPreviewOrigin(input.previewOrigin);
  const frameSource =
    parsedPreview && parsedPreview !== frame && !ancestors.includes(parsedPreview)
      ? parsedPreview
      : "'none'";
  return [
    "default-src 'none'",
    `script-src ${frame ? `'self' ${frame}` : "'self'"}`,
    `style-src ${frame ? `'self' ${frame}` : "'self'"}`,
    `img-src ${frame ? `'self' ${frame}` : "'self'"} data:`,
    `font-src ${frame ? `'self' ${frame}` : "'self'"} data:`,
    `media-src ${frame ? `'self' ${frame}` : "'self'"} data:`,
    "connect-src 'none'",
    `frame-src ${frameSource}`,
    `child-src ${frameSource}`,
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${ancestors.join(" ")}`,
  ].join("; ");
}

/**
 * 校验宿主声明的 CSP 没有放宽隔离边界。返回空数组表示可用；任何一条问题都会让客户端拒绝挂载页面。
 * 已知指令之外的新指令同样被拒绝：未审阅的指令可能带来网络或执行能力。
 */
export function assertNativePluginPageCsp(
  csp: unknown,
  options: { frameOrigin?: string; appOrigins?: readonly string[]; previewOrigin?: string } = {},
): NativePluginPageCspIssue[] {
  if (typeof csp !== "string" || !csp.trim()) return [{ directive: "csp", value: "" }];
  const directives = parseDirectives(csp);
  const issues: NativePluginPageCspIssue[] = [];
  const frame = parseBareOrigin(options.frameOrigin)?.origin;
  const allowedAncestors = new Set(
    (options.appOrigins ?? [])
      .map((origin) => parseFrameAncestor(origin))
      .filter((origin): origin is string => Boolean(origin)),
  );
  const rawPreview = parseHttpPreviewOrigin(options.previewOrigin);
  const allowedPreview =
    rawPreview && rawPreview !== frame && !allowedAncestors.has(rawPreview) ? rawPreview : null;

  const push = (directive: string, values: readonly string[]) =>
    issues.push({ directive, value: values.join(" ") });

  for (const directive of ["default-src", "base-uri", "form-action"] as const) {
    const values = directives.get(directive);
    if (!values || values.length !== 1 || values[0] !== "'none'") push(directive, values ?? []);
  }

  const script = directives.get("script-src");
  if (script && !script.every((value) => isSelfOnly(value, frame))) push("script-src", script);

  const style = directives.get("style-src");
  if (style && !style.every((value) => isSelfOnly(value, frame))) push("style-src", style);

  for (const directive of ["img-src", "font-src", "media-src"] as const) {
    const values = directives.get(directive);
    if (
      values &&
      !values.every((value) => isSelfOnly(value, frame) || RESOURCE_EXTRAS.has(value))
    ) {
      push(directive, values);
    }
  }

  for (const directive of STRICT_DENY_DIRECTIVES) {
    const values = directives.get(directive);
    if (values && (values.length !== 1 || values[0] !== "'none'")) push(directive, values);
  }

  for (const directive of FRAME_CHILD_DIRECTIVES) {
    const values = directives.get(directive);
    if (!values) continue;
    const valid =
      values.length === 1 &&
      (values[0] === "'none'" || (allowedPreview !== null && values[0] === allowedPreview));
    if (!valid) push(directive, values);
  }

  const ancestors = directives.get("frame-ancestors");
  if (!ancestors || ancestors.length === 0) push("frame-ancestors", []);
  else if (
    !ancestors.every((value) => {
      if (value === "'none'") return false;
      const origin = parseFrameAncestor(value);
      if (!origin) return false;
      return allowedAncestors.size === 0 || allowedAncestors.has(origin);
    })
  ) {
    push("frame-ancestors", ancestors);
  }

  const known = new Set<string>([
    "default-src",
    "script-src",
    "style-src",
    "img-src",
    "font-src",
    "media-src",
    "base-uri",
    "form-action",
    "frame-ancestors",
    ...STRICT_DENY_DIRECTIVES,
    ...FRAME_CHILD_DIRECTIVES,
  ]);
  for (const [directive, values] of directives) {
    if (!known.has(directive)) push(directive, values);
  }
  return issues;
}

function isSelfOnly(value: string, frame: string | undefined): boolean {
  if (value === "'self'") return true;
  if (!frame) return false;
  return parseBareOrigin(value)?.origin === frame;
}

function parseDirectives(csp: string): Map<string, string[]> {
  const directives = new Map<string, string[]>();
  for (const part of csp.split(";")) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    const [first] = tokens;
    if (!first) continue;
    const name = first.toLowerCase();
    if (directives.has(name)) continue;
    directives.set(name, tokens.slice(1));
  }
  return directives;
}
