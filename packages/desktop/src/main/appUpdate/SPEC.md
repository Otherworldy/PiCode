# 桌面应用更新

设置页「关于」提供当前版本、更新检查，以及桌面安装包的下载和安装。Web 只显示版本，不提供安装。

## 所有者

桌面主进程的 `AppUpdateController` 是唯一状态所有者。渲染进程只保存它广播的快照，不另记一份下载进度或已选安装包。安装期间的可见小窗是脱离应用的独立进程，应用退出后它只依赖系统进程列表判断安装是否结束，不再读主进程任何状态。

## 规则

- 更新源是公开仓库 `Otherworldy/PiCode` 的 GitHub Releases（始终忽略 `draft`）。
- 用户在「设置 → 关于」可独立配置两个更新开关（持久化于 `setting.json` 的 `AppSettings`）：
  - **自动检查并下载更新**（`autoCheckAppUpdates`，默认开启 `true`）：开启时，已打包桌面应用启动约 15 秒后检查一次、之后每小时检查一次，发现新版本后在后台静默下载（不自动安装），且进入「关于」页若无进行中/已完成的下载会自动检查一次；关闭时，不启动后台定时检查、不自动后台下载，进入「关于」页也不自动检查，仅在用户手动点击「检查更新」时发起检查。
  - **接收测试版本更新**（`includePrereleaseUpdates`，默认关闭 `false`）：关闭时仅查询最新正式版（`/releases/latest`，跳过所有 `prerelease`）；开启时查询近期发布列表（`/releases?per_page=20`），在非 `draft` 的正式版与测试版中选择 SemVer 最高的版本。
- 版本比较使用完整 SemVer（兼容 `v` 前缀及 prerelease 标识，如 `5.0.0 > 5.0.0-beta.2 > 5.0.0-beta.1 > 4.0.0`）。当前版本大于或等于候选发布版本时，结果是已最新（因此测试版用户在关闭「接收测试版本更新」时不会降级回旧正式版，但正式版发布后可平稳升级）。开发态优先读仓库根 `package.json`（包名 `picode` 或兼容历史 `zcode`）的版本，不用 Electron 运行时版本。
- 切换 `includePrereleaseUpdates` 时，主进程立即作废旧通道在途检查/下载与已缓存的待安装快照（若当前正在 `installing` 则不打断），快照回到 `idle` 等待新通道检查。
- 切换 `autoCheckAppUpdates` 时，主进程立即启停后台定时调度器；关闭时停止后续定时轮询与后台自动下载，不打断用户手动触发的下载或安装。
- CI 发布流水线（`.github/workflows/release-desktop.yml`）按 tag 语义保护通道：tag 含 `-`（如 `v5.0.0-beta.1`、`v5.0.0-rc.1`）自动标记为 GitHub `--prerelease`，避免误推送给关闭测试版开关的正式版用户；不含 `-` 的 tag 显式标记为 `--prerelease=false`。
- 安装包按本机系统选择：Windows `.exe`、macOS `.dmg`、Linux `.AppImage`。同名测试包（`_TEST`）只在没有正式包时才被选中。
- 未打包的开发进程可以检查，但不能下载或安装；且不启动定时后台任务。
- 手动发起的新检查会作废进行中的下载。过期下载不能改写新检查的结果。重新打开「关于」时，如果下载或安装还在进行，只恢复当前进度，不重新检查。已经下载好的同一版本在再次检查后仍保持「已下载」，不会重新下载。
- 下载完成后，工作区和设置页右上角帮助按钮旁边显示黄色高亮的「更新」按钮，提高视觉辨识度。点击后确认才会安装；取消只关闭提示，按钮保留。
- 检查和下载读取设置页当前的 HTTP 代理、No Proxy 和自定义 CA。未配置代理时直连。
- 安装：
  - Windows：以 `/S --updated --force-run` 静默安装到当前目录，然后退出。安装结束后由安装包重新打开应用，不再显示安装向导。若当前安装需要管理员权限，系统仍可能弹出一次授权确认。
  - macOS：打开 dmg，应用保持运行，由用户拖入「应用程序」。
  - Linux：若当前是 AppImage，则替换 `APPIMAGE` 指向的文件并重启；否则启动下载到的 AppImage。

## 安装期反馈

静默安装会让应用完全退出且安装包不画界面，因此安装期必须同时给出「退出前等待态」和「安装中小窗」两段可见反馈。

- 主进程广播 `installing` 后停留 2500ms 再拉起安装器退出；根节点遮罩（`AppUpdateInstallOverlay`）在这段时间说明会关闭、约 1–3 分钟、结束后自动重开，并阻断输入。安装器接管后快照会回到 `downloaded` + `installKind: quit-for-installer`，遮罩在此期间不能消失：主进程还要跑完退出准备才真正关窗，这几秒不能放回可交互界面。
- Windows 在停留结束后、拉起安装器之前启动进度小窗：脚本写入 `%TEMP%\PiCode-update-splash.ps1`，再用 `cmd.exe /c start "" powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File <脚本>` 拉起并 `unref()`，工作目录设在临时目录。必须经 `cmd /c start`：`powershell.exe` 需要 console，而 Electron 主进程没有，直接 spawn（无论 `detached` 还是 `windowsHide`）它会在窗口出现前就退出；`start` 给它新建 console，cmd 自己立即退出，powershell 成为孤儿进程，应用 quit 带不走它。脚本不加载安装目录内的任何文件，也不以安装目录为 cwd：Windows 上 cwd 会持有目录句柄，拦住安装器删目录。
- 小窗显示目标版本、已等待秒数与品牌色（`#E6A23C`）流动进度条。整窗是自绘的圆角 card，不用 WinForms 默认外观，并按系统 `AppsUseLightTheme` 切换深/浅一套配色；中英文分别用雅黑与 Segoe UI。窗口和任务栏图标取自当前应用的 exe（`ExtractAssociatedIcon`），否则会显示 powershell.exe 的 logo；文案语言跟随应用内界面语言（`currentApplicationLocale`），不用系统语言，否则调过语言的应用会出现界面中文、小窗英文。小窗不常驻置顶：显示时临时 topmost 抬一次拿到前台后立即降回普通窗口，之后用户切到其他窗口就不再遮挡，靠任务栏找回。判定安装结束的规则是「旧实例全部退出后出现带主窗口的新 PiCode 进程」；新进程出现后最多再等 60 秒。只按进程启动时间判断会把退出瞬间冒出的同名子进程当成新版，导致小窗早关。
- 小窗拉起失败（例如安全策略禁用 PowerShell）只丢提示，不阻断安装。
- 遮罩只在 Windows 展现：只有 Windows 会静默安装并长时间消失；macOS 只打开安装盘，Linux 替换后立即重启。

## 失败

网络、没有发布、没有匹配安装包、下载失败、安装失败都回到 `error`，并带稳定错误码。失败不修改当前已安装的应用。

安装器在应用退出后失败时，任何应用内兜底状态都无法展示；由进度小窗在 8 分钟未检测到新应用时切到「更新未完成」提示，保留 2 分钟后自行关闭，用户可随时手动关掉。
