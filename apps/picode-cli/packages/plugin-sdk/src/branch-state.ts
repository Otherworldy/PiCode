/** Private, bounded snapshots on the current Pi session branch; a marker grants no authority. */
export type PluginSnapshotJson =
  | null
  | string
  | number
  | boolean
  | PluginSnapshotJson[]
  | { [key: string]: PluginSnapshotJson };
export type PluginBranchView =
  | { status: "empty"; branch: string }
  | { status: "value"; branch: string; schemaVersion: number; value: PluginSnapshotJson }
  | { status: "incompatible"; branch: string; schemaVersion: number }
  | { status: "unavailable" | "stale_binding" };
export type PluginBranchWrite =
  | { status: "written"; branch: string }
  | { status: "unavailable" | "stale_branch" | "stale_binding" };
export interface PluginBranchState {
  read(key: string, versions: readonly number[]): PluginBranchView;
  put(
    key: string,
    schemaVersion: number,
    value: PluginSnapshotJson,
    expectedBranch?: string,
  ): PluginBranchWrite;
  clear(key: string, expectedBranch?: string): PluginBranchWrite;
  onChange(listener: () => void): () => void;
}
