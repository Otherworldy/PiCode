# 原生插件平台验证记录

本轮验证环境为 Windows Electron 和通过产品 LAN 地址配对的窄屏 Chrome。当前快照未覆盖 macOS、Linux、独立 Web Host 或真实 iOS Safari。根检查使用 Node 24.15.0 与 pnpm 10.33.2，仓库固定 Node 24.14.0。

| 命令 | 结果 |
| --- | --- |
| `pnpm typecheck` | 通过 |
| `pnpm lint` | 通过，92 条警告，0 错误 |
| `pnpm architecture:check --changed` | 通过，0 违规 |
| `pnpm exec openspec validate add-native-plugin-platform --strict` | 通过 |
| 下方 UI、共享、服务和 CLI 定向测试 | 549 项通过 |

从仓库根运行：

```bash
pnpm --filter @picode/plugin-sdk build
pnpm --dir packages/shared exec vitest run src/conversation-selection-delivery.test.ts src/plugin-session-metadata-write.test.ts src/plugin-platform-selection-handover.test.ts
pnpm --dir packages/services exec vitest run src/picode-agent/nativePluginFileReferences.test.ts src/picode-agent/nativePluginSessionMetadataWrite.test.ts src/picode-agent/nativePluginSessionMetadataWriteRequest.test.ts src/file/nativePluginFileReferenceStorage.test.ts
pnpm --dir packages/ui exec vitest run src/native-plugin-page src/native-plugin-panel src/native-plugin-sections src/NativePluginSections.test.tsx --exclude '**/.worktrees/**'
pnpm --dir packages/ui exec tsx --test --test-timeout 20000 src/v4/composer/queuedComposerRestore.test.ts src/v4/composer/goalModeSubmission.test.ts
pnpm exec tsx --test --test-timeout 20000 \
  apps/picode-cli/packages/plugin-sdk/src/native-ui/catalog.test.ts \
  apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-settings.test.ts \
  apps/picode-cli/packages/bootstrap/src/picode-protocol-v4/native-plugin-session-selection.test.ts \
  apps/picode-cli/packages/bootstrap/src/picode-protocol-v4/command-inbox-selection.test.ts \
  apps/picode-cli/packages/adapters/src/plugins/contribution-commands.test.ts \
  apps/picode-cli/packages/pi-host/src/declarative-command-delivery.test.ts
```

没有把定向测试当作全仓测试。平台验收和未覆盖场景分别记录在各功能验收页；新增行为后重跑相应检查。

### 后续回归

- [受控打开](open-workspace-file-acceptance.md) 已通过无 MCP ZIP 的 Windows Electron 和配对 LAN Web 实测；随后补充了异步解析期间引用过期及附件回收的两项自动化回归。引用和文件存储套件共 39 项通过，竞态不计作实机覆盖。
- `settings.section` 与 `settings.page` 的可用性分别声明。工作区 Git 原生区块的私有存储已在隔离候选中通过双端 ZIP 验收。已安装详情通过了配置迁移、无法迁移时保留原文件，以及保留配置重装。设置 owner 与迁移套件共 57 项通过。详见 [插件设置验收](plugin-settings-acceptance.md)。
- 历史、选区与授权定向测试共 172 项通过。历史双端 ZIP 覆盖提交后通知、重新读取、撤权和离线后重新订阅，选区 ZIP 覆盖交付前空结果与双端提交后读取。详见 [历史验收](session-history-acceptance.md)。
- 会话元数据、面板端口与协议定向测试 47 项通过，工作区私有分组领域测试 17 项通过。会话创建的桌面及配对 Web 证据见 [会话元数据验收](session-metadata-write-slice.md)。
- 导航 ZIP 覆盖双端目标页打开、复用、撤权、恢复授权和手机重连。Composer ZIP 覆盖真实手势、本端草稿隔离及撤权。详见 [导航验收](specs/native-plugin-surfaces/navigation-staging.md) 和 [Composer 输入上下文](../../../docs/specs/picode-native-plugin-composer-input-context.md)。
- Windows Electron 右键与 390 × 844 配对 Web 长按均可从会话行打开同一目标插件的已安装详情。撤权后入口消失。夹具 ZIP SHA-256 为 `d7f5461df91807557f23e48b0ba345df049f217c2f27d981c69ad1dc1b02911c`。Host 路由测试另覆盖同路径工作区身份、安装换代与迟到回执。
- 实时工具附页、隔离设置页和私有存储变更通知已通过两端安装 ZIP 验收。补齐公开目录关闭门禁后，在 Agent SHA-256 为 `af95dd0d11a3e7708098732cda9dbf349ef9721639da4ab10e16bf50bdce1b10` 的隔离候选上复验了会话菜单、设置页、私有存储通知和实时工具附页。默认目录的关闭场景由 CLI 和 Electron 夹具覆盖。见 [工具附页验收](../../../docs/specs/picode-native-plugin-session-tool-detail.md) 与 [插件设置验收](plugin-settings-acceptance.md)。
- 插件管理入口的集成测试验证了旧区块和 runner 在成功重装、卸载回执前关闭。预览、安装失败和卸载不存在的插件均保留有效租约，重新授权后可以打开新代次；库存已提交但后续配置写失败时，错误回执前仍完成复核。
- 会话菜单的成形状授权库存补齐了获批贡献 ID：读取时保留已审阅范围，缺失该字段的旧授权回到待复核，重新批准后才恢复入口。目录夹具与真实 ZIP 的 CLI 回归均通过。修正后在隔离候选 Agent SHA-256 为 `439d9202f8b9cadad25913278004478b6a659dfa2c6ebf6804c42adaf9fd5435` 上复验：会话菜单、设置页、私有存储变更通知与已存工具行的附页入口均正常。
- 修改后重跑根类型检查、lint（92 警告、0 错误）、变更架构检查（0 违规）与 OpenSpec strict 校验，均通过。
