# Desktop 打包 `app.asar` 完整性与 `out/` 并发写入防护

## 背景

`packages/desktop/out/` 同时被本地开发态（`pnpm dev:desktop` 中的 `tsup --watch`）与桌面生产打包链路（`pnpm bundle:desktop` 中的 `run-production-build.mjs` + `electron-builder`）使用。

当开发态 `tsup --watch` 与 `electron-builder` 打包 `app.asar` 并发运行时，`electron-builder` 先通过 `fs.stat` 缓存生产压缩版文件大小（如 `out/host/index.js`）写入 header，随后通过 `fs.createReadStream` 流式读取文件；若固定文件名的入口文件在此窗口内被未压缩的 dev 构建覆盖，写入 payload 的字节数超过 header 记录的 `size`，导致后续数千个文件偏移错位、尾部 `package.json` 被截断丢失。紧随其后的 `afterPack`（`asar extract` → `asar pack`）会按错位偏移重建 archive 并重算自洽的 SHA256，而原 `bundle.mjs` 仅执行 `asar list`，无法发现内容损坏，最终产出无法启动的安装包（启动即报 `ERR_INVALID_PACKAGE_CONFIG` 并以退出码 1 静默退出）。

## 状态所有者与模块边界

| 能力                               | 唯一所有者                                        | 职责                                                                                                  |
| ---------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `packages/desktop/out/` 并发互斥锁 | `packages/desktop/scripts/desktop-out-lock.mjs`   | 管理 `<workspaceRoot>/.zcode-runtime/desktop-out.lock` 的原子获取、stale PID 回收、只读冲突检查与释放 |
| `app.asar` 内容完整性校验          | `packages/desktop/scripts/app-asar-integrity.mjs` | 校验 `app.asar` 物理结构、全量打包文件 SHA256、关键元数据与入口/chunk 一致性                          |

不新增跨包依赖；上述两模块仅服务于桌面构建与打包脚本，使用 Node 内置模块与桌面包既有 `@electron/asar` 依赖。

## 规则与不变量

### 1. `packages/desktop/out/` 并发互斥锁

```text
dev:desktop / dev.mjs ──(独占写锁)──┐
                                    ├──► .zcode-runtime/desktop-out.lock
bundle:desktop ─────────(独占写锁)──┤        │
bundle --skip-build ────(只读冲突检查)┘        └─ stale PID 自动清理；进程退出时仅释放自有锁
run-production-build ───(只读冲突检查，透传父进程 PID 放行)
```

- 锁文件统一位于 `<workspaceRoot>/.zcode-runtime/desktop-out.lock`，记录 `{ pid, mode, startedAt, token }`。
- **独占写锁**：`scripts/dev-desktop-env.mjs`（以及直接启动 `packages/desktop/scripts/dev.mjs` 且父进程未持锁时）和 `packages/desktop/scripts/bundle.mjs`（非 `--dry-run`、非 `--skip-build`）通过 `O_CREAT | O_EXCL`（`wx`）原子创建锁文件，并通过环境变量 `PICODE_DESKTOP_OUT_LOCK_PID` 向子进程透传当前持锁 PID。
- **只读冲突检查**：
  - `bundle.mjs --skip-build` 在打包前检查锁文件：若存在存活的持锁进程，立即拒绝打包（避免在 `dev:desktop` 或其他写构建进行时读 `out/`）；允许多个 `--skip-build` 并发读同一份静态 `out/`（兼容 CI 同 checkout 多架构打包）。
  - `packages/desktop/scripts/run-production-build.mjs` 在清理 `out/` 前检查锁文件：若存在存活的持锁进程且其 PID 不等于 `PICODE_DESKTOP_OUT_LOCK_PID`（也不是自身 PID），立即拒绝执行。
- **Stale lock 回收**：若锁文件 JSON 损坏、PID 非法或 `process.kill(pid, 0)` 返回 `ESRCH`（进程已不存在），自动删除过期锁并重试获取。
- **安全释放**：释放时校验锁文件内的 `pid` 与 `token` 与当前持锁句柄一致，防止误删已被其他进程接管的新锁。
- **清理补齐**：`resolveDesktopProductionCleanPaths` 同步清理 `out/scheduler` 与 `out/.scheduler-build-ready`，避免旧 dev 构建残留 scheduler chunk。

### 2. `app.asar` 完整性机械校验

校验函数 `verifyAppAsarIntegrity(appAsarPath, options)` 在两个节点执行：

1. **`electron-builder.config.js` 的 `afterPack` 最开始**（在 `injectHoistedRuntimeModulesIntoAsar` 与 `stripPackagedSourcemapReferences` 任何 `asar extract -> pack` 之前），确保 `electron-builder` 原始写入若发生偏移错位立即失败，不被后续重打包掩盖。
2. **`packages/desktop/scripts/bundle.mjs` 的 `verifyPackagedRuntimeDependencies`**，确保最终交付的 `app.asar` 完整可用。

必须同时满足以下不变量（任一失败立即抛错终止打包）：

1. **物理长度与偏移连续性**：所有非 `unpacked`、非符号链接的打包文件按 `offset` 升序排列后，偏移必须严格连续无空洞无重叠，且 `8 + headerSize + totalPackedBytes === fs.statSync(appAsarPath).size`。
2. **全量 SHA256 校验**：每个带有 `integrity.algorithm === "SHA256"` 且存在 `integrity.hash` 的打包文件，实际读取内容的 SHA256 必须与 header 记录一致。
3. **`package.json` 合法性**：`package.json` 必须存在于 `app.asar` 中、可 `JSON.parse`，`name === "@picode/desktop"`，`main` 为非空字符串且该入口路径存在于 `app.asar` 内。
4. **`out/metadata/build-meta.json` 合法性**：若存在，必须可 `JSON.parse` 且包含字符串类型的 `appVersion`。
5. **核心入口与相对 chunk 一致性**：
   - `out/main/index.js`、`out/host/index.js`、`out/preload/index.cjs`、`out/scheduler/index.js` 必须存在且非空；
   - ESM 入口（`out/main/index.js`、`out/host/index.js`、`out/scheduler/index.js`）引用的相对 `./chunk-*.js` 必须在 `app.asar` 同目录下真实存在；
   - 当 `ZCODE_E2E_COVERAGE !== "1"` 时，核心入口不得包含开发态未压缩 esbuild 源码路径注释行（`// src/.../*.ts`）。

## 产物身份与后端环境的解析

`ZCODE_ENV` 同时决定产品身份（`PiCode` / `PiCode Preview`）与产物名后缀（`_TEST`），二者不一致会导致“打包成功但装完覆盖不到已装应用”。

| 来源                                | 优先级 | 说明                                                                      |
| ----------------------------------- | ------ | ------------------------------------------------------------------------- |
| 进程环境变量 `ZCODE_ENV`            | 最高   | CI 与 `dev:desktop` 均显式传入                                            |
| `.env*` 文件中的 `ZCODE_ENV`        | 次之   | 仓库内置文件不带该字段                                                    |
| `fallbackEnvironment`（调用方指定） | 最低   | `bundle:desktop` 传 `production`；其余构建路径保持共享层 `test` fail-safe |

- `pnpm bundle:desktop` 在构建前以 `fallbackEnvironment: "production"` 解析环境，并把结果写回子进程 `ZCODE_ENV`，因此本地未设置变量时默认产出正式 `PiCode` 包；显式 `ZCODE_ENV=test` 仍产出 Preview/test 包。
- 打包开始时输出 `identity productName/appId/flavor` 与 `backendEnv` + 预期产物名模式，结束时输出 `[bundle] artifact: <path>`；非 `production` 时额外 `warn` 提示不会替换已安装的 PiCode。
- 非法 `ZCODE_ENV`（非 `test`/`production`）仍然直接失败，不回落。

## 失败语义与验收场景

- **场景 1（开发态与打包并发）**：`dev:desktop` 运行时执行 `bundle:desktop`（含或不含 `--skip-build`）或直接执行 `run-production-build.mjs`，立即在构建前 fail-fast，报错说明冲突模式与 PID。
- **场景 2（过期锁恢复）**：上次进程异常崩溃留下不存在的 PID 锁文件时，新启动的 `dev:desktop` 或 `bundle:desktop` 自动回收过期锁并正常继续。
- **场景 3（原始 asar 偏移损坏）**：`app.asar` payload 被多写字节导致长度/偏移与 header 不一致，在 `afterPack` 首步即被拦截。
- **场景 4（重打包后的自洽坏包）**：错位 `app.asar` 即使被重算 SHA256 使其哈希自洽，`package.json` 解析、入口 chunk 存在性及 dev 注释检查仍能在打包阶段拦截。
- **场景 5（正常生产打包）**：完好的 `app.asar` 通过全部校验，且全量校验耗时保持在秒级以内。
