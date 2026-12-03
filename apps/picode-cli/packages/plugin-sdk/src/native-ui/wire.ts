import type { PluginUiAccess, PluginUiRendererKind, PluginUiScopeKind } from "./catalog.js";

/**
 * 原生 GUI 的动作、动态状态绑定、流式日志与容器渲染契约。
 */

/** 一次调用/订阅绑定到的作用域。ID 由宿主签发，插件不能靠请求参数扩大范围。 */
export interface PluginUiScope {
  kind: PluginUiScopeKind;
  /** workspace identity（`workspaceIdentity ?? workspacePath`），跨端路由与隔离的键。 */
  workspaceKey?: string;
  sessionId?: string;
  /** 用户选中的资源引用（`resource` 作用域）。 */
  resourceRef?: string;
}

/**
 * 动态状态绑定表达式：从插件后端发布的 `state` 对象（或 `list.each` 当前项 `$item`）读取字段。
 * 支持点分路径，禁止原型链关键字。
 */
export interface PluginUiStateBinding<T = unknown> {
  $bind: string;
  fallback?: T;
}

export type PluginUiBindable<T> = T | PluginUiStateBinding<T>;

export type PluginUiScalar = string | number | boolean | null;

export type PluginUiI18nMap = Record<string, string>;

/** 多语言本地化文本表达式，支持参数占位插值（如 `"{count} running"` / `"{count} 个运行中"`）。 */
export interface PluginUiI18nText {
  $i18n: PluginUiI18nMap;
  params?: Record<string, PluginUiBindable<PluginUiScalar>>;
}

export type PluginUiLocalizedText = string | PluginUiI18nText;
export type PluginUiTextBindable =
  | PluginUiLocalizedText
  | PluginUiStateBinding<PluginUiLocalizedText>;

export type PluginUiActionExecution = "sync" | "job";

export interface PluginUiCapabilityConstraint {
  pathPrefixes?: string[];
}

export type PluginUiCapabilitySpec =
  | string
  | {
      id: string;
      pathPrefixes?: string[];
    };

/** 清单声明的动作；若 `requires` 为空则属于本插件自通信动作，无需宿主业务权限。 */
export interface PluginUiActionDeclaration {
  id: string;
  title: string;
  titleI18n?: PluginUiI18nMap;
  access: PluginUiAccess;
  /** 本贡献声明的宿主 capability id；空数组表示插件自通信动作或纯导航/展示动作。 */
  requires: string[];
  /** 需要真实用户手势；页面不能转交或批量执行。 */
  gesture?: boolean;
  /** 动作执行模式：默认 `sync`；`job` 表示走可取消的长时异步作业协议。 */
  execution?: PluginUiActionExecution;
}

export interface PluginUiActionRequest {
  commandId: string;
  pluginId: string;
  contributionId: string;
  actionId: string;
  scope: PluginUiScope;
  input?: unknown;
}

export type PluginUiActionStatus = "ok" | "error" | "rejected";

export interface PluginUiActionResult {
  commandId: string;
  status: PluginUiActionStatus;
  code?: string;
  retryable?: boolean;
  output?: unknown;
}

export interface PluginUiEventSubscription {
  eventId: string;
  scope: PluginUiScope;
}

export interface PluginUiEventFrame {
  eventId: string;
  scope: PluginUiScope;
  generation: number;
  sequence: number;
  payload?: unknown;
}

export const PLUGIN_UI_NODE_TYPES = [
  "text",
  "status",
  "badge",
  "icon",
  "stepGlyph",
  "row",
  "column",
  "collapsible",
  "list",
  "table",
  "log",
  "form",
  "button",
] as const;

export type PluginUiNodeType = (typeof PLUGIN_UI_NODE_TYPES)[number];

export const PLUGIN_UI_STEP_GLYPH_STATUSES = [
  "pending",
  "in_progress",
  "inProgress",
  "completed",
] as const;

export type PluginUiStepGlyphStatus = (typeof PLUGIN_UI_STEP_GLYPH_STATUSES)[number];

export type PluginUiCollapsibleVariant = "section" | "composerDrawer";

export const PLUGIN_UI_ICON_NAMES = [
  "terminal",
  "cpu",
  "activity",
  "stop",
  "play",
  "logs",
  "refresh",
  "trash",
  "clock",
  "check",
  "alert",
  "chevronRight",
  "lightbulb",
  "layout",
  "target",
  "listChecks",
] as const;

export type PluginUiIconName = (typeof PLUGIN_UI_ICON_NAMES)[number];

export type PluginUiStatusTone = "neutral" | "info" | "warning" | "danger" | "success";
export type PluginUiButtonTone = "default" | "primary" | "destructive" | "ghost";
export type PluginUiButtonSize = "xs" | "sm";
export type PluginUiGapSize = "none" | "xs" | "sm" | "md";
export type PluginUiLayoutJustify = "start" | "between" | "end";
export type PluginUiLayoutAlign = "start" | "center" | "stretch";
export type PluginUiLayoutDensity = "default" | "compact" | "header" | "item" | "toolbar";
export type PluginUiTextTone = "default" | "subtle" | "subtlest" | "mono";
export type PluginUiTextSize = "sm" | "base";
export type PluginUiTextWeight = "normal" | "medium";
export type PluginUiLogPresentation = "card" | "panel";
export type PluginUiFieldType = "text" | "number" | "boolean" | "select";

export interface PluginUiFormSelectOption {
  value: string;
  label: string;
}

export function isPluginUiFormSelectOption(value: unknown): value is PluginUiFormSelectOption {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const option = value as Record<string, unknown>;
  return typeof option.value === "string" && option.value !== "" && typeof option.label === "string";
}

export type PluginUiFormField = {
  id: string;
  title: PluginUiLocalizedText;
  placeholder?: PluginUiLocalizedText;
} & (
  | { type?: Exclude<PluginUiFieldType, "select">; defaultValue?: string | number | boolean }
  | {
      type: "select";
      defaultValue?: PluginUiBindable<string>;
      required?: true;
    } & (
      | { optionsBy?: never; options: PluginUiBindable<PluginUiFormSelectOption[]> }
      | { optionsBy: string; options: PluginUiBindable<Record<string, PluginUiFormSelectOption[]>> }
    )
);

export interface PluginUiOpenSurfaceIntent {
  surfaceId: string;
  params?: Record<string, PluginUiBindable<PluginUiScalar>>;
}

export const PLUGIN_UI_SESSION_INPUT_SUBMIT = "session-input" as const;
export type PluginUiSessionInputSubmit = typeof PLUGIN_UI_SESSION_INPUT_SUBMIT;

interface PluginUiNodeCondition {
  /** 条件显示绑定：值为 truthy 时才渲染该节点。 */
  when?: PluginUiStateBinding<boolean>;
}

/** 数据驱动原生组件树节点：支持静态常量与 `$bind` 动态状态表达式。 */
export type PluginUiNode =
  | (PluginUiNodeCondition & {
      type: "text";
      text?: PluginUiTextBindable;
      tone?: PluginUiTextTone;
      size?: PluginUiTextSize;
      weight?: PluginUiTextWeight;
      clamp?: 1 | 2 | 3;
      strikethrough?: PluginUiBindable<boolean>;
      elapsedSince?: PluginUiStateBinding<number>;
    })
  | (PluginUiNodeCondition & {
      type: "status";
      label: PluginUiTextBindable;
      tone?: PluginUiBindable<PluginUiStatusTone>;
    })
  | (PluginUiNodeCondition & {
      type: "badge";
      label: PluginUiTextBindable;
      tone?: PluginUiBindable<PluginUiStatusTone>;
    })
  | (PluginUiNodeCondition & {
      type: "icon";
      name: PluginUiBindable<PluginUiIconName>;
      tone?: "default" | "subtle" | "subtlest" | PluginUiStatusTone;
    })
  | (PluginUiNodeCondition & {
      type: "stepGlyph";
      status: PluginUiBindable<PluginUiStepGlyphStatus>;
    })
  | (PluginUiNodeCondition & {
      type: "row";
      gap?: PluginUiGapSize;
      wrap?: boolean;
      justify?: PluginUiLayoutJustify;
      align?: PluginUiLayoutAlign;
      density?: PluginUiLayoutDensity;
      grow?: boolean;
      action?: string;
      params?: Record<string, PluginUiBindable<PluginUiScalar>>;
      openSurface?: PluginUiOpenSurfaceIntent;
      children: PluginUiNode[];
    })
  | (PluginUiNodeCondition & {
      type: "column";
      gap?: PluginUiGapSize;
      justify?: PluginUiLayoutJustify;
      align?: PluginUiLayoutAlign;
      density?: PluginUiLayoutDensity;
      grow?: boolean;
      children: PluginUiNode[];
    })
  | (PluginUiNodeCondition & {
      type: "collapsible";
      variant?: PluginUiCollapsibleVariant;
      defaultOpen?: boolean;
      /** Stable key for persisting this collapsible's open state in the host UI. */
      persistKey?: string;
      header: PluginUiNode;
      body: PluginUiNode;
    })
  | (PluginUiNodeCondition & {
      type: "list";
      gap?: "none" | "xs" | "sm";
      direction?: "column" | "row";
      wrap?: boolean;
      items?: PluginUiNode[];
      each?: PluginUiStateBinding<unknown[]>;
      itemAs?: string;
      emptyText?: PluginUiLocalizedText;
      template?: PluginUiNode;
    })
  | (PluginUiNodeCondition & {
      type: "table";
      columns: PluginUiLocalizedText[];
      rows: PluginUiBindable<string[][]>;
    })
  | (PluginUiNodeCondition & {
      type: "log";
      lines?: string[];
      streamId?: PluginUiBindable<string>;
      maxLines?: number;
      presentation?: PluginUiLogPresentation;
      running?: PluginUiBindable<boolean>;
    })
  | (PluginUiNodeCondition & {
      type: "form";
      fields: PluginUiFormField[];
      submitAction: string;
      submitTitle?: PluginUiLocalizedText;
      cancelTitle?: PluginUiLocalizedText;
      submits?: PluginUiSessionInputSubmit;
      textField?: string;
    })
  | (PluginUiNodeCondition & {
      type: "button";
      title: PluginUiTextBindable;
      action: string;
      tone?: PluginUiButtonTone;
      active?: PluginUiBindable<boolean>;
      size?: PluginUiButtonSize;
      icon?: PluginUiIconName;
      disabled?: PluginUiBindable<boolean>;
      params?: Record<string, PluginUiBindable<PluginUiScalar>>;
      openSurface?: PluginUiOpenSurfaceIntent;
      submits?: PluginUiSessionInputSubmit;
      adds?: "composer-context";
      text?: string;
    });

export interface PluginUiPage {
  /** 插件根内、只用 `/` 分隔的相对 `.html` 入口。 */
  entry: string;
  /** 可选白名单预览桥脚本（仅声明 `platform.untrusted-html-preview` 时允许），包内相对 `.js` 路径。 */
  previewBridge?: string;
}

/** 一个渲染器声明。两种渲染器共用同一份作用域、动作与事件引用。 */
export type PluginUiRendererDeclaration =
  | { renderer: "native"; view: PluginUiNode }
  | { renderer: "page"; page: PluginUiPage };

export function isPluginUiRenderer(value: unknown): value is PluginUiRendererKind {
  return value === "native" || value === "page";
}

const STATE_BIND_PATH_PATTERN = /^\$?[A-Za-z_][A-Za-z0-9_.]{0,127}$/;
const I18N_LOCALE_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
const FORBIDDEN_BIND_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

export function isValidI18nLocaleKey(key: string): boolean {
  return I18N_LOCALE_KEY_PATTERN.test(key) && !FORBIDDEN_BIND_SEGMENTS.has(key);
}

export function isValidStateBindPath(path: string): boolean {
  if (!STATE_BIND_PATH_PATTERN.test(path)) return false;
  const segments = path.split(".");
  if (segments.length > 8) return false;
  return segments.every((segment) => segment.length > 0 && !FORBIDDEN_BIND_SEGMENTS.has(segment));
}

export function isPluginUiStateBinding(value: unknown): value is PluginUiStateBinding {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (!Object.hasOwn(record, "$bind") || keys.some((key) => key !== "$bind" && key !== "fallback")) {
    return false;
  }
  return typeof record.$bind === "string" && isValidStateBindPath(record.$bind);
}

export function isPluginUiI18nText(value: unknown): value is PluginUiI18nText {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (!Object.hasOwn(record, "$i18n") || keys.some((key) => key !== "$i18n" && key !== "params")) {
    return false;
  }
  const map = record.$i18n;
  if (typeof map !== "object" || map === null || Array.isArray(map)) return false;
  const entries = Object.entries(map as Record<string, unknown>);
  if (entries.length === 0 || entries.length > 32) return false;
  return entries.every(([locale, text]) => isValidI18nLocaleKey(locale) && typeof text === "string");
}
