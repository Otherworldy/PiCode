# 插件目录加载可用性（官方缓存 seed、只读旁路与加载态）

本规范覆盖「设置 → 插件」与工作区插件运行时在下列链路下的可用性边界：内置官方插件缓存 seed、插件管理只读目录请求的传输旁路与超时、以及设置页加载态。目标是修复「一直显示『正在加载插件…』、PiCode 原生插件与 Pi 插件都无法加载」这类整体不可用，而不是引入新的插件能力。

## 产品规则

- **任何一次插件目录读取都不得阻塞超过协议请求超时。** 主进程 `ZCodeProtocolClient` 的默认请求超时为 15s，超过即触发看门狗回收整个工作区 Agent 进程；因此同步 bootstrap 路径（官方插件缓存 seed）的等锁总预算必须显著低于该阈值（当前 `SEED_LOCK_TOTAL_BUDGET_MS = 4_000`），禁止把整批 seed 的等待预算设成协议超时同量级。
- **已有完整可用缓存时，刷新不得阻塞。** 目标版本缓存已通过共享清单与 `requiredSeedPaths` 校验时，遇到锁争用只允许极短等待（`USABLE_SEED_LOCK_WAIT_MS = 100`），超时立即按既有降级协议复用现有缓存并记一条 warn，同时在 `USABLE_DEGRADED_COOLDOWN_MS` 内不再重试该 `(targetRoot, seedHash)`，避免每次 `plugins/list` / `plugins/overview` 都重复冻结事件循环。
- **缓存与 runtime 清单都已是当前态时完全不进锁。** 命中「seed marker hash + 插件版本匹配」且 `isOfficialPluginRuntimeManifestCurrent` 为真（无 MCP 声明的插件直接视为当前）时跳过抢锁与写盘；仅当遗留固定 `.backup` 目录存在时才走锁路径以完成清理。
- **`plugin-management` 的只读目录方法都是 observation。** `listPlugins`、`getPluginsOverview`、`getPluginCapabilities`、`describePlugin` 使用 30s 超时与 `lifecycle: "observation"`：单次超时只让该次读取失败，不触发 `onRequestTimeout` 的进程回收语义，避免一次慢读把健康进程判死。
- **只读目录请求不被后台写入队列堵住。** NDJSON transport 的串行队列必须旁路 `plugins/list`、`plugins/overview`、`plugins/capabilities`、`plugins/describe`（以及既有 `pi/models:get`、`pi/plugins:list|search|prerequisites`），使后台市场刷新、安装等长任务无法把设置页读取排在后面。
- **Pi 插件读取同样按 observation 处理。** `pi/plugins` 的 `list` / `prerequisites` 使用 30s 超时（与 `search` 一致）并标记 observation；`checkUpdates`/`install`/`update`/`remove` 仍保留 5 分钟写入预算。
- **加载态不得掩盖目标未就绪。** 目标尚未 `rpcReady` 时设置页不发起加载请求，也不得再显示「正在加载插件…」：Pi 面板 `loading` 由 `rpcReady && plugins === null` 派生；已安装列表在 `ready === false` 且无已知条目时显示「目标不可用」提示，而不是加载态或伪空态。

## 所有权与时序

```text
resolveZCodePlugins（每次 list/overview/attached runtime 解析）
  └─ seedBundledOfficialPlugins
        ├─ 快路径：isSeedCurrent && runtimeManifestCurrent && 无遗留 .backup → 直接返回（不抢锁）
        ├─ 可用缓存 + 冷却中 → 直接降级（不抢锁、不打日志）
        ├─ 可用缓存 → 锁等待 ≤100ms；超时/EPERM → 记 warn + 60s 冷却，继续用旧缓存
        └─ 无可用缓存 → 锁等待 ≤ 剩余全局预算（≤4s）；超时仍按降级协议返回
                              └─ 抢到锁 → 二次检查 → 原子替换 targetRoot

plugin-management 读取（list/overview/capabilities/describe）
  → 30s + observation → 超时不回收进程，仅该次读取失败
  → transport 串行队列旁路：不被 marketplace update / install 阻塞

设置页
  rpcReady=false → 不发请求、不显示加载态（Pi: loading=false；PiCode: 目标不可用提示）
  rpcReady=true  → inventory.loading / pi.loading 正常驱动加载态
```

## 验收场景

1. 目标版本缓存已是当前态且 runtime 清单已写入：`resolveOfficialPluginRoots` 不抢锁、不写盘、无 warn，即使同版本 `.seed-lock` 被其它进程持有也立即返回。
2. 缓存摘要变化但旧缓存完整可用，且锁被活跃进程持有：返回用时显著低于 2s（实测约百毫秒级），记一条 `ZCODE_PLUGIN_SEED_LOCK_TIMEOUT` 降级 warn，并在 60s 冷却期内不再重复尝试与重复告警。
3. 无可用缓存且锁被持有：按全局预算（≤4s）等待后降级，不抛致命错误，不阻塞到 15s 协议超时。
4. 后台 `plugins/marketplace/update` 未返回时，`plugins/list`、`plugins/overview`、`plugins/capabilities`、`plugins/describe` 仍可立刻进入 handler；`plugins/install` 保持串行排队。
5. 设置页在目标未就绪时既不显示「正在加载插件…」也不显示伪空列表，而是明确的目标不可用提示。

## 验证

- `apps/picode-cli/packages/bootstrap/src/app/bundled-plugins.test.ts`：快路径跳过锁、可用缓存下的快速降级与冷却。
- `apps/picode-cli/packages/bootstrap/src/picode-protocol/transport.test.ts`：原生插件只读目录在 `plugins/marketplace/update` 进行中仍被旁路。
- `packages/ui/src/settings/PiPluginsSection.test.tsx`、`packages/ui/src/settings/PluginInventoryView.test.tsx`：未就绪时的加载态与提示投影。