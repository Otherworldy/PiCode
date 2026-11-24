# 原生独立页 ZIP 验收

Windows，Electron 41.0.3 开发运行时与构建后的配对 LAN Web（Chromium，390 × 844 视口，非实体手机）。样包 `native-acceptance-probe@picode-local` v1.0.2 未声明 `mcpServers`，页面由包内 HTML、CSS 和 ES module 组成。按产品流程从「插件市场 → 已安装 → 从本地安装 → ZIP 文件」导入并授权，在已有本地会话中验证：

| 场景 | 观察结果 |
| --- | --- |
| 真实 Electron 桌面 | 「插件页面 → ZIP 验收页面」打开隔离视图，包内模块更新正文；页面内「关闭验收页」通过 bridge 关闭宿主视图。 |
| 配对 LAN Web | 同一窗口 Host 上，窄屏工作区头保留「插件页面」。同一 ZIP 的包内模块更新正文，点击页面内关闭按钮后独立视图消失。双端口防火墙修正后重建 Main 与 Web、重启 Electron、重新配对再次通过。 |
| Electron `file:` 烟测 | 独立 Electron 进程以 `file:` 文档承载 `sandbox="allow-scripts"` 的帧，定制 scheme 加载 HTML 和相对 ES module，收到 `ready`。此项不是打包安装验收。 |

桌面和窄屏截图分别为本机 `D:/tmp/picode-native-acceptance/final/desktop-plugin-page.png`、`phone-plugin-page.png`。不记录配对凭据或页面 URL。未覆盖 HTTPS relay、远端工作区、真实手机系统或安装包出厂构建；页面刷新不恢复已打开的视图。

自动化验证覆盖安装副本的有界读取、其他附件与插件隔离、撤权及旧代次、CSP、通道来源和旧令牌、监听器接管，以及防火墙组合准入失败时保留配对应用。Windows 防火墙测试使用替身，未做另一台设备入站连接验证。

开发示例见 [包内隔离页面](../../../docs/picode-native-plugin-capabilities.md#包内隔离页面)。
