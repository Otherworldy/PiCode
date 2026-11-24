# 原生插件文件选择验收

通过 Windows Electron 插件商店安装无 MCP 声明的 v1.0.2 ZIP（验收包名 `native-selection-channel-probe`）。在验收工作区授予独立页展示和 `platform.select-file`。使用启用文件选择目录项的隔离 Agent 构建，配对 Web 通过产品生成的原始地址连接同一窗口 Host。

| 操作 | Electron | 配对 Web（iPhone 14 视口） |
| --- | --- | --- |
| 页内请求文件，再由宿主按钮确认 | Windows 对话框选择工作区文件，回执为 `selected`，来源 `workspace` | 浏览器文件选择器上传夹具字节，回执为 `selected`，来源 `client-device` |
| 用脚本点击宿主确认按钮 | 请求仍等待用户 | 请求仍等待用户 |
| 从宿主确认条取消 | `cancelled`，阶段 `selection` | `cancelled`，阶段 `selection` |

夹具检查回执字段白名单，仅展示终态、来源和字段校验结果。其仓库源码位于 `fixtures/native-menu-selection`。打包时将清单放在 `.picode-plugin/plugin.json`，`ui` 保持原位置。浏览器回归验证回执只走请求文档提交的端口。文件选择服务测试覆盖独立 Web、已退休附件、票据重放和工作区边界。
