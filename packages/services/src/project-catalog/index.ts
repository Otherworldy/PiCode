/** 项目目录的公开入口（不含 node 装配）；工厂与持久化组合在 `node.ts`。 */
export {
  IProjectCatalogActionsService,
  IProjectCatalogReadService,
  IProjectCatalogService,
  ProjectCatalogError,
} from "./contract.js";
export type {
  ProjectCatalogChange,
  ProjectCatalogChangeEvent,
  ProjectCatalogErrorCode,
  ProjectCatalogMember,
  ProjectCatalogMemberKind,
  ProjectCatalogNavigationTarget,
  ProjectCatalogOpenTarget,
  ProjectCatalogRegisterInput,
  ProjectCatalogRegisterResult,
  ProjectCatalogRemoveResult,
  ProjectCatalogSnapshot,
} from "./contract.js";
