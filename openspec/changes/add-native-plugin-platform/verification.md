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
- `settings.section` 与 `settings.page` 可用性分离，SDK 目录 20 项通过；设置 owner 和敏感字段迁移 25 项通过，其中包含私有存储等待文件锁期间撤权。私有存储尚未完成产品接线和 ZIP 验收。
- 修改后重跑根类型检查、lint（92 警告、0 错误）、变更架构检查（0 违规）与 OpenSpec strict 校验，均通过。
