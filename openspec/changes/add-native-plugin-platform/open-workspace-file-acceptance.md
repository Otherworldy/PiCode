# 原生插件受控打开工作区文件验收

`app.page` 使用 `select-file` 签发的工作区引用请求打开。需要独立授予 `platform.open-workspace-file`，同一页面确认后由 Host 重新校验文件身份，再交给桌面的系统默认应用。插件只收到专用端口回执。

## 平台可用性表

| 意图                   | 桌面 Electron                         | 配对手机 Web                                    | 独立 Web                              |
| ---------------------- | ------------------------------------- | ----------------------------------------------- | ------------------------------------- |
| `copy-text`            | 系统剪贴板                            | 安全上下文可用；配对 LAN HTTP 返回 `clipboard-unavailable` | 需要安全上下文与隔离页宿主 |
| `open-url`             | 未发布                                | 未发布                                          | 未发布                                |
| `open-workspace-file`  | 本机工作区的系统默认应用              | `workspace-host-requires-desktop-client`        | 没有文件打开入口                      |
| `select-file`          | 工作区宿主                            | 客户端设备转交                                  | `client-file-selection-unsupported`   |

`open-workspace-file` 的「工作区宿主」归属来自共享设备表（`PLUGIN_SCOPED_PLATFORM_INTENT_DEVICE_TABLE`），
本条不新增第二份映射。配对手机与独立 Web 的不可用原因仍由共享表回答，客户端到不了桌面宿主的系统默认应用。

## 自动化验证

| 项目 | 结果 |
| --- | --- |
| 引用绑定 | 签发时记录插件、实例、附件、工作区、连接代次与过期时间；打开逐项复核，缺一即拒 |
| 独立打开授权 | 引用不携带打开许可；执行期注入的 `authorizeOpen` 缺省即拒（`open-not-authorized`） |
| 私有元数据 | 工作区根与相对路径只在进程内记录，不落盘；存储仍只有字节，回执与插件帧都不含路径 |
| 执行期复核 | 每次打开重新锚定工作区根、逐段拒绝符号链接、要求普通文件，并比对根与文件身份（dev/ino） |
| 失效 | 过期、换代、来源不是工作区、根或文件被替换都按稳定码拒绝；解析期间过期或附件回收也不交付路径 |
| 配对手机 | 服务命令在签发之前按 `workspace-host-requires-desktop-client` 结算，不触达桌面宿主 |

对应测试：

```bash
npx vitest run packages/services/src/picode-agent/nativePluginFileReferences.test.ts
npx vitest run packages/services/src/file/nativePluginFileReferenceStorage.test.ts
npx vitest run packages/desktop/src/host/nativePluginPlatformSelection.test.ts
npx vitest run packages/desktop/src/host/nativePluginPlatformSelectionService.test.ts
```

## 无 MCP ZIP 实测

从[夹具](fixtures/native-workspace-file-open)打包，使用产品安装并分别授予展示、文件选择和打开权限。只选隔离工作区中新建的一份文本文件。

| 场景 | 实测结果 |
| --- | --- |
| Windows Electron | 未签发引用返回 `reference-unknown`；真实选择签发后，确认条显示 Host 给出的文件名；取消和脚本点击均未打开应用。真实点击返回 `completed`，系统默认应用窗口出现，回执没有经 `window` 投递。 |
| 配对 LAN Web，窄屏模式 | 使用产品生成的配对地址。点击打开后返回 `workspace-host-requires-desktop-client`，不显示确认条，回执仅走请求端口。 |
| 撤权 | 只撤销打开授权。重新打开桌面页面后返回 `open-workspace-file-unavailable`，不显示确认条。 |

未运行 macOS、Linux、独立 Web 或真机 Safari；已失效附件和执行期路径替换由自动化测试覆盖。
