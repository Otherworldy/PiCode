# 已废弃：后台进程快照 (`local-ipc-v1`)

> **状态：已废弃并移除**（由 OpenSpec 变更 `unify-native-plugin-gui-platform` 取代）。

原专为单个后台进程插件定制的 `backgroundProcessSnapshot: true`、`backgroundProcessSnapshotTransport: "local-ipc-v1"` 清单字段以及 `process.stop`、`process.output` 专属权限和命名管道轮询已全面移除：

1. 清单校验器将包含 `backgroundProcessSnapshot` / `local-ipc-v1` 的条目判定为 `plugin_contribution_invalid` 并拒绝加载。
2. 后台进程类插件通过标准同包 `piExtensions` + 统一 `nativePlugin/gui` Bridge（`publishState`、`pushStream`、带结构化返回值的 `call`）与通用挂载点（`session.capsule.badge` / `session.capsule.section`、`workspace.bottomPane.tab`、`session.tool.renderer`）实现，无需任何宿主私有管道或特判权限。

详见 [PiCode 原生插件能力总览](../picode-native-plugin-capabilities.md)。
