import {
  PLUGIN_UI_APP_MODELS_READ_CAPABILITY,
  PLUGIN_GIT_READ_CAPABILITY,
  PLUGIN_UI_PROJECTS_LIST_CAPABILITY,
  PLUGIN_UI_PLUGIN_SETTINGS_READ_CAPABILITY,
  PLUGIN_UI_PLUGIN_SETTINGS_WRITE_CAPABILITY,
  PLUGIN_UI_SETTINGS_SECTION_RUN_CAPABILITY,
  PLUGIN_UI_WORKSPACE_AUTOMATIONS_READ_CAPABILITY,
  PLUGIN_UI_WORKSPACE_FILES_READ_CAPABILITY,
  PLUGIN_UI_WORKSPACE_SECTION_RUN_CAPABILITY,
  PLUGIN_UI_WORKSPACE_TODOS_COMPLETE_CAPABILITY,
  PLUGIN_UI_WORKSPACE_TODOS_READ_CAPABILITY,
  type PluginUiActionDeclaration,
  type PluginUiNode,
} from "@picode/contracts";
import {
  NATIVE_PLUGIN_SESSION_METADATA_WRITE_LIMITS,
  pluginHostPreferencesPatchSchema,
  zcodeNativePluginSessionCreateInputSchema,
  type ZCodeNativePluginSessionMetadataWriteParams,
  type ZCodeNativePluginWorkspaceSectionSlot,
} from "@picode/shared";

export const SETTINGS_WRITE = "app.settings.write";
export const SETTINGS_READ = "app.settings.read";
/** 直接写动作的目标：不经 runner，也不经 hostRead。 */
export const SECTION_TODOS_COMPLETE_TARGET = "todosComplete";
/** 直接写帧：会话行操作使用冻结目标，工作区创建不带会话目标。 */
export const SECTION_SESSION_METADATA_TARGET = "sessionMetadata";
export const SECTION_SESSION_CREATE_TARGET = "sessionCreate";
export const SESSION_CREATE_CAPABILITY = "session.create";
const SESSION_CREATE_SLOT = "workspace.automations.actions";
/** 已安装插件详情的 runner 目标：只持执行授权，本切片不接任何读口。 */
export const SECTION_DETAIL_RUNNER_TARGET = "detailRunner";
/** 会话能力 ID 与动作 ID 同名；动作 ID 面向产品语义，能力 ID 属于公开目录。 */
export const SESSION_RENAME_CAPABILITY = "session.rename";
export const SESSION_UNREAD_CAPABILITY = "session.unread";
export const SESSION_PIN_CAPABILITY = "session.pin";
export const SESSION_ARCHIVE_CAPABILITY = "session.archive";
export const SESSION_DELETE_ARCHIVED_CAPABILITY = "session.deleteArchived";
/** 会话行直接写能力。工作区创建使用独立的声明规则，分组保持不可用。 */
export type SessionMetadataWriteCapability =
  | typeof SESSION_RENAME_CAPABILITY
  | typeof SESSION_UNREAD_CAPABILITY
  | typeof SESSION_PIN_CAPABILITY
  | typeof SESSION_ARCHIVE_CAPABILITY
  | typeof SESSION_DELETE_ARCHIVED_CAPABILITY;
/** 完成动作只接受这一个显式字段，没有位置语义，也没有执行控制字段。 */
const TODO_ID_FIELD = "todoId";
/** 会话行写动作的字段名：与载荷白名单一一对应，没有会话/工作区目标。 */
const TITLE_FIELD = "title";
const UNREAD_FIELD = "unread";
const EXPECTED_UNREAD_AT_FIELD = "expectedUnreadAt";
const PINNED_FIELD = "pinned";
const ARCHIVED_FIELD = "archived";
/**
 * 删除已归档的具名确认勾选框：字段标题由插件声明（用户看得见「要删哪一行的已归档会话」），
 * 提交值必须正好是 `true`。它把不可撤销的删除与普通按钮的误触分开。
 */
export const CONFIRM_DELETE_FIELD = "confirmDelete";

const readCapabilityBySlot = {
  // 项目行有两条独立读授权：整份快照（`projects.read`）与显式分页（`projects.list`）。
  "project.row": ["projects.read", PLUGIN_UI_PROJECTS_LIST_CAPABILITY],
  // 项目菜单只读同一份已提交目录：没有目录写授权，也没有成员级事件订阅。
  "project.menu": ["projects.read"],
  "session.row": ["session.list"],
  "workspace.todos.actions": [PLUGIN_UI_WORKSPACE_TODOS_READ_CAPABILITY],
  "workspace.automations.actions": [PLUGIN_UI_WORKSPACE_AUTOMATIONS_READ_CAPABILITY],
} as const;

export type WorkspaceSectionReadCapability =
  (typeof readCapabilityBySlot)[keyof typeof readCapabilityBySlot][number];

/** 该槽位可声明的全部读取授权；不接读面的槽位返回空数组。 */
export function workspaceSectionReadCapabilities(
  slot: string,
): readonly WorkspaceSectionReadCapability[] {
  return Object.hasOwn(readCapabilityBySlot, slot)
    ? readCapabilityBySlot[slot as keyof typeof readCapabilityBySlot]
    : [];
}

/** 槽位的首个读取授权（项目行即整份快照读）；分页等其余授权用上一函数。 */
export function workspaceSectionReadCapability(
  slot: string,
): WorkspaceSectionReadCapability | undefined {
  return workspaceSectionReadCapabilities(slot)[0];
}

export function sectionActionTarget(action: PluginUiActionDeclaration, slot: "settings.section" | ZCodeNativePluginWorkspaceSectionSlot) {
  if (action.access !== "write" || action.gesture !== true) return undefined;
  if (slot !== "settings.section") {
    // 已安装插件详情：runner 动作只持有工作区执行授权，不接读取授权。
    if (slot === "plugins.detail") {
      return action.requires.length === 1 &&
        action.requires[0] === PLUGIN_UI_WORKSPACE_SECTION_RUN_CAPABILITY
        ? SECTION_DETAIL_RUNNER_TARGET
        : undefined;
    }
    if (action.requires.includes(SESSION_CREATE_CAPABILITY)) {
      return slot === SESSION_CREATE_SLOT && action.requires.length === 2 &&
        action.requires.includes(PLUGIN_UI_WORKSPACE_SECTION_RUN_CAPABILITY)
        ? SECTION_SESSION_CREATE_TARGET
        : undefined;
    }
    // 会话行的单会话写：`requires` 恰好一项会话能力，走私有写帧而不是 runner。
    if (sessionWriteCapability(action) !== undefined) {
      return slot === SESSION_ROW_WRITE_SLOT ? SECTION_SESSION_METADATA_TARGET : undefined;
    }
    if (action.requires.length !== 2 || !action.requires.includes(PLUGIN_UI_WORKSPACE_SECTION_RUN_CAPABILITY)) return undefined;
    // 私有存储使用独立的读写授权，不能借用该宿主区域的领域读取能力。
    if (action.requires.includes(PLUGIN_UI_PLUGIN_SETTINGS_READ_CAPABILITY)) return PLUGIN_UI_PLUGIN_SETTINGS_READ_CAPABILITY;
    if (action.requires.includes(PLUGIN_UI_PLUGIN_SETTINGS_WRITE_CAPABILITY)) return PLUGIN_UI_PLUGIN_SETTINGS_WRITE_CAPABILITY;
    if (slot === "workspace.git.actions" && action.requires.includes(PLUGIN_GIT_READ_CAPABILITY)) return "gitRunner";
    if (slot === "workspace.files.actions" && action.requires.includes(PLUGIN_UI_WORKSPACE_FILES_READ_CAPABILITY)) return "filesRunner";
    if (slot === "workspace.todos.actions" && action.requires.includes(PLUGIN_UI_WORKSPACE_TODOS_COMPLETE_CAPABILITY)) return SECTION_TODOS_COMPLETE_TARGET;
    // 读取目标按动作自己的 `requires` 选定：同一槽位可以有两条独立读授权（项目行即快照 + 分页）。
    const readCapability = workspaceSectionReadCapabilities(slot).find((id) => action.requires.includes(id));
    if (readCapability) return readCapability;
    return undefined;
  }
  if (action.requires.length === 1 && action.requires[0] === SETTINGS_WRITE) return "write";
  if (action.requires.length === 2 && action.requires.includes(PLUGIN_UI_SETTINGS_SECTION_RUN_CAPABILITY)) {
    if (action.requires.includes(SETTINGS_READ)) return "settingsRunner";
    if (action.requires.includes(PLUGIN_UI_APP_MODELS_READ_CAPABILITY)) return "modelsRunner";
  }
  return undefined;
}

/** 会话行单会话写的槽位：会话作用域写绑定只对这一槽位成立。 */
export const SESSION_ROW_WRITE_SLOT = "session.row" as const;

/**
 * 贡献是否用这条会话能力声明了单会话写动作：`access: "write"` + `gesture: true`，且 `requires`
 * 恰好这一项。写绑定签发时按同一条规则核对**声明**，不靠附件/工作区授权「顺带」成立。
 */
export function declaresSessionWriteAction(
  actions: readonly PluginUiActionDeclaration[],
  capability: string,
): boolean {
  return actions.some(
    (action) =>
      action.access === "write" &&
      action.gesture === true &&
      action.requires.length === 1 &&
      action.requires[0] === capability,
  );
}

/**
 * 会话行写动作 → 会话能力 ID。写 + 手势 + `requires` **恰好一项**才成立：既不许借读授权扩写范围，
 * 也不接受多能力组合。
 */
export function sessionWriteCapability(
  action: PluginUiActionDeclaration,
): SessionMetadataWriteCapability | undefined {
  if (action.access !== "write" || action.gesture !== true) return undefined;
  if (action.requires.length !== 1) return undefined;
  const [capability] = action.requires;
  if (capability === SESSION_RENAME_CAPABILITY) return SESSION_RENAME_CAPABILITY;
  if (capability === SESSION_UNREAD_CAPABILITY) return SESSION_UNREAD_CAPABILITY;
  if (capability === SESSION_PIN_CAPABILITY) return SESSION_PIN_CAPABILITY;
  if (capability === SESSION_ARCHIVE_CAPABILITY) return SESSION_ARCHIVE_CAPABILITY;
  if (capability === SESSION_DELETE_ARCHIVED_CAPABILITY) return SESSION_DELETE_ARCHIVED_CAPABILITY;
  return undefined;
}

/** 会话行直接写的窄载荷：只有表单声明的字段，目标在实例上，不在载荷里。 */
export type SectionSessionMetadataWrite =
  | { action: typeof SESSION_RENAME_CAPABILITY; input: { title: string } }
  | {
      action: typeof SESSION_UNREAD_CAPABILITY;
      input: { expectedUnreadAt?: number; unread: boolean };
    }
  | { action: typeof SESSION_PIN_CAPABILITY; input: { pinned: boolean } }
  | { action: typeof SESSION_ARCHIVE_CAPABILITY; input: { archived: boolean } }
  | { action: typeof SESSION_DELETE_ARCHIVED_CAPABILITY; input: { confirmDelete: true } };

export type SectionSessionCreate = Pick<
  Extract<ZCodeNativePluginSessionMetadataWriteParams, { action: typeof SESSION_CREATE_CAPABILITY }>,
  "action" | "input"
>;

export function parseSectionSessionCreateInput(
  view: PluginUiNode,
  actionId: string,
  raw: unknown,
): SectionSessionCreate | undefined {
  const input = zcodeNativePluginSessionCreateInputSchema.safeParse(raw === undefined ? {} : raw);
  if (!input.success || (input.data.mode !== undefined && !hasSubmitFields(view, actionId, ["mode"]))) {
    return undefined;
  }
  return { action: SESSION_CREATE_CAPABILITY, input: input.data };
}

function hasExactKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(record).length === keys.length && keys.every((key) => Object.hasOwn(record, key));
}

/**
 * 会话行写载荷：`session.rename` 只接受表单声明的 `title`；`session.unread` 只接受表单声明的
 * `unread` 与（标已读时的）`expectedUnreadAt`；`session.pin`/`session.archive` 只接受表单声明的
 * `pinned`/`archived` 布尔。任何目标字段（`sessionId`/`workspacePath` 等）都会让本次调用在发帧前被
 * 拒绝——插件载荷既改不了目标，也扩不了作用域。
 *
 * `session.deleteArchived` 更窄：只接受**表单提交**（按钮点击没有表单，`hasSubmitFields` 直接不成立），
 * 表单必须声明具名确认勾选框 `confirmDelete`，且提交值必须正好是 `true`。缺字段、`false` 或任何
 * 额外键都在发帧前拒绝：不可撤销的删除不能与普通按钮的误触共用一个手势。
 */
export function parseSectionSessionMetadataInput(
  view: PluginUiNode,
  actionId: string,
  capability: SessionMetadataWriteCapability,
  raw: unknown,
): SectionSessionMetadataWrite | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  if (capability === SESSION_DELETE_ARCHIVED_CAPABILITY) {
    if (!hasExactKeys(record, [CONFIRM_DELETE_FIELD])) return undefined;
    if (!hasSubmitFields(view, actionId, [CONFIRM_DELETE_FIELD])) return undefined;
    if (record[CONFIRM_DELETE_FIELD] !== true) return undefined;
    return { action: SESSION_DELETE_ARCHIVED_CAPABILITY, input: { confirmDelete: true } };
  }
  if (capability === SESSION_RENAME_CAPABILITY) {
    if (!hasExactKeys(record, [TITLE_FIELD]) || !hasSubmitFields(view, actionId, [TITLE_FIELD])) return undefined;
    const title: unknown = record[TITLE_FIELD];
    if (typeof title !== "string") return undefined;
    const trimmed = title.trim();
    if (trimmed.length === 0 || trimmed.length > NATIVE_PLUGIN_SESSION_METADATA_WRITE_LIMITS.maxTitleChars) return undefined;
    return { action: SESSION_RENAME_CAPABILITY, input: { title: trimmed } };
  }
  if (capability === SESSION_PIN_CAPABILITY || capability === SESSION_ARCHIVE_CAPABILITY) {
    // 置顶与归档是无 CAS 的布尔单写：正好一个表单声明过的布尔字段。
    const field = capability === SESSION_PIN_CAPABILITY ? PINNED_FIELD : ARCHIVED_FIELD;
    if (!hasExactKeys(record, [field]) || !hasSubmitFields(view, actionId, [field])) return undefined;
    const value: unknown = record[field];
    if (typeof value !== "boolean") return undefined;
    return capability === SESSION_PIN_CAPABILITY
      ? { action: SESSION_PIN_CAPABILITY, input: { pinned: value } }
      : { action: SESSION_ARCHIVE_CAPABILITY, input: { archived: value } };
  }
  if (!hasSubmitFields(view, actionId, [UNREAD_FIELD])) return undefined;
  const unread: unknown = record[UNREAD_FIELD];
  if (typeof unread !== "boolean") return undefined;
  if (!Object.hasOwn(record, EXPECTED_UNREAD_AT_FIELD)) {
    return hasExactKeys(record, [UNREAD_FIELD])
      ? { action: SESSION_UNREAD_CAPABILITY, input: { unread } }
      : undefined;
  }
  // 标未读没有 CAS 语义：带版本号的请求只能是标已读。
  const expectedUnreadAt: unknown = record[EXPECTED_UNREAD_AT_FIELD];
  if (unread !== false || typeof expectedUnreadAt !== "number" || !Number.isSafeInteger(expectedUnreadAt) ||
      expectedUnreadAt < 0 || !hasSubmitFields(view, actionId, [UNREAD_FIELD, EXPECTED_UNREAD_AT_FIELD])) {
    return undefined;
  }
  return { action: SESSION_UNREAD_CAPABILITY, input: { expectedUnreadAt, unread: false } };
}

/** 视图里是否有本次提交动作对应的表单，且该表单声明了这些字段。 */
function hasSubmitFields(view: PluginUiNode, actionId: string, ids: readonly string[]): boolean {
  function accepts(node: PluginUiNode): boolean {
    if (node.type === "list") return node.items.some(accepts);
    return node.type === "form" && node.submitAction === actionId &&
      ids.every((id) => node.fields.some((field) => field.id === id));
  }
  return accepts(view);
}

export function parseSectionPatch(view: PluginUiNode, actionId: string, raw: unknown) {
  const patch = pluginHostPreferencesPatchSchema.safeParse(raw);
  if (!patch.success) return undefined;
  return hasSubmitFields(view, actionId, Object.keys(patch.data)) ? patch.data : undefined;
}

/**
 * 待办完成的直接写载荷：正好一个显式 `todoId`，且必须是本次提交动作所在表单声明的字段。
 * id 的完整形态仍由 Host 投影的 `parsePluginTaskId` 裁决，这里不复制第二套正则。
 */
export function parseSectionTodoId(view: PluginUiNode, actionId: string, raw: unknown): string | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const keys = Object.keys(raw);
  if (keys.length !== 1 || keys[0] !== TODO_ID_FIELD) return undefined;
  const todoId: unknown = Reflect.get(raw, TODO_ID_FIELD);
  if (typeof todoId !== "string" || todoId.length === 0) return undefined;
  return hasSubmitFields(view, actionId, [TODO_ID_FIELD]) ? todoId : undefined;
}
