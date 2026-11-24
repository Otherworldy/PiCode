import type {
  ZCodeNativePluginSessionMenuDetails,
  ZCodeNativePluginSessionMenuEntry,
  ZCodeNativePluginSessionMenuTarget,
} from "@picode/shared";

export interface INativePluginSessionMenuService {
  /** Ordered, bounded actions authorized for this row and attachment. */
  list(
    target: ZCodeNativePluginSessionMenuTarget,
  ): Promise<readonly ZCodeNativePluginSessionMenuEntry[]>;
  /** A successful receipt authorizes the invoking renderer to resolve an installed item. */
  openDetails(request: {
    target: ZCodeNativePluginSessionMenuTarget;
    actionHandle: string;
  }): Promise<ZCodeNativePluginSessionMenuDetails>;
}
