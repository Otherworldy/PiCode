import { useEffect, useMemo, useRef, type Ref } from "react";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type {
  NativePluginPageBinding,
  NativePluginPageCopyTextExecutor,
  NativePluginPageFrameSource,
  NativePluginPageHostSettingsService,
  NativePluginPageSelectFileExecutor,
} from "../contract.js";
import { NATIVE_PLUGIN_PAGE_ALLOWED_FRAME_SCHEMES } from "../domain/pageUrl.js";
import { NativePluginPageFrame } from "./NativePluginPageFrame.js";
import type { NativePluginPageWorkspaceFileOpen } from "./useNativePluginPageWorkspaceFileOpen.js";

export interface NativePluginPageViewProps {
  ref?: Ref<HTMLDivElement>;
  /** 宿主给的页面标题；客户端不自造名称。 */
  title: string;
  /** 本次实例绑定：`instanceId` 与 `generation` 只来自 `open` 回执。 */
  binding: NativePluginPageBinding;
  /** 宿主交付的隔离帧来源（origin、精确文档 URL、严格 CSP）。 */
  source: NativePluginPageFrameSource;
  /** 宿主签发的通道令牌：文档 URL 与消息校验共用同一个，不生成第二份。 */
  channelToken: string;
  /** 宿主应用 origin 或打包 Electron 的 `file:`（`frame-ancestors` 祖先）。 */
  appAncestor: string;
  /** 用户关闭或页面自报关闭都走这一条；实现方负责幂等释放，本组件只回调一次。 */
  onClose: () => void;
  /** 宿主可选的设置事件面；缺少时不建立设置租约。 */
  settingsService?: NativePluginPageHostSettingsService | null;
  /** 宿主侧文件选择执行器；只有 `open` 投影宣告了 `select-file` 时才注入。 */
  selectFile?: NativePluginPageSelectFileExecutor | undefined;
  /** 宿主侧复制文本执行器；只有宣告 `copy-text` 且本客户端有安全上下文剪贴板时才注入。 */
  copyText?: NativePluginPageCopyTextExecutor | undefined;
  openWorkspaceFile?: NativePluginPageWorkspaceFileOpen | undefined;
}

/**
 * 全内容隔离视图：覆盖视口的独立表面，只挂载宿主交付的隔离 origin 文档。
 *
 * 桌面与配对窄屏 Web 共用同一份实现：不进入宿主 DOM 结构，不使用同源文档、`srcdoc`、`blob:` 或
 * `data:` 文档；`Esc`、关闭按钮与页面自报 `close` 收敛到同一个一次性回调。
 */
export function NativePluginPageView({
  appAncestor,
  binding,
  channelToken,
  copyText,
  onClose,
  openWorkspaceFile,
  ref,
  selectFile,
  settingsService,
  source,
  title,
}: NativePluginPageViewProps) {
  const { intl } = useZCodeIntl();
  const closedRef = useRef(false);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const close = useMemo(
    () => () => {
      if (closedRef.current) return;
      closedRef.current = true;
      onCloseRef.current();
    },
    [],
  );

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [close]);

  // 宿主回执已确定该实例的令牌与 URL：帧不再自己生成令牌，只用这一份。
  const createFrameSource = useMemo(() => () => source, [source]);
  const closeLabel = intl.formatMessage({ id: "nativePluginPage.close" });

  return (
    <div
      aria-label={title}
      aria-modal="true"
      className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-background text-foreground [app-region:no-drag]"
      data-testid="native-plugin-page-view"
      ref={ref}
      role="dialog"
      tabIndex={-1}
    >
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-2">
        <h2 className="min-w-0 flex-1 truncate text-ui-base font-medium">{title}</h2>
        <Button
          aria-label={closeLabel}
          className="shrink-0 text-foreground hover:bg-hover hover:text-foreground"
          data-testid="native-plugin-page-close"
          onClick={close}
          size="icon-md"
          type="button"
          variant="ghost"
        >
          <XIcon className="size-4" />
        </Button>
      </header>
      <div className="min-h-0 flex-1">
        {/* NativePluginPageView 为旧无 guiBridge 的 app.page 启动器视图；platform.untrusted-html-preview 仅由 NativePluginEmbeddedPage 承载。 */}
        <NativePluginPageFrame
          allowedSchemes={NATIVE_PLUGIN_PAGE_ALLOWED_FRAME_SCHEMES}
          appOrigin={appAncestor}
          binding={binding}
          channelToken={channelToken}
          copyText={copyText}
          createFrameSource={createFrameSource}
          onClose={close}
          openWorkspaceFile={openWorkspaceFile}
          selectFile={selectFile}
          settingsService={settingsService}
          title={title}
        />
      </div>
    </div>
  );
}
