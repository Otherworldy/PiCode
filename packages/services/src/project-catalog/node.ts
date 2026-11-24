/**
 * 项目目录的 node 侧装配：把持久化与首次初始化来源接到唯一写入点上。
 * 宿主挂载时只需提供已存在的设置服务读取入口（`ISettingService` 满足该结构类型）。
 *
 * 登记边界：目录成员只能来自宿主已解析、且实际登记过的工作区。
 * 插件或未授权调用方拿到的是成员 id 与可信导航目标，不拿到裸路径。
 */
import { ensureAppDataDir } from "@picode/shared/node";
import { type Event, type IChannelServer, type IServerChannel } from "@picode/rpc";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  isRemoteWorkspaceIdentity,
  resolveWorkspaceKey,
  type PersistedWorkspaceSessionEntry,
  type ServiceAuthorityMode,
  type WindowWorkspaceCatalogEntry,
} from "@picode/shared";
import { z } from "zod";
import {
  IProjectCatalogActionsService,
  IProjectCatalogReadService,
  ProjectCatalogError,
  type IProjectCatalogService,
} from "./contract.js";
import type {
  ProjectCatalogWorkspaceReference,
  ProjectCatalogWorkspaceResolver,
} from "./app/ports.js";
import { createProjectCatalogFileStore } from "./adapters/jsonStore.js";
import { createRestoredWorkspaceBootstrapSource } from "./adapters/restoredWorkspaceBootstrapSource.js";
import { createRestoredWorkspaceRegistrationResolver } from "./adapters/restoredWorkspaceRegistration.js";
import { createProjectCatalogService } from "./app/projectCatalogService.js";

export interface MountProjectCatalogOptions {
  /** 既有设置服务的只读入口；目录初始化与登记校验都只读 `lastWorkspaceSession`。 */
  readonly settings: {
    get(): Promise<{ lastWorkspaceSession?: readonly PersistedWorkspaceSessionEntry[] }>;
  };
  /** 登记校验来源；缺省用实际登记过的工作区记录，桌面可注入选择器/远端解析结果。 */
  readonly workspaces?: ProjectCatalogWorkspaceResolver;
  readonly readWindowWorkspaces?: () => readonly WindowWorkspaceCatalogEntry[];
  readonly filePath?: string;
  readonly homeDir?: string;
  readonly createId?: () => string;
}

/**
 * 把窗口项目目录所有者的提交事件接成观察层的提交源（`docs/specs/project-catalog-plugin-changes.md`）。
 * 与 `getManagedProjectCatalog` 同一个实例：订阅不复制目录、不缓存、不另建提交源。
 */
export { createProjectCatalogChangeFeed } from "./adapters/windowChangeFeed.js";
export type { ProjectCatalogChangeFeed } from "./adapters/windowChangeFeed.js";

export function resolveProjectCatalogFilePath(homeDir?: string): string {
  return join(ensureAppDataDir(resolveHostHomeDir(homeDir)), "v2", "project-catalog.json");
}

/**
 * 只有窗口 Host 持有共享项目目录：桌面本地 Host 及其配对手机复用同一实例。
 * 独立 Web Host 与 Desktop 远端 Host 没有窗口级目录，不能另起第二份权威副本。
 */
export function shouldMountProjectCatalog(
  serviceAuthorityMode: ServiceAuthorityMode | undefined,
): boolean {
  return serviceAuthorityMode === "desktop-local";
}

export function mountProjectCatalog(options: MountProjectCatalogOptions): IProjectCatalogService {
  const catalog = createProjectCatalogService({
    store: createProjectCatalogFileStore({
      filePath: options.filePath ?? resolveProjectCatalogFilePath(options.homeDir),
    }),
    bootstrap: createRestoredWorkspaceBootstrapSource(options.settings),
    ...(options.createId ? { createId: options.createId } : {}),
  });
  const restored = createRestoredWorkspaceRegistrationResolver(options.settings);
  return withRegistrationValidation(
    catalog,
    options.workspaces ?? {
      async resolve(reference) {
        const workspaceKey = resolveWorkspaceKey(reference);
        const entry = options.readWindowWorkspaces?.().find((candidate) => {
          if (
            candidate.workspacePurpose !== "project" ||
            resolveWorkspaceKey(candidate) !== workspaceKey
          )
            return false;
          return reference.kind === "remote"
            ? Boolean(
                candidate.remoteSessionId &&
                candidate.workspaceIdentity &&
                isRemoteWorkspaceIdentity(candidate.workspaceIdentity),
              )
            : !candidate.remoteSessionId && !candidate.workspaceIdentity;
        });
        return entry
          ? {
              kind: reference.kind,
              workspacePath: entry.workspacePath,
              ...(entry.workspaceIdentity ? { workspaceIdentity: entry.workspaceIdentity } : {}),
            }
          : options.readWindowWorkspaces
            ? null
            : restored.resolve(reference);
      },
    },
  );
}

/**
 * 把项目目录的只读面挂到一条受信附件端口上（`docs/specs/project-catalog-attachment-read.md`）。
 *
 * 只有真正持有目录的窗口 Host 才传 owner：远端 scoped services、独立 Web/standalone Host 与 SSH
 * 工作区没有窗口目录，返回 false 且不注册频道，调用方得到 unknown channel，不会回退到别的窗口目录。
 * facade 不复制快照、不缓存，也不自己订阅：`onChanged` 直接就是所有者的 `Event`，监听按端口由 RPC
 * 层建立与释放（最后一个监听移除或端口关闭即释放），断开一条附件不影响另一条。
 */
export function exposeProjectCatalogReadChannel(
  server: IChannelServer,
  owner: Pick<IProjectCatalogService, "getSnapshot" | "onChanged"> | undefined,
): boolean {
  if (!owner) {
    return false;
  }
  server.registerChannel(
    IProjectCatalogReadService.channelName,
    createProjectCatalogReadChannel(owner),
  );
  return true;
}

/** 附件只读面的显式允许清单：只有一次快照读取与一个领域事件。 */
const PROJECT_CATALOG_READ_CALLS: ReadonlySet<string> = new Set(["getSnapshot"]);
const PROJECT_CATALOG_READ_EVENTS: ReadonlySet<string> = new Set(["onChanged"]);

/**
 * 不用 `ProxyChannel.fromService`：它按属性名自动放行，会把 `onChanged` 事件当成可调用方法，
 * 还会顺带暴露 owner 上的其他成员（如 `dispose`）。这里只认显式清单，公共 ProxyChannel 不动。
 */
function createProjectCatalogReadChannel(
  owner: Pick<IProjectCatalogService, "getSnapshot" | "onChanged">,
): IServerChannel {
  return {
    call<T>(_ctx: string, command: string): Promise<T> {
      if (!PROJECT_CATALOG_READ_CALLS.has(command)) {
        return Promise.reject(new Error(`Method not found: ${command}`));
      }
      return owner.getSnapshot() as Promise<T>;
    },
    listen<T>(_ctx: string, event: string): Event<T> {
      if (!PROJECT_CATALOG_READ_EVENTS.has(event)) {
        throw new Error(`Event not found: ${event}`);
      }
      return owner.onChanged as Event<T>;
    },
  };
}

const memberId = z.string().min(1).max(256);
const alias = z.string().max(512).optional();
const actionArgs = {
  registerMember: z.tuple([
    z.strictObject({
      kind: z.enum(["local", "remote"]),
      workspacePath: z.string().min(1).max(4096),
      workspaceIdentity: z.string().min(1).max(4096).optional(),
      alias,
    }),
  ]),
  setMemberAlias: z.tuple([z.strictObject({ memberId, alias })]),
  reorderMember: z.tuple([
    z.strictObject({
      memberId,
      toIndex: z.number().int().nonnegative(),
      expectedRevision: z.number().int().positive().optional(),
    }),
  ]),
  removeMember: z.tuple([z.strictObject({ memberId })]),
  resolveOpenTarget: z.tuple([memberId]),
};

export function exposeProjectCatalogActionsChannel(
  server: IChannelServer,
  owner: IProjectCatalogActionsService | undefined,
): boolean {
  if (!owner) return false;
  server.registerChannel(IProjectCatalogActionsService.channelName, {
    async call<T>(_ctx: string, command: string, args: unknown): Promise<T> {
      // 各动作都只有一个明确参数，避免 RPC 自动代理暴露所有者的其他成员。
      switch (command) {
        case "registerMember":
          return owner.registerMember(actionArgs.registerMember.parse(args)[0]) as Promise<T>;
        case "setMemberAlias":
          return owner.setMemberAlias(actionArgs.setMemberAlias.parse(args)[0]) as Promise<T>;
        case "reorderMember":
          return owner.reorderMember(actionArgs.reorderMember.parse(args)[0]) as Promise<T>;
        case "removeMember":
          return owner.removeMember(actionArgs.removeMember.parse(args)[0]) as Promise<T>;
        case "resolveOpenTarget":
          return owner.resolveOpenTarget(actionArgs.resolveOpenTarget.parse(args)[0]) as Promise<T>;
        default:
          throw new Error("Unknown project catalog action");
      }
    },
    listen() {
      throw new Error("Project catalog events are not available on the actions channel");
    },
  });
  return true;
}

/** 把宿主已解析的引用校验成目录成员；不通过时不允许新增成员。 */
function withRegistrationValidation(
  catalog: IProjectCatalogService,
  workspaces: ProjectCatalogWorkspaceResolver,
): IProjectCatalogService {
  return {
    getSnapshot: () => catalog.getSnapshot(),
    onChanged: catalog.onChanged,
    async registerMember(input) {
      assertRegisterableReference(input);
      const resolved = await workspaces.resolve(input);
      if (!resolved) {
        throw new ProjectCatalogError(
          "invalid-workspace",
          "只能登记宿主实际登记过的工作区；请通过宿主选择或已授权引用定位",
        );
      }
      return catalog.registerMember({
        ...resolved,
        ...(input.alias === undefined ? {} : { alias: input.alias }),
      });
    },
    setMemberAlias: (input) => catalog.setMemberAlias(input),
    reorderMember: (input) => catalog.reorderMember(input),
    removeMember: (input) => catalog.removeMember(input),
    resolveOpenTarget: (memberId) => catalog.resolveOpenTarget(memberId),
    resolveNavigationTarget: (memberId) => catalog.resolveNavigationTarget(memberId),
    dispose: () => catalog.dispose(),
  };
}

/**
 * 本地成员必须是绝对路径；远端成员必须带稳定身份键。
 * 与 `windowHostTaskAddressSchema` 的实际规则一致：远端地址缺 `workspaceIdentity` 不可寻址。
 */
function assertRegisterableReference(reference: ProjectCatalogWorkspaceReference): void {
  if (reference.kind === "local") {
    if (!isAbsolute(reference.workspacePath)) {
      throw new ProjectCatalogError("invalid-workspace", "本地项目路径必须是绝对路径");
    }
    return;
  }
  if (!reference.workspaceIdentity?.trim()) {
    throw new ProjectCatalogError("invalid-workspace", "远端项目必须带 workspaceIdentity");
  }
}

function resolveHostHomeDir(homeDir?: string): string {
  if (homeDir?.trim()) return homeDir.trim();
  // 与 settingService 一致：独立桌面 Dev 实例有自己的 home，目录记录不能写到另一个实例的家目录。
  const envHome =
    process.env.ZCODE_DESKTOP_HOME_DIR?.trim() ||
    process.env.HOME?.trim() ||
    process.env.USERPROFILE?.trim();
  return envHome && envHome.length > 0 ? envHome : homedir();
}
